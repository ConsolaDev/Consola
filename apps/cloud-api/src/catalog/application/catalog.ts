import {
  MARKETPLACE_PATH,
  marketplaceOfOne,
  PLUGIN_MANIFEST_PATH,
  readMarketplace,
  readPlugin,
} from '@consola/factory-spec';
import type {
  Marketplace,
  MarketplaceEntry,
  MarketplaceRead,
  Plugin,
  PluginFiles,
  PluginProblem,
} from '@consola/factory-spec';
import {
  catalogKeyText,
  contentKeyText,
  maySyncForPerson,
  nextDailySync,
  NO_SUCH_REF,
  placeOf,
  PRIVATE_ELSEWHERE,
  SYNC_CUT_OFF_SECONDS,
  SYNC_THROTTLE_SECONDS,
  syncProblemOf,
  UNREFERENCED_GRACE_SECONDS,
} from '../domain/catalog.js';
import type { CatalogKey, CatalogListing, ContentKey } from '../domain/catalog.js';
import type {
  CatalogStore,
  CatalogUsers,
  Clock,
  FolderRead,
  FoldersAnswer,
  PublicRepositoryReader,
  ReadAsAnyone,
  Resolved,
  Serial,
  StoredContent,
  SyncedEntry,
} from './ports.js';
import { readsAsAnyone } from './publicReads.js';
import type { AnyoneReader } from './publicReads.js';

/*
 * The public plugin catalog's use cases (CON-268). Only a sync reads GitHub, as anyone could: a
 * public marketplace's list at its ref's commit now, where each entry leads, and the folders no
 * sync stored yet, each once for every workspace. Each entry's plugin is read from its folder's
 * stored files, so what workspaces preview and install is what was stored. A sync that does not
 * finish keeps what the last one stored and says why and when it tries again: at GitHub's reset for
 * its rate limit, never in a loop. A person's add or Refresh syncs a listing at most once in ten
 * minutes, whichever workspace asks.
 */

export const MANIFESTS = '.claude-plugin';

/** How many plugins' folders one download reads, so no sync holds every plugin's texts at once. */
const FOLDERS_PER_DOWNLOAD = 20;

export type CatalogPorts = {
  reader: PublicRepositoryReader;
  store: CatalogStore;
  users: CatalogUsers;
  clock: Clock;
  serial: Serial;
  /** Logs a line: ids and codes only, never a repository's text. */
  report?: (line: string) => void;
};

/** What GitHub answered when it could not be read. */
export type Unreadable =
  | { kind: 'not-found' }
  | { kind: 'unavailable' }
  | { kind: 'rate-limited'; resetsAt: string | null };

/** What one sync did. */
export type SyncAnswer =
  | { kind: 'synced' }
  /** Another runs, or, for a person's sync, one began in the last ten minutes. */
  | { kind: 'busy' }
  | { kind: 'missing' }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | { kind: 'failed'; failure: Unreadable; problem: string };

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

/** A public plugin's folder, for a private marketplace's entry that names it. */
export type PublicFolders =
  | { kind: 'read'; folders: Map<string, { content: StoredContent; files: PluginFiles | null }> }
  | { kind: 'refused'; problem: string }
  | Unreadable;

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

/** A list from a repository's `.claude-plugin` folder. */
export function marketplaceFrom(folder: FolderRead | undefined): MarketplaceRead {
  if (!folder) return { ok: false, problems: [{ path: MANIFESTS, message: 'It was not read.' }] };
  if (!folder.ok) return { ok: false, problems: [{ path: MANIFESTS, message: folder.message }] };
  const { texts, binaries } = folder.files;
  for (const path of [MARKETPLACE_PATH, PLUGIN_MANIFEST_PATH]) {
    const name = path.slice(MANIFESTS.length + 1);
    const file = texts.find((each) => each.path === name);
    if (file) {
      return path === MARKETPLACE_PATH
        ? readMarketplace(file.content)
        : marketplaceOfOne(file.content);
    }
    if (binaries.includes(name)) {
      return { ok: false, problems: [{ path, message: 'It is not text.' }] };
    }
  }
  const message =
    'The repository has no `marketplace.json`, and is no plugin of its own (`plugin.json`).';
  return { ok: false, problems: [{ path: MARKETPLACE_PATH, message }] };
}

