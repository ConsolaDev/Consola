import { readMarketplaceFolder, readPlugin } from '@consola/factory-spec';
import type { Plugin, PluginFiles, PluginProblem } from '@consola/factory-spec';
import {
  cutWords,
  DAILY_SYNC_SECONDS,
  isoOf,
  nextDailySync,
  stopWords,
  SYNC_CUT_OFF_SECONDS,
  SYNC_THROTTLE_SECONDS,
  syncEntries,
  UNUSED_GRACE_SECONDS,
} from '../../shared/pluginSync.js';
import type {
  AskedPlace,
  EntryToSync,
  FolderSource,
  FolderState,
  ReadStop,
  SyncLimits,
} from '../../shared/pluginSync.js';
import {
  NO_SUCH_REF,
  noFilesWords,
  noRefWords,
  placeOf,
  PRIVATE_ELSEWHERE,
} from '../../shared/pluginPlace.js';
import { catalogKeyText, maySyncForPerson, NOT_PUBLIC } from '../domain/catalog.js';
import type { CatalogKey, CatalogListing, PinnedContent } from '../domain/catalog.js';
import type { CatalogPorts, PublicList, Resolved } from './ports.js';
import { CALLS_PER_RESOLVE, createPublicQuota, readsAsAnyone } from './publicReads.js';
import type { AnyoneReader, Asker } from './publicReads.js';

/*
 * The public plugin catalog's use cases (CON-268). Only a sync reads GitHub, as anyone could: a
 * public marketplace's list at its ref's commit now, where each entry leads, and the folders no
 * sync stored yet, each once for every workspace (`syncEntries`). What workspaces preview and
 * install is what was stored. A sync that cannot read it all saves what it did, whole plugins
 * only, says what it left and goes on at the next one; one that could not read the list keeps
 * what was there. A person's add or Refresh syncs a listing at most once in ten minutes, whichever
 * workspace asks, and what a workspace may have read is bounded (`createPublicQuota`).
 *
 * The catalog knows no workspace: who asks (`Asker`) is only a key to count by, kept in memory.
 */

const MANIFESTS = '.claude-plugin';
/** A sync ends with a cleanup, unless one began this short a while ago. */
const CLEAN_UP_SECONDS = 10 * 60;
/** The daily round's lane: one listing at a time, beside what people ask for. */
const ROUND_LANE = 'catalog';

/** What GitHub answered when a repository could not be read. */
export type Unreadable = { kind: 'not-found' } | { kind: 'unavailable' } | RateLimitedNow;
type RateLimitedNow = { kind: 'rate-limited'; resetsAt: string | null };

/** What one sync did. */
export type SyncAnswer =
  /** It saved what it read: all of the list, or as much as it could (`cut`). */
  | { kind: 'synced'; cut: boolean }
  /** Nothing was asked: another runs, one began in the last ten minutes, or reads wait their turn. */
  | { kind: 'busy' }
  | { kind: 'missing' }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | { kind: 'failed'; failure: Unreadable };

/** A person's add of a public repository. */
export type OpenAnswer =
  | {
      kind: 'opened';
      repositoryId: number;
      /** As GitHub writes it now. */
      repository: string;
      /** The sync it started, or the one a short while ago: what it does, once it is done. */
      synced: Promise<SyncAnswer>;
    }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | Unreadable;

type ListAnswer =
  | { kind: 'read'; list: PublicList }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | { kind: 'not-found' }
  | ReadStop;

const invalidRef = (ref: string | null): { kind: 'invalid'; problems: PluginProblem[] } => ({
  kind: 'invalid',
  problems: [{ path: '', message: noRefWords(ref) }],
});