/** Each entry's plugin from its stored folder's files, or why it cannot be installed. */
export function pluginOf(
  files: PluginFiles | null,
  entry: MarketplaceEntry,
  path: string,
): { ok: true; plugin: Plugin } | { ok: false; problem: string } {
  if (files === null || (files.texts.length === 0 && files.binaries.length === 0)) {
    const problem =
      path === ''
        ? 'The repository holds no file.'
        : 'The repository has no such folder at this commit.';
    return { ok: false, problem };
  }
  const read = readPlugin(files, entry);
  if (!read.ok) return { ok: false, problem: read.problems[0]?.message ?? 'It is no plugin.' };
  return { ok: true, plugin: read.plugin };
}

/** A list as one read found it, with the read it came from. */
type ListRead = {
  repository: string;
  repositoryId: number;
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  problems: PluginProblem[];
  proof: ReadAsAnyone<FoldersAnswer>;
};

type ListAnswer = { kind: 'read'; list: ListRead } | { kind: 'invalid'; problems: PluginProblem[] } | Unreadable;

function invalidRef(ref: string | null): ListAnswer {
  const message =
    ref === null
      ? 'The repository is empty.'
      : 'The repository has no branch, tag or commit of that name.';
  return { kind: 'invalid', problems: [{ path: '', message }] };
}

/** A resolved repository's list, read as anyone could at its commit. */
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
    case 'rate-limited':
      return { kind: 'rate-limited', resetsAt: read.resetsAt };
    case 'too-large':
      return { kind: 'invalid', problems: [{ path: '', message: read.message }] };
    case 'read':
      break;
  }
  const parsed = marketplaceFrom(read.folders[0]);
  if (!parsed.ok) return { kind: 'invalid', problems: parsed.problems };
  return {
    kind: 'read',
    list: {
      repository,
      repositoryId: id,
      commit: sha,
      readAt,
      marketplace: parsed.marketplace,
      problems: parsed.problems,
      proof: read,
    },
  };
}

/** The same reader, asking each repository's ref once for one sync. */
function resolvingOnce(anyone: AnyoneReader): AnyoneReader {
  const asked = new Map<string, Promise<Resolved>>();
  return {
    resolve(repository, ref) {
      const key = `${repository.toLowerCase()} ${ref ?? ''}`;
      const known = asked.get(key);
      if (known) return known;
      const asking = anyone.resolve(repository, ref);
      asked.set(key, asking);
      return asking;
    },
    readFolders: (repository, sha, folders) => anyone.readFolders(repository, sha, folders),
  };
}

/** A sync stopped by what GitHub answered: nothing of it is saved. */
class SyncStopped extends Error {
  constructor(readonly failure: Unreadable) {
    super('A sync stopped on what GitHub answered.');
  }
}

const stopOn = (found: Resolved | FoldersAnswer): never => {
  if (found.kind === 'rate-limited') throw new SyncStopped(found);
  throw new SyncStopped({ kind: 'unavailable' });
};

/** What an entry leads to, before any folder is read. */
type Placed =
  | { name: string; entry: MarketplaceEntry; kind: 'refused'; problem: string }
  | { name: string; entry: MarketplaceEntry; kind: 'folder'; key: ContentKey };