/** A repository's list at the commit its ref names now, read as anyone could. */
async function listAt(
  anyone: AnyoneReader,
  found: Extract<Resolved, { kind: 'resolved' }>,
  readAt: string,
): Promise<ListAnswer> {
  const { id, repository, sha } = found.resolved;
  const read = await anyone.readFolders(repository, sha, [{ path: MANIFESTS, keep: 'files' }]);
  switch (read.kind) {
    case 'not-found':
    case 'unavailable':
      return { kind: read.kind };
    case 'spent':
      return read;
    case 'rate-limited':
      return { kind: 'rate-limited', resetsAt: read.resetsAt };
    case 'too-large':
      return { kind: 'invalid', problems: [{ path: '', message: read.message }] };
    case 'read':
      break;
  }
  const [folder] = read.folders;
  if (!folder?.ok) {
    const message = folder?.message ?? 'It was not read.';
    return { kind: 'invalid', problems: [{ path: MANIFESTS, message }] };
  }
  const parsed = readMarketplaceFolder(folder.files);
  if (!parsed.ok) return { kind: 'invalid', problems: parsed.problems };
  const { marketplace, problems } = parsed;
  return {
    kind: 'read',
    list: { repository, repositoryId: id, commit: sha, readAt, marketplace, problems, proof: read },
  };
}

/** What a page or an API says of a stop: a share that is spent is a limit like GitHub's. */
const unreadable = (stop: ReadStop): Unreadable =>
  stop.kind === 'spent' ? { kind: 'rate-limited', resetsAt: isoOf(stop.until) } : stop;

/** A plugin, from its folder's stored files and its entry, or why it cannot be installed. */
export function pluginOf(
  files: PluginFiles | null,
  entry: Parameters<typeof readPlugin>[1],
  path: string,
): { ok: true; summary: Plugin } | { ok: false; problem: string } {
  if (files === null || (files.texts.length === 0 && files.binaries.length === 0)) {
    return { ok: false, problem: noFilesWords(path) };
  }
  const read = readPlugin(files, entry);
  if (!read.ok) return { ok: false, problem: read.problems[0]?.message ?? 'It is no plugin.' };
  return { ok: true, summary: read.plugin };
}