/** The public plugin catalog, on the ports the deployment hands in. */
export function createCatalog(ports: CatalogPorts) {
  const { store, clock, serial } = ports;
  /** Until when, in seconds, the daily round waits for GitHub's rate limit. */
  let limitedUntil = 0;

  async function failed(key: CatalogKey, failure: Unreadable): Promise<SyncAnswer> {
    const { problem, nextAt } = syncProblemOf(failure, clock.nowSeconds());
    await store.saveSyncFailed(key, { problem, nextSyncAt: iso(nextAt) });
    return { kind: 'failed', failure, problem };
  }

  async function invalid(key: CatalogKey, problems: PluginProblem[]): Promise<SyncAnswer> {
    const words = problems[0]?.message ?? 'It is no plugin marketplace.';
    await store.saveSyncFailed(key, {
      problem: `Its list could not be read: ${words}`,
      nextSyncAt: iso(nextDailySync(catalogKeyText(key), clock.nowSeconds())),
    });
    return { kind: 'invalid', problems };
  }

  /** Where each entry leads, its own repository's folders and every other's, read as anyone. */
  async function placeEntries(
    anyone: AnyoneReader,
    list: ListRead,
    ref: string | null,
  ): Promise<Placed[]> {
    const placed: Placed[] = [];
    for (const entry of list.marketplace.plugins) {
      const { name } = entry;
      const place = placeOf({ repository: list.repository, commit: list.commit, ref }, entry);
      if (place.kind === 'unsupported') {
        placed.push({ name, entry, kind: 'refused', problem: place.message });
        continue;
      }
      const repository = place.kind === 'here' ? list.repository : place.repository;
      let commit = place.sha;
      let named = repository;
      if (commit === null) {
        const found = await anyone.resolve(repository, place.ref);
        if (found.kind === 'resolved') {
          if (place.kind === 'here' && found.resolved.id !== list.repositoryId) {
            throw new SyncStopped({ kind: 'not-found' });
          }
          commit = found.resolved.sha;
          named = found.resolved.repository;
        } else if (found.kind === 'not-found' || found.kind === 'no-such-ref') {
          const problem = found.kind === 'not-found' ? PRIVATE_ELSEWHERE : NO_SUCH_REF;
          placed.push({ name, entry, kind: 'refused', problem });
          continue;
        } else {
          stopOn(found);
        }
      }
      placed.push({
        name,
        entry,
        kind: 'folder',
        key: { repository: named, commit: commit ?? '', path: place.path },
      });
    }
    return placed;
  }

  /**
   * Downloads the folders no sync stored yet, a few a download, and keeps them. What each folder
   * is, by `contentKeyText`, with its files when they were just read.
   */
  async function foldersOf(
    anyone: AnyoneReader,
    keys: readonly ContentKey[],
  ): Promise<Map<string, { content: StoredContent; files: PluginFiles | null }>> {
    const found = new Map<string, { content: StoredContent; files: PluginFiles | null }>();
    const known = await store.contentsKnown(keys);
    const groups = new Map<string, ContentKey[]>();
    for (const key of keys) {
      const text = contentKeyText(key);
      const content = known.get(text);
      if (content) {
        found.set(text, { content, files: null });
        continue;
      }
      if (found.has(text)) continue;
      const group = `${key.repository.toLowerCase()} ${key.commit}`;
      const same = groups.get(group) ?? [];
      if (!same.some((each) => each.path === key.path)) same.push(key);
      groups.set(group, same);
    }
    for (const group of groups.values()) {
      for (let at = 0; at < group.length; at += FOLDERS_PER_DOWNLOAD) {
        const batch = group.slice(at, at + FOLDERS_PER_DOWNLOAD);
        const [first] = batch;
        if (!first) continue;
        const paths = batch.map((each) => each.path);
        const read = await anyone.readFolders(
          first.repository,
          first.commit,
          paths.map((path) => ({ path, keep: 'files' as const })),
        );
        if (read.kind === 'unavailable' || read.kind === 'rate-limited') stopOn(read);
        if (read.kind === 'read' || read.kind === 'too-large') {
          await store.keepContent({
            repository: first.repository,
            commit: first.commit,
            paths,
            read,
            readAt: iso(clock.nowSeconds()),
          });
        }
        for (const [index, key] of batch.entries()) {
          const folder = read.kind === 'read' ? read.folders[index] : undefined;
          let content: StoredContent;
          if (read.kind === 'read') {
            content =
              folder?.ok === true
                ? { state: 'read', digest: folder.digest }
                : { state: 'refused', problem: folder?.message ?? 'It was not read.' };
          } else if (read.kind === 'too-large') {
            content = { state: 'refused', problem: read.message };
          } else {
            // A commit anyone cannot read: kept nowhere, and refused in words.
            content = { state: 'refused', problem: PRIVATE_ELSEWHERE };
          }
          found.set(contentKeyText(key), {
            content,
            files: folder?.ok === true ? folder.files : null,
          });
        }
      }
    }
    return found;
  }

  /** Every entry's state, its plugin read from its folder's files unless nothing changed. */
  async function entriesOf(
    anyone: AnyoneReader,
    key: CatalogKey,
    before: CatalogListing | null,
    placed: readonly Placed[],
  ): Promise<Record<string, SyncedEntry>> {
    const folders = placed.filter((each) => each.kind === 'folder');
    const found = await foldersOf(
      anyone,
      folders.map((each) => each.key),
    );
    const unchanged = (each: Extract<Placed, { kind: 'folder' }>) => {
      if (!before || !Object.hasOwn(before.entries, each.name)) return false;
      const was = before.entries[each.name];
      const wasEntry = before.marketplace.plugins.find((entry) => entry.name === each.name);
      return (
        was?.state === 'ready' &&
        contentKeyText(was) === contentKeyText(each.key) &&
        JSON.stringify(wasEntry) === JSON.stringify(each.entry)
      );
    };
    const kept = await store.summaries(
      key,
      folders.filter(unchanged).map((each) => each.name),
    );
    const entries: Record<string, SyncedEntry> = {};
    for (const each of placed) {
      if (each.kind === 'refused') {
        entries[each.name] = { state: 'refused', problem: each.problem, commit: null };
        continue;
      }
      const folder = found.get(contentKeyText(each.key));
      const refused = (problem: string): SyncedEntry => ({
        state: 'refused',
        problem,
        commit: each.key.commit,
        folder: { repository: each.key.repository, path: each.key.path },
      });
      if (!folder || folder.content.state === 'refused') {
        entries[each.name] = refused(folder?.content.state === 'refused' ? folder.content.problem : 'It was not read.');
        continue;
      }
      const summary = kept.get(each.name);
      const read = summary
        ? { ok: true as const, plugin: summary }
        : pluginOf(folder.files ?? (await store.files(each.key)), each.entry, each.key.path);
      entries[each.name] = read.ok
        ? { state: 'ready', ...each.key, digest: folder.content.digest, summary: read.plugin }
        : refused(read.problem);
    }
    return entries;
  }

  async function syncStarted(
    key: CatalogKey,
    given: ListRead | undefined,
  ): Promise<SyncAnswer> {
    const before = await store.listing(key);
    if (!before) return { kind: 'missing' };
    const anyone = resolvingOnce(readsAsAnyone(ports.reader));
    const readAt = iso(clock.nowSeconds());
    let list = given;
    if (!list) {
      const found = await anyone.resolve(before.repository, before.ref);
      if (found.kind === 'no-such-ref') {
        const answer = invalidRef(before.ref);
        return answer.kind === 'invalid' ? invalid(key, answer.problems) : failed(key, { kind: 'unavailable' });
      }
      if (found.kind !== 'resolved') return failed(key, found.kind === 'rate-limited' ? found : { kind: found.kind });
      if (found.resolved.id !== key.repositoryId) return failed(key, { kind: 'not-found' });
      const answer = await listAt(anyone, found, readAt);
      if (answer.kind === 'invalid') return invalid(key, answer.problems);
      if (answer.kind !== 'read') return failed(key, answer);
      list = answer.list;
    }
    const placed = await placeEntries(anyone, list, before.ref);
    const entries = await entriesOf(anyone, key, before, placed);
    const now = clock.nowSeconds();
    const synced = {
      repository: list.repository,
      commit: list.commit,
      readAt: list.readAt,
      marketplace: list.marketplace,
      problems: list.problems,
      entries,
      syncedAt: iso(now),
      nextSyncAt: iso(nextDailySync(catalogKeyText(key), now)),
    };
    if ((await store.saveSync(key, synced, list.proof)) === 'missing') return { kind: 'missing' };
    await dropUnused();
    return { kind: 'synced' };
  }

  /** Rows no listing and no workspace uses, unused an hour or more, go. */
  async function dropUnused(): Promise<void> {
    const [listings, contents] = await Promise.all([
      ports.users.listingsInUse(),
      ports.users.contentsInUse(),
    ]);
    const now = clock.nowSeconds();
    await store.dropUnused(
      { listings, contents },
      { now: iso(now), before: iso(now - UNREFERENCED_GRACE_SECONDS) },
    );
  }

  /** Syncs one listing. It never throws: what goes wrong is kept on the listing, and answered. */
  async function syncListing(
    key: CatalogKey,
    asked: { throttled?: boolean; given?: ListRead } = {},
  ): Promise<SyncAnswer> {
    const now = clock.nowSeconds();
    const started = await store.startSync(key, {
      now: iso(now),
      cutOff: iso(now - SYNC_CUT_OFF_SECONDS),
      notSince: asked.throttled ? iso(now - SYNC_THROTTLE_SECONDS) : undefined,
    });
    if (started !== 'started') return { kind: started };
    try {
      return await syncStarted(key, asked.given);
    } catch (error) {
      if (!(error instanceof SyncStopped)) {
        ports.report?.(
          `A sync of public plugin listing ${catalogKeyText(key)} stopped on an error (${error instanceof Error ? error.name : 'error'}).`,
        );
      }
      return failed(key, error instanceof SyncStopped ? error.failure : { kind: 'unavailable' });
    }
  }

  const sync = (key: CatalogKey, asked: { throttled?: boolean; given?: ListRead } = {}) =>
    serial(() => syncListing(key, asked));

  return {
    /**
     * A person's add of a public repository: the one anyone can read by that name, its listing
     * made from its list now when there is none, and synced, at most once in ten minutes.
     */
    async open(repository: string, ref: string | null): Promise<OpenAnswer> {
      const anyone = readsAsAnyone(ports.reader);
      const found = await anyone.resolve(repository, ref);
      if (found.kind === 'no-such-ref') {
        const answer = invalidRef(ref);
        return answer.kind === 'invalid' ? answer : { kind: 'unavailable' };
      }
      if (found.kind !== 'resolved') return found;
      const key: CatalogKey = { repositoryId: found.resolved.id, ref };
      const named = found.resolved.repository;
      const known = await store.listing(key);
      if (known) {
        const synced = maySyncForPerson(known.sync, clock.nowSeconds())
          ? sync(key, { throttled: true })
          : Promise.resolve<SyncAnswer>({ kind: 'busy' });
        return { kind: 'opened', repositoryId: key.repositoryId, repository: named, synced };
      }
      const answer = await listAt(anyone, found, iso(clock.nowSeconds()));
      if (answer.kind !== 'read') return answer;
      const { list } = answer;
      await store.createListing(
        key,
        {
          repositoryId: key.repositoryId,
          repository: list.repository,
          ref,
          commit: list.commit,
          readAt: list.readAt,
          marketplace: list.marketplace,
          problems: list.problems,
          sync: {
            state: 'syncing',
            problem: null,
            syncedAt: null,
            syncedCommit: null,
            nextSyncAt: null,
            startedAt: null,
          },
        },
        list.proof,
      );
      return {
        kind: 'opened',
        repositoryId: key.repositoryId,
        repository: named,
        synced: sync(key, { given: list }),
      };
    },

    /** A person's Refresh: a sync, unless one began in the last ten minutes. */
    refresh: (key: CatalogKey): Promise<SyncAnswer> => sync(key, { throttled: true }),

    listings: (keys: readonly CatalogKey[]) => store.listings(keys),
    summaries: (key: CatalogKey, names: readonly string[]) => store.summaries(key, names),
    files: (key: ContentKey) => store.files(key),

    /** Where a repository's ref leads now, as anyone could read it, for a private marketplace's entry. */
    async resolvePublic(
      repository: string,
      ref: string | null,
    ): Promise<
      | { kind: 'resolved'; repository: string; commit: string }
      | { kind: 'refused'; problem: string }
      | Unreadable
    > {
      const found = await ports.reader.resolve(repository, ref);
      switch (found.kind) {
        case 'resolved':
          return {
            kind: 'resolved',
            repository: found.resolved.repository,
            commit: found.resolved.sha,
          };
        case 'not-found':
          return { kind: 'refused', problem: PRIVATE_ELSEWHERE };
        case 'no-such-ref':
          return { kind: 'refused', problem: NO_SUCH_REF };
        case 'unavailable':
          return { kind: 'unavailable' };
        case 'rate-limited':
          return { kind: 'rate-limited', resetsAt: found.resetsAt };
      }
    },

    /**
     * Public plugins' folders of one repository at one commit, for a private marketplace's entries:
     * read as anyone could, and kept for every workspace, when none is kept yet.
     */
    async publicFolders(
      repository: string,
      commit: string,
      paths: readonly string[],
    ): Promise<PublicFolders> {
      const keys = paths.map((path) => ({ repository, commit, path }));
      try {
        const found = await foldersOf(readsAsAnyone(ports.reader), keys);
        const folders = new Map<string, { content: StoredContent; files: PluginFiles | null }>();
        for (const key of keys) {
          const folder = found.get(contentKeyText(key));
          if (!folder) continue;
          const files =
            folder.content.state === 'read' ? (folder.files ?? (await store.files(key))) : null;
          folders.set(key.path, { content: folder.content, files });
        }
        return { kind: 'read', folders };
      } catch (error) {
        if (error instanceof SyncStopped) return error.failure;
        throw error;
      }
    },

    /** Syncs every listing a workspace uses whose day is up, one at a time, until GitHub's limit. */
    async syncDue(limit = 50): Promise<number> {
      const now = clock.nowSeconds();
      if (now < limitedUntil) return 0;
      const inUse = new Set((await ports.users.listingsInUse()).map(catalogKeyText));
      const due = await store.due(iso(now), iso(now - SYNC_CUT_OFF_SECONDS), limit);
      let synced = 0;
      for (const key of due.filter((each) => inUse.has(catalogKeyText(each)))) {
        const answer = await sync(key);
        if (answer.kind === 'failed' && answer.failure.kind === 'rate-limited') {
          const resets = answer.failure.resetsAt;
          limitedUntil =
            resets === null ? now + SYNC_CUT_OFF_SECONDS : Math.ceil(Date.parse(resets) / 1000);
          break;
        }
        if (answer.kind === 'synced') synced += 1;
      }
      return synced;
    },
  };
}

export type Catalog = ReturnType<typeof createCatalog>;