/** The public plugin catalog, on the ports the deployment hands in. */
export function createCatalog(ports: CatalogPorts, limits: Partial<SyncLimits> = {}) {
  const { store, clock, run } = ports;
  const quota = createPublicQuota(clock);
  let cleanedAt = Number.NEGATIVE_INFINITY;
  const readerFor = (asker: Asker) => readsAsAnyone(ports, quota, asker);
  const laneOf = (asker: Asker) => (asker === null ? ROUND_LANE : `${ROUND_LANE} ${asker}`);

  /** Public folders, read with no credential and kept for every workspace. */
  function publicSource(
    anyone: AnyoneReader,
    keepEmpty: boolean,
  ): FolderSource<PluginFiles> {
    return {
      known: (folders) => store.contentsKnown(folders),
      async read(folders) {
        const [first] = folders;
        if (!first) return { kind: 'stored', states: new Map<string, FolderState>(), bytes: 0 };
        const { repository, commit } = first;
        const paths = folders.map(({ path }) => path);
        const wanted = paths.map((path) => ({ path, keep: 'files' as const }));
        const read = await anyone.readFolders(repository, commit, wanted);
        switch (read.kind) {
          case 'unavailable':
          case 'spent':
            return read;
          case 'rate-limited':
            return { kind: 'rate-limited', resetsAt: read.resetsAt };
          case 'not-found':
            // A commit anyone cannot read: kept nowhere, and refused in words.
            return { kind: 'refused', problem: PRIVATE_ELSEWHERE };
          case 'read':
          case 'too-large':
            break;
        }
        const readAt = isoOf(clock.nowSeconds());
        const content = { repository, commit, paths, read, readAt, keepEmpty };
        const states = await store.keepContent(content);
        let bytes = 0;
        for (const folder of read.kind === 'read' ? read.folders : []) {
          if (!folder.ok) continue;
          for (const file of folder.files.texts) bytes += file.content.length;
        }
        return { kind: 'stored', states, bytes };
      },
      files: (folder, digest) => store.files({ ...folder, digest }),
    };
  }

  /** Where an entry's ref leads, for an entry that pins no commit. */
  async function askPlace(
    anyone: AnyoneReader,
    at: { repository: string; ref: string | null; path: string },
    ownId: number | null,
  ): Promise<AskedPlace> {
    const found = await anyone.resolve(at.repository, at.ref);
    switch (found.kind) {
      case 'resolved': {
        const { id, repository, sha } = found.resolved;
        // The list's own name leads to another repository now.
        if (ownId !== null && id !== ownId) return { kind: 'refused', problem: PRIVATE_ELSEWHERE };
        return {
          kind: 'folder',
          folder: { home: 'public', repository, commit: sha, path: at.path },
        };
      }
      case 'not-found':
        return { kind: 'refused', problem: PRIVATE_ELSEWHERE };
      case 'no-such-ref':
        return { kind: 'refused', problem: NO_SUCH_REF };
      case 'rate-limited':
      case 'spent':
      case 'unavailable':
        return found;
    }
  }

  function entriesToSync(
    anyone: AnyoneReader,
    list: PublicList,
    before: CatalogListing,
    rows: Awaited<ReturnType<typeof store.rows>>,
  ): EntryToSync[] {
    const listedBefore = new Map(
      before.marketplace.plugins.map((entry) => [entry.name, JSON.stringify(entry)]),
    );
    return list.marketplace.plugins.map((entry) => {
      const { name } = entry;
      const same = listedBefore.get(name) === JSON.stringify(entry);
      const row = (same ? rows.get(name) : undefined) ?? null;
      const { repository, commit } = list;
      const place = placeOf({ repository, commit, ref: before.ref }, entry.source);
      if (place.kind === 'unsupported') {
        return { name, row, place: { kind: 'refused', problem: place.message } };
      }
      const named = place.kind === 'own' ? repository : place.repository;
      const { sha, ref, path } = place;
      if (sha !== null) {
        const folder = { home: 'public' as const, repository: named, commit: sha, path };
        return { name, row, place: { kind: 'folder', folder } };
      }
      const ownId = place.kind === 'own' ? list.repositoryId : null;
      const ask = () => askPlace(anyone, { repository: named, ref, path }, ownId);
      return { name, row, place: { kind: 'ask', home: 'public', ask } };
    });
  }

  /** Reads a listing's list, unless it was just read, and what it can of its entries, and saves it. */
  async function syncStarted(
    key: CatalogKey,
    started: { startedAt: string; roundAt: string | null },
    asker: Asker,
    given: PublicList | undefined,
  ): Promise<SyncAnswer> {
    const { startedAt } = started;
    const failed = async (
      failure: Unreadable,
      words: { problem: string; nextAt: number },
    ): Promise<SyncAnswer> => {
      const { problem, nextAt } = words;
      await store.saveSyncFailed(key, startedAt, { problem, nextSyncAt: isoOf(nextAt) });
      return { kind: 'failed', failure };
    };
    const daily = () => nextDailySync(catalogKeyText(key), clock.nowSeconds());
    const lost = () =>
      failed(
        { kind: 'not-found' },
        { problem: NOT_PUBLIC, nextAt: clock.nowSeconds() + DAILY_SYNC_SECONDS },
      );

    const before = await store.listing(key);
    if (!before) return { kind: 'missing' };
    const anyone = readerFor(asker);
    let answer: ListAnswer;
    if (given) answer = { kind: 'read', list: given };
    else {
      const found = await anyone.resolve(before.repository, before.ref);
      if (found.kind === 'no-such-ref') answer = invalidRef(before.ref);
      else if (found.kind !== 'resolved') answer = found;
      // Another repository has the name now, or the name leads to another one.
      else if (found.resolved.id !== key.repositoryId) answer = { kind: 'not-found' };
      else answer = await listAt(anyone, found, isoOf(clock.nowSeconds()));
    }
    switch (answer.kind) {
      case 'invalid': {
        const words = answer.problems[0]?.message ?? 'It is no plugin marketplace.';
        const problem = `Its list could not be read: ${words}`;
        await store.saveSyncFailed(key, startedAt, { problem, nextSyncAt: isoOf(daily()) });
        return answer;
      }
      case 'not-found':
        return lost();
      case 'rate-limited':
      case 'spent':
      case 'unavailable':
        return failed(unreadable(answer), stopWords(answer, clock.nowSeconds()));
      case 'read':
        break;
    }

    const { list } = answer;
    const source = publicSource(anyone, true);
    const entryOf = new Map(list.marketplace.plugins.map((entry) => [entry.name, entry]));
    const read = await syncEntries<PluginFiles, Plugin>({
      entries: entriesToSync(anyone, list, before, await store.rows(key)),
      roundAt: started.roundAt,
      sources: { public: source, private: source },
      read: (name, files, folder) => pluginOf(files, entryOf.get(name), folder.path),
      nowSeconds: () => clock.nowSeconds(),
      limits,
    });
    const now = clock.nowSeconds();
    const isCut = read.left.length > 0;
    const cut = isCut ? cutWords(read, now) : null;
    const saved = await store.saveSync(key, startedAt, {
      list,
      written: read.written,
      unchanged: read.unchanged,
      kept: [...read.reachedBefore, ...read.leftStay],
      now: isoOf(now),
      nextSyncAt: isoOf(cut?.nextAt ?? daily()),
      cut: cut?.problem ?? null,
    });
    if (saved === 'superseded') return { kind: 'busy' };
    if (now - cleanedAt >= CLEAN_UP_SECONDS) await cleanUp();
    return { kind: 'synced', cut: isCut };
  }

  /** Syncs one listing. It never throws: what goes wrong is kept on the listing, and answered. */
  async function syncListing(
    key: CatalogKey,
    asked: { asker: Asker; given?: PublicList },
  ): Promise<SyncAnswer> {
    const { asker, given } = asked;
    // Nothing is marked, and nothing asked, while its reads wait their turn.
    if (!given && quota.stopOf(asker, { calls: CALLS_PER_RESOLVE, downloads: 0 })) {
      return { kind: 'busy' };
    }
    const now = clock.nowSeconds();
    const started = await store.startSync(key, {
      now: isoOf(now),
      cutOff: isoOf(now - SYNC_CUT_OFF_SECONDS),
      notSince: asker === null ? undefined : isoOf(now - SYNC_THROTTLE_SECONDS),
    });
    if (started.kind !== 'started') return { kind: started.kind };
    try {
      return await syncStarted(key, started, asker, given);
    } catch (error) {
      ports.report?.(
        `A sync of public plugin listing ${catalogKeyText(key)} stopped on an error (${error instanceof Error ? error.name : 'error'}).`,
      );
      const { problem, nextAt } = stopWords({ kind: 'unavailable' }, clock.nowSeconds());
      const failure = { problem, nextSyncAt: isoOf(nextAt) };
      await store.saveSyncFailed(key, started.startedAt, failure).catch(() => {});
      return { kind: 'failed', failure: { kind: 'unavailable' } };
    }
  }

  const sync = (key: CatalogKey, asked: { asker: Asker; given?: PublicList }) =>
    run(laneOf(asked.asker), () => syncListing(key, asked));

  async function open(
    repository: string,
    ref: string | null,
    asker: Asker,
    /** Only the repository with this id on GitHub will do. */
    onlyId: number | null = null,
  ): Promise<OpenAnswer> {
    const anyone = readerFor(asker);
    const found = await anyone.resolve(repository, ref);
    if (found.kind === 'no-such-ref') return invalidRef(ref);
    if (found.kind === 'not-found') return found;
    if (found.kind !== 'resolved') return unreadable(found);
    const { id, repository: named } = found.resolved;
    if (onlyId !== null && id !== onlyId) return { kind: 'not-found' };
    const key: CatalogKey = { repositoryId: id, ref };
    const opened = (synced: Promise<SyncAnswer>): OpenAnswer => ({
      kind: 'opened',
      repositoryId: id,
      repository: named,
      synced,
    });
    const known = await store.listing(key);
    if (known && (await store.touchListing(key)) === 'touched') {
      return opened(
        maySyncForPerson(known.sync, clock.nowSeconds())
          ? sync(key, { asker })
          : Promise.resolve<SyncAnswer>({ kind: 'busy' }),
      );
    }
    const answer = await listAt(anyone, found, isoOf(clock.nowSeconds()));
    if (answer.kind === 'invalid' || answer.kind === 'not-found') return answer;
    if (answer.kind !== 'read') return unreadable(answer);
    await store.createListing(key, answer.list);
    return opened(sync(key, { asker, given: answer.list }));
  }

  /** What no listing and no workspace uses, and none has for a while, goes. */
  async function cleanUp(): Promise<number> {
    cleanedAt = clock.nowSeconds();
    const [listings, contents] = await Promise.all([
      ports.users.listingsInUse(),
      ports.users.contentsInUse(),
    ]);
    const now = clock.nowSeconds();
    return store.dropUnused(
      { listings, contents },
      { now: isoOf(now), before: isoOf(now - UNUSED_GRACE_SECONDS) },
    );
  }

  /** The round's syncs that wait or run, so none is asked for twice. */
  const pending = new Set<string>();
  /** When a listing that is gone and could not be read again may be asked for next. */
  const askAgainAt = new Map<string, number>();

  async function inRound(key: CatalogKey, work: () => Promise<SyncAnswer>): Promise<SyncAnswer> {
    const text = catalogKeyText(key);
    if (pending.has(text)) return { kind: 'busy' };
    pending.add(text);
    try {
      return await work();
    } finally {
      pending.delete(text);
    }
  }

  /** Reads again a listing a workspace uses and the catalog does not hold. */
  async function readAgain(key: CatalogKey, repository: string): Promise<SyncAnswer> {
    const text = catalogKeyText(key);
    const now = clock.nowSeconds();
    if ((askAgainAt.get(text) ?? 0) > now) return { kind: 'busy' };
    const answer = await open(repository, key.ref, null, key.repositoryId);
    if (answer.kind === 'opened') return answer.synced;
    askAgainAt.set(text, now + DAILY_SYNC_SECONDS);
    return answer.kind === 'invalid' ? answer : { kind: 'failed', failure: answer };
  }

  return {
    /**
     * A person's add of a public repository: the one anyone can read by that name, its listing
     * made from its list now when there is none, and synced, at most once in ten minutes.
     */
    open: (repository: string, ref: string | null, asker: string): Promise<OpenAnswer> =>
      open(repository, ref, asker),

    /**
     * A person's Refresh: a sync, unless one began in the last ten minutes, or what the asker, or
     * GitHub, allows is spent: then what is stored stays as it was.
     */
    async refresh(
      listing: CatalogKey & { repository: string },
      asker: string,
    ): Promise<SyncAnswer> {
      const { repository, ...key } = listing;
      const answer = await sync(key, { asker });
      if (answer.kind !== 'missing') return answer;
      const opened = await open(repository, key.ref, asker, key.repositoryId);
      if (opened.kind === 'opened') return opened.synced;
      return opened.kind === 'invalid' ? opened : { kind: 'failed', failure: opened };
    },

    listings: (keys: readonly CatalogKey[]) => store.listings(keys),
    ready: (key: CatalogKey, names: readonly string[], commit: string) =>
      store.ready(key, names, commit),
    files: (key: PinnedContent) => store.files(key),

    /**
     * Public repositories for a private marketplace's sync: where an entry's ref leads, and its
     * folder, read as anyone could, on what the asker may have read, and kept for every workspace.
     */
    publicReads(asker: string) {
      const anyone = readerFor(asker);
      return {
        place: (repository: string, ref: string | null, path: string) =>
          askPlace(anyone, { repository, ref, path }, null),
        source: publicSource(anyone, false),
      };
    },

    /**
     * The daily round: every listing a workspace uses whose sync is due, one at a time, until
     * GitHub's limit. How many synced.
     */
    async syncDue(): Promise<number> {
      const now = clock.nowSeconds();
      const inUse = await ports.users.listingsInUse();
      const there = new Set((await store.listingsThere(inUse)).map(catalogKeyText));
      const used = new Set(inUse.map(catalogKeyText));
      const due = await store.due(isoOf(now), isoOf(now - SYNC_CUT_OFF_SECONDS));
      const answers = await Promise.all([
        ...due
          .filter((key) => used.has(catalogKeyText(key)))
          .map((key) => inRound(key, () => sync(key, { asker: null }))),
        ...inUse
          .filter((key) => !there.has(catalogKeyText(key)))
          .map(({ repository, ...key }) => inRound(key, () => readAgain(key, repository))),
      ]);
      return answers.filter((answer) => answer.kind === 'synced').length;
    },

    cleanUp,
  };
}

export type Catalog = ReturnType<typeof createCatalog>;
