import { readMarketplaceFolder, readPlugin } from '@consola/factory-spec';
import type { MarketplaceEntry, Plugin, PluginFiles, PluginProblem } from '@consola/factory-spec';
import { createLanes } from '../../shared/lanes.js';
import { KEPT_LIST_UNREAD, KEPT_LISTS, keptListOf } from '../../shared/pluginLists.js';
import {
  cutWords,
  DAILY_SYNC_SECONDS,
  folderKey,
  isoOf,
  isSilenceOver,
  nextDailySync,
  stopWords,
  SYNC_CUT_OFF_SECONDS,
  SYNC_LIMITS,
  SYNC_THROTTLE_SECONDS,
  syncEntries,
  UNUSED_GRACE_SECONDS,
} from '../../shared/pluginSync.js';
import type {
  AskedPlace,
  EntriesRead,
  EntryToSync,
  FolderSource,
  FolderState,
  ReadStop,
  RowFacts,
  SyncLimits,
  SyncStop,
} from '../../shared/pluginSync.js';
import {
  NO_SUCH_REF,
  noFilesWords,
  noRefWords,
  placeOf,
  PRIVATE_ELSEWHERE,
  sameRepository,
} from '../../shared/pluginPlace.js';
import { noRoomWords } from '../../shared/pluginRoom.js';
import {
  catalogKeyText,
  KEPT_SYNC_SECONDS,
  LINKS_PER_ROUND,
  maySyncForPerson,
  mayStartForPerson,
  NOT_PUBLIC,
  PUBLIC_ASKED_AGAIN_SECONDS,
  PUBLIC_HOLDS_SECONDS,
  PUBLIC_READS,
  READS_AT_ONCE,
  READS_WAITING_MAX,
} from '../domain/catalog.js';
import type {
  CatalogEntry,
  CatalogKey,
  CatalogListing,
  ContentKey,
  ListingPart,
  PinnedContent,
} from '../domain/catalog.js';
import type { CatalogPorts, PublicList, Resolved } from './ports.js';
import {
  CALLS_PER_RESOLVE,
  createPublicQuota,
  pickReadAsAnyone,
  readsAsAnyone,
} from './publicReads.js';
import type { AnyoneReader, Asker, AskerOrRound } from './publicReads.js';

/*
 * The public plugin catalog's use cases (CON-268): the lists Consola keeps for every workspace
 * (`KEPT_LISTS`) and the public repositories and folders people link, and the plugins of both. A
 * sync, a link's lookup and a plugin someone opens read GitHub, as anyone could, and nothing else
 * does: what workspaces preview and install is what was stored, each folder once for every one.
 *
 * - A sync, about once a day, reads a list at its ref's commit now; of its plugins, those some
 *   workspace installed, and a kept list's own folders, which are of the archive its list came in.
 * - Any other plugin is read when someone opens it (`read`), once for everyone who asks meanwhile.
 *
 * What cannot all be read is left, whole plugins only, and a list that could not be read keeps what
 * was there. What a workspace, and a person, may have read is bounded (`createPublicQuota`). The
 * catalog knows neither: who asks (`Asker`) is only keys to count by, kept in memory.
 */

const MANIFESTS = '.claude-plugin';
/** A sync ends with a cleanup, unless one began this short a while ago. */
const CLEAN_UP_SECONDS = 10 * 60;
/** The lists Consola keeps, by the catalog's keys. */
const KEPT_KEYS: CatalogKey[] = KEPT_LISTS.map(({ repositoryId }) => ({
  repositoryId,
  ref: null,
  path: '',
}));
/** What a list takes to be read: which commit it is at, and its file. */
const READS_OF_A_LIST = { calls: CALLS_PER_RESOLVE, downloads: 1 };
/** The daily round's lane: one listing at a time, beside what people ask for. */
const ROUND_LANE = 'catalog';

/** What GitHub answered when a repository could not be read. */
export type Unreadable = { kind: 'not-found' } | { kind: 'unavailable' } | RateLimitedNow;
type RateLimitedNow = { kind: 'rate-limited'; resetsAt: string | null };

/** What one sync did. */
export type SyncAnswer =
  /** It saved what it read: all of the list, or as much as it could (`cut`). */
  | { kind: 'synced'; cut: boolean }
  /** Nothing was asked: another runs, one began in the last ten minutes, or the round waits its turn. */
  | { kind: 'busy' }
  | { kind: 'missing' }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | { kind: 'failed'; failure: Unreadable };

/** What a person's link to something public leads to. */
export type LookUpAnswer =
  | (CatalogKey & {
      kind: 'found';
      /** As GitHub writes it now. */
      repository: string;
      /** The one plugin of it the link names, when it is a list's own folder. */
      name: string | null;
      /** The commit GitHub has now: the stored list's, or a newer one that is not read yet. */
      commit: string;
      /** The sync of a list that moved, when one was started. */
      synced: Promise<unknown>;
    })
  | { kind: 'invalid'; problems: PluginProblem[] }
  | TooManyFailed
  | Unreadable;

/** Too many of the asker's lookups led to no list: no more is asked until then. No limit of GitHub's. */
type TooManyFailed = { kind: 'too-many-failed'; resetsAt: string | null };

/** How one opened plugin's reading stands. */
export type Reading =
  | { state: 'ready' }
  | { state: 'refused'; problem: string }
  | { state: 'reading' }
  /** A limit stops it: until when, or null when that is not known. */
  | { state: 'waiting'; resumesAt: string | null }
  /** GitHub did not answer. */
  | { state: 'failed' };

/** How one reading ended, and whether only its asker's share of reads stopped it (`isShort`). */
type Ended = { answer: Reading; isShort: boolean };
const ended = (answer: Reading): Ended => ({ answer, isShort: false });

/** A listing as a page reads it, each ready entry with whether it is offered. */
export type ShownListing = Omit<CatalogListing, 'entries'> & {
  entries: Record<
    string,
    | (Extract<CatalogEntry, { state: 'ready' }> & { isOffered: boolean })
    | Extract<CatalogEntry, { state: 'refused' }>
  >;
};

type ListAnswer =
  | { kind: 'read'; list: PublicList }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | { kind: 'not-found' }
  | ReadStop;

const invalidRef = (ref: string | null): { kind: 'invalid'; problems: PluginProblem[] } => ({
  kind: 'invalid',
  problems: [{ path: '', message: noRefWords(ref) }],
});

const NO_PLUGIN_THERE = 'That folder holds no `.claude-plugin/plugin.json`.';

/** A folder's plugin as a list of that one, from the files of its `.claude-plugin` folder. */
function listOfFolder(repository: string, path: string, files: PluginFiles) {
  const texts = files.texts.filter((each) => each.path === 'plugin.json');
  const parsed = readMarketplaceFolder({ texts, binaries: [] });
  if (texts.length === 0 || !parsed.ok) {
    const problems = texts.length === 0 ? [{ path, message: NO_PLUGIN_THERE }] : null;
    return { ok: false as const, problems: problems ?? (parsed.ok ? [] : parsed.problems) };
  }
  const { marketplace, problems } = parsed;
  return {
    ok: true as const,
    marketplace: {
      ...marketplace,
      name: `${repository}/${path}`,
      plugins: marketplace.plugins.map((entry) => ({
        ...entry,
        source: { kind: 'path' as const, path },
      })),
    },
    problems,
  };
}

/** A repository's list, or a folder's, at the commit its ref names now, read as anyone could. */
async function listAt(
  anyone: AnyoneReader,
  found: Extract<Resolved, { kind: 'resolved' }>,
  path: string,
  readAt: string,
): Promise<ListAnswer> {
  const { id, repository, sha } = found.resolved;
  const manifests = path === '' ? MANIFESTS : `${path}/${MANIFESTS}`;
  const read = await anyone.readFolders(repository, sha, [{ path: manifests, keep: 'files' }]);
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
    return { kind: 'invalid', problems: [{ path: manifests, message }] };
  }
  const parsed =
    path === ''
      ? readMarketplaceFolder(folder.files)
      : listOfFolder(repository, path, folder.files);
  if (!parsed.ok) return { kind: 'invalid', problems: parsed.problems };
  const { marketplace, problems } = parsed;
  return {
    kind: 'read',
    list: { repository, repositoryId: id, commit: sha, readAt, marketplace, problems, proof: read },
  };
}

/** Whether a list that was read is no newer than the one stored: of the same second, that one stays. */
const isStale = (list: PublicList, stored: Pick<CatalogListing, 'readAt'> | null): boolean =>
  stored !== null && list.readAt <= stored.readAt;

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

/** An entry of a list, and where it leads. */
function entryToSync(
  anyone: AnyoneReader,
  list: Pick<PublicList, 'repository' | 'repositoryId' | 'commit'>,
  listRef: string | null,
  entry: MarketplaceEntry,
  row: RowFacts | null,
): EntryToSync {
  const { name } = entry;
  const { repository, commit } = list;
  const place = placeOf({ repository, commit, ref: listRef }, entry.source);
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
}

/** The row as it stands, when its folder is the one its entry leads to. */
const isOfFolder = (row: RowFacts | null, place: EntryToSync['place']): boolean =>
  place.kind === 'folder' && row?.folder?.key === folderKey(place.folder);

/** Whether an entry is a folder of a kept list's own repository, whose plugins are read for everyone. */
const isOwnOfKept = (key: CatalogKey, list: PublicList, { place }: EntryToSync): boolean =>
  keptListOf(key) !== null &&
  place.kind === 'folder' &&
  sameRepository(place.folder.repository, list.repository);

/**
 * The entries a sync reads: those some workspace installed, where there is something to ask (the
 * entry leads to another folder or commit than was read, names a branch, or was refused), and, of a
 * list Consola keeps, every folder of its own repository, which is in the archive its list came in.
 */
function entriesOfSync(
  key: CatalogKey,
  list: PublicList,
  entries: readonly EntryToSync[],
  installed: ReadonlySet<string>,
): EntryToSync[] {
  return entries.filter((entry) => {
    const { name, row, place } = entry;
    if (isOwnOfKept(key, list, entry)) return true;
    if (!installed.has(name) || place.kind === 'refused') return false;
    return place.kind === 'ask' || row?.state === 'refused' || !isOfFolder(row, place);
  });
}

/**
 * How a list that workspaces share stands after a sync that left some of its plugins, and when the next
 * one goes on. A limit is said, with no plugin named. A GitHub that did not answer is the list's own
 * failure only where its sync reads for everyone, a kept list's own folders: of a plugin that is read
 * since some workspace installed it, nothing is said (`said` null).
 */
function cutOf(
  key: CatalogKey,
  list: PublicList,
  entries: readonly EntryToSync[],
  read: Pick<EntriesRead<Plugin>, 'left' | 'silent' | 'limit'>,
  now: number,
): { nextAt: number; said: Pick<SyncStop, 'state' | 'problem'> | null } {
  const silent = new Set(read.silent);
  const limited = read.left.filter((name) => !silent.has(name));
  if (limited.length > 0) {
    const { nextAt, ...said } = cutWords({ stop: read.limit, left: limited }, now, true);
    return { nextAt, said };
  }
  const left = entries.flatMap((entry) =>
    silent.has(entry.name) && isOwnOfKept(key, list, entry) ? [entry.name] : [],
  );
  const { nextAt, ...said } = cutWords({ stop: { kind: 'unavailable' }, left }, now, true);
  return { nextAt, said: left.length > 0 ? said : null };
}

/** Reads that note what they find of each repository. */
type NotingReader = AnyoneReader & {
  /** Whether anyone can see a repository, and which it is: asked once, and not again for a while. */
  idOf(repository: string): ReturnType<AnyoneReader['isPublic']>;
  /** Which repository a list was just read of, as its read found it. */
  knows(repository: string, id: number): void;
};

/** The public plugin catalog, on the ports the deployment hands in. */
export function createCatalog(ports: CatalogPorts, limits: Partial<SyncLimits> = {}) {
  const syncLimits = { ...SYNC_LIMITS, ...limits };
  const readLimits = ports.reads ?? PUBLIC_READS;
  const { store, clock, run } = ports;
  const quota = createPublicQuota(clock, readLimits);
  let cleanedAt = Number.NEGATIVE_INFINITY;
  const readerFor = (asker: AskerOrRound) => noting(readsAsAnyone(ports, quota, asker, readLimits));
  /** What was asked of GitHub since is right still, and is not asked again. */
  const askedAgainAt = () => isoOf(clock.nowSeconds() - PUBLIC_ASKED_AGAIN_SECONDS);

  /** Reads that note, of each repository, whether anyone can see it now, and which one it is. */
  function noting(reads: AnyoneReader): NotingReader {
    const ids = new Map<string, number>();
    const found = async (id: number, ...repositories: string[]) => {
      const names = repositories.map((each) => each.toLowerCase());
      const unnoted = names.filter((each) => ids.get(each) !== id);
      if (unnoted.length === 0) return;
      for (const each of unnoted) ids.set(each, id);
      await store.notePublic(unnoted, id, isoOf(clock.nowSeconds()));
    };
    const gone = async (repository: string) => {
      ids.delete(repository.toLowerCase());
      await store.noteNotPublic(repository);
    };
    const isPublic: AnyoneReader['isPublic'] = async (repository) => {
      const answer = await reads.isPublic(repository);
      if (answer.kind === 'public') await found(answer.id, repository);
      else if (answer.kind === 'not-found') await gone(repository);
      return answer;
    };
    return {
      async resolve(repository, ref) {
        const answer = await reads.resolve(repository, ref);
        if (answer.kind === 'resolved') {
          await found(answer.resolved.id, repository, answer.resolved.repository);
        } else if (answer.kind === 'not-found') await gone(repository);
        return answer;
      },
      isPublic,
      readFolders: (repository, commit, folders, options) =>
        reads.readFolders(repository, commit, folders, options),
      knows: (repository, id) => void ids.set(repository.toLowerCase(), id),
      async idOf(repository) {
        const name = repository.toLowerCase();
        const known = ids.get(name);
        if (known !== undefined) return { kind: 'public', id: known };
        // Found public lately: what is stored of another that took the name is refused when it is
        // asked again, and a commit's id names its files whatever repository they are read from.
        const seen = (await store.repositoriesSeen([name])).get(name);
        if (seen && seen.id !== null && seen.publicAt !== null && seen.publicAt >= askedAgainAt()) {
          return { kind: 'public', id: seen.id };
        }
        return isPublic(repository);
      },
    };
  }

  /**
   * Of repositories whose folders are stored, those not found public lately are asked for again,
   * the one asked for longest ago first, until `until` or a limit. One GitHub does not answer for
   * is passed over, up to a few. What each name leads to now (null: nobody can see it), and which
   * names there was no asking of.
   */
  async function askPublic(anyone: NotingReader, repositories: readonly string[], until: number) {
    const names = [...new Set(repositories.map((each) => each.toLowerCase()))];
    const seen = await store.repositoriesSeen(names);
    const foundBefore = askedAgainAt();
    const askedAt = (name: string) => seen.get(name)?.askedAt ?? '';
    const leadsTo = new Map<string, number | null>();
    const wanted: string[] = [];
    for (const name of names) {
      const { id = null, publicAt = null } = seen.get(name) ?? {};
      if (id !== null && publicAt !== null && publicAt >= foundBefore) leadsTo.set(name, id);
      else wanted.push(name);
    }
    wanted.sort((a, b) => (askedAt(a) < askedAt(b) ? -1 : askedAt(a) > askedAt(b) ? 1 : 0));
    const unasked = new Set(wanted);
    let stop: ReadStop | null = null;
    let unanswered = 0;
    for (const name of wanted) {
      if (clock.nowSeconds() >= until || unanswered >= syncLimits.unanswered) break;
      const answer = await anyone.isPublic(name);
      if (answer.kind === 'rate-limited' || answer.kind === 'spent') {
        stop = answer;
        break;
      }
      await store.noteAsked(name, isoOf(clock.nowSeconds()));
      if (answer.kind === 'unavailable') {
        unanswered += 1;
        stop ??= answer;
        continue;
      }
      unasked.delete(name);
      leadsTo.set(name, answer.kind === 'public' ? answer.id : null);
    }
    return { leadsTo, unasked, stop };
  }

  /** Which of these stored folders are offered to a workspace that does not have them. */
  const offered = (keys: readonly ContentKey[]): Promise<Set<string>> =>
    store.offered(keys, isoOf(clock.nowSeconds() - PUBLIC_HOLDS_SECONDS));

  const laneOf = (asker: AskerOrRound) =>
    typeof asker === 'string' ? ROUND_LANE : `${ROUND_LANE} ${asker.workspace}`;

  /** Public folders, read with no credential and kept for every workspace. */
  function publicSource(anyone: NotingReader, arePathsPublic: boolean): FolderSource<PluginFiles> {
    return {
      async known(folders, until) {
        const states = await store.contentsKnown(folders);
        const held = folders.filter((each) => states.get(folderKey(each))?.state === 'read');
        const asked = await askPublic(
          anyone,
          held.map((each) => each.repository),
          until,
        );
        const ids = await store.repositoryIds(held);
        const unasked = new Set<string>();
        for (const folder of held) {
          const name = folder.repository.toLowerCase();
          const leadsTo = asked.leadsTo.get(name) ?? null;
          if (asked.unasked.has(name)) unasked.add(folderKey(folder));
          // Nobody can see it, or the name leads to another repository now. Its files stay while an
          // install is of them, and are offered to nobody else.
          else if (leadsTo === null || ids.get(folderKey(folder)) !== leadsTo) {
            const problem = PRIVATE_ELSEWHERE;
            states.set(folderKey(folder), { state: 'refused', problem, isUnread: true });
          }
        }
        return { states, unasked, stop: asked.stop };
      },
      async read(folders, budget) {
        const [first] = folders;
        if (!first) return { kind: 'stored', states: new Map<string, FolderState>() };
        const { repository, commit } = first;
        const paths = folders.map(({ path }) => path);
        const wanted = paths.map((path) => ({ path, keep: 'files' as const }));
        // Which repository it is, so what is stored is never another's.
        const named = await anyone.idOf(repository);
        if (named.kind === 'not-found') return { kind: 'refused', problem: PRIVATE_ELSEWHERE };
        if (named.kind !== 'public') return named;
        const read = await anyone.readFolders(
          repository,
          commit,
          wanted,
          budget ? { maxBytes: budget.maxBytes } : undefined,
        );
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
        const { id: repositoryId } = named;
        if (read.kind === 'too-large') {
          const content = { repository, repositoryId, commit, paths, read, readAt, arePathsPublic };
          return { kind: 'stored', states: await store.keepContent(content) };
        }
        const maxBytes = budget?.maxBytes ?? Number.POSITIVE_INFINITY;
        const maxStored = budget?.maxStored ?? Number.POSITIVE_INFINITY;
        const batchSize = Math.max(1, budget?.batchSize ?? syncLimits.foldersPerDownload);
        const deadline = budget?.deadline ?? Number.POSITIVE_INFINITY;
        const states = new Map<string, FolderState>();
        const files = new Map<string, { digest: string; files: PluginFiles }>();
        const noRoom = new Set<string>();
        let keptBytes = 0;
        let keptStored = 0;
        let batchIndices: number[] = [];
        const flush = async () => {
          if (batchIndices.length === 0) return;
          const batchPaths: string[] = [];
          for (const index of batchIndices) {
            const path = paths[index];
            if (path !== undefined) batchPaths.push(path);
          }
          const batchRead = pickReadAsAnyone(read, batchIndices);
          const storedStates = await store.keepContent({
            repository,
            repositoryId,
            commit,
            paths: batchPaths,
            read: batchRead,
            readAt,
            arePathsPublic,
          });
          for (const [key, state] of storedStates) states.set(key, state);
          batchIndices = [];
        };
        for (let index = 0; index < folders.length; index++) {
          const folder = folders[index];
          const got = read.folders[index];
          if (!folder || !got) continue;
          if (!got.ok && got.skipped) continue;
          if (batchIndices.length === 0) {
            if (keptStored >= maxStored) {
              noRoom.add(folderKey(folder));
              continue;
            }
            if (keptBytes >= maxBytes || clock.nowSeconds() >= deadline) break;
          }
          batchIndices.push(index);
          if (got.ok) {
            const folderBytes = got.files.texts.reduce(
              (sum, text) => sum + Buffer.byteLength(text.content, 'utf8'),
              0,
            );
            keptBytes += folderBytes;
            keptStored += folderBytes;
            files.set(folderKey(folder), { digest: got.digest, files: got.files });
          }
          if (batchIndices.length >= batchSize) await flush();
        }
        await flush();
        return {
          kind: 'stored',
          states,
          files,
          ...(noRoom.size > 0 ? { noRoom } : {}),
        };
      },
      files: (folder, digest) => store.files({ ...folder, digest }),
    };
  }

  /** Reads a listing's list, unless it was just read, and what it can of its entries, and saves it. */
  async function syncStarted(
    key: CatalogKey,
    started: { startedAt: string; roundAt: string | null },
    asker: AskerOrRound,
    given: PublicList | undefined,
  ): Promise<SyncAnswer> {
    const { startedAt } = started;
    const failed = async (
      failure: Unreadable,
      { state, problem, nextAt }: SyncStop,
    ): Promise<SyncAnswer> => {
      await store.saveSyncStopped(key, startedAt, { state, problem, nextSyncAt: isoOf(nextAt) });
      return { kind: 'failed', failure };
    };
    const daily = () =>
      keptListOf(key) === null
        ? nextDailySync(catalogKeyText(key), clock.nowSeconds())
        : clock.nowSeconds() + KEPT_SYNC_SECONDS;
    const lost = () =>
      failed(
        { kind: 'not-found' },
        {
          state: 'failed',
          problem: NOT_PUBLIC,
          nextAt: clock.nowSeconds() + DAILY_SYNC_SECONDS,
        },
      );

    const before = await store.listing(key);
    if (!before) return { kind: 'missing' };
    const anyone = readerFor(asker);
    let answer: ListAnswer;
    let listUnchanged = false;
    // One read again since it was looked at above is read anew.
    if (given && !isStale(given, before)) answer = { kind: 'read', list: given };
    else {
      const found = await anyone.resolve(before.repository, before.ref);
      if (found.kind === 'no-such-ref') answer = invalidRef(before.ref);
      else if (found.kind !== 'resolved') answer = found;
      // Another repository has the name now, or the name leads to another one.
      else if (found.resolved.id !== key.repositoryId) answer = { kind: 'not-found' };
      else if (
        before.commit !== '' &&
        found.resolved.sha === before.commit &&
        before.problems.length === 0 &&
        (key.path === '' || sameRepository(found.resolved.repository, before.repository))
      ) {
        listUnchanged = true;
        answer = {
          kind: 'read',
          list: {
            repository: found.resolved.repository,
            repositoryId: found.resolved.id,
            commit: found.resolved.sha,
            readAt: isoOf(clock.nowSeconds()),
            marketplace: before.marketplace,
            problems: before.problems,
            proof: found,
          },
        };
      } else answer = await listAt(anyone, found, key.path, isoOf(clock.nowSeconds()));
    }
    switch (answer.kind) {
      case 'invalid': {
        const words = answer.problems[0]?.message ?? 'It is no list of plugins.';
        const problem = `Its list could not be read: ${words}`;
        const stopped = { state: 'failed', problem, nextSyncAt: isoOf(daily()) } as const;
        await store.saveSyncStopped(key, startedAt, stopped);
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
    anyone.knows(list.repository, list.repositoryId);
    const source = publicSource(anyone, true);
    const entryOf = new Map(list.marketplace.plugins.map((entry) => [entry.name, entry]));
    const listedBefore = listUnchanged
      ? null
      : new Map(before.marketplace.plugins.map((entry) => [entry.name, JSON.stringify(entry)]));
    const rows = await store.rows(key);
    const installed = new Set(await ports.users.installedEntries(key));
    /** The entries the list says word for word as it did: their rows are right, or may be. */
    const same = new Set<string>();
    const entries = list.marketplace.plugins.map((entry) => {
      const isSame =
        listedBefore === null || listedBefore.get(entry.name) === JSON.stringify(entry);
      if (isSame) same.add(entry.name);
      const row = (isSame ? rows.get(entry.name) : undefined) ?? null;
      return entryToSync(anyone, list, key.ref, entry, row);
    });
    const read = await syncEntries<PluginFiles, Plugin>({
      entries: entriesOfSync(key, list, entries, installed),
      roundAt: started.roundAt,
      sources: { public: source, private: source },
      read: (name, files, folder) => pluginOf(files, entryOf.get(name), folder.path),
      nowSeconds: () => clock.nowSeconds(),
      limits: syncLimits,
      full: noRoomWords('marketplace', syncLimits),
    });
    // Any other keeps its row, one read since this sync began included.
    const reached = new Set([...read.written.keys(), ...read.unchanged]);
    const kept = [...same].filter((name) => !reached.has(name));
    const now = clock.nowSeconds();
    const isCut = read.left.length > 0;
    const isSilent = isSilenceOver(read, started.roundAt, now);
    const cut = isCut ? cutOf(key, list, entries, read, now) : null;
    const nextAt = cut === null || isSilent ? daily() : cut.nextAt;
    const saved = await store.saveSync(key, startedAt, {
      list,
      listUnchanged,
      written: read.written,
      unchanged: read.unchanged,
      kept,
      mayStay: read.mayStay,
      dropped: read.dropped,
      noRoom: read.noRoom,
      most: syncLimits,
      now: isoOf(now),
      nextSyncAt: isoOf(nextAt),
      cut: cut?.said ?? null,
      isRoundOver: !isCut || isSilent,
    });
    if (saved === 'superseded') return { kind: 'busy' };
    if (now - cleanedAt >= CLEAN_UP_SECONDS) await cleanUp();
    return { kind: 'synced', cut: isCut };
  }

  /** Syncs one listing. It never throws: what goes wrong is kept on the listing, and answered. */
  async function syncListing(
    key: CatalogKey,
    asked: { asker: AskerOrRound; given?: PublicList },
  ): Promise<SyncAnswer> {
    const { asker, given } = asked;
    const now = clock.nowSeconds();
    // Nothing is marked, and nothing asked, while its reads wait their turn.
    const stop = given ? null : quota.stopOf(asker, READS_OF_A_LIST);
    if (stop) {
      // A person hears which: a sync that runs or just began, or a limit, and until when.
      const before = typeof asker === 'string' ? null : await store.listing(key, []);
      const isOnItsWay = before !== null && !mayStartForPerson(before.sync, now);
      return typeof asker === 'string' || isOnItsWay
        ? { kind: 'busy' }
        : { kind: 'failed', failure: unreadable(stop) };
    }
    // It waited, and the list was read again meanwhile: what is stored is newer.
    if (given && isStale(given, await store.listing(key, []))) return { kind: 'busy' };
    const started = await store.startSync(key, {
      now: isoOf(now),
      cutOff: isoOf(now - SYNC_CUT_OFF_SECONDS),
      notSince: typeof asker === 'string' ? undefined : isoOf(now - SYNC_THROTTLE_SECONDS),
    });
    if (started.kind !== 'started') return { kind: started.kind };
    try {
      return await syncStarted(key, started, asker, given);
    } catch (error) {
      ports.log.error(
        `A sync of public plugin listing ${catalogKeyText(key)} stopped on an error.`,
        {
          err: error,
        },
      );
      const { state, problem, nextAt } = stopWords({ kind: 'unavailable' }, clock.nowSeconds());
      const stopped = { state, problem, nextSyncAt: isoOf(nextAt) };
      await store.saveSyncStopped(key, started.startedAt, stopped).catch(() => {});
      return { kind: 'failed', failure: { kind: 'unavailable' } };
    }
  }

  const sync = (key: CatalogKey, asked: { asker: AskerOrRound; given?: PublicList }) =>
    run(laneOf(asked.asker), () => syncListing(key, asked));

  /**
   * A link to something public, or a listing that is gone (`onlyId`: of that repository alone). One
   * that leads to no list counts as failed, from when it begins, so no number at once passes that.
   */
  async function lookUp(
    asked: { repository: string; ref: string | null; path: string },
    asker: Asker,
    onlyId: number | null = null,
  ): Promise<LookUpAnswer> {
    const taken = quota.take(asker, { failed: 1 });
    if (taken.stop) {
      const { stop } = taken;
      const resetsAt = stop.kind === 'spent' ? isoOf(stop.until) : stop.resetsAt;
      return { kind: 'too-many-failed', resetsAt };
    }
    const answer = await foundBy(asked, asker, onlyId);
    if (answer.kind !== 'not-found' && answer.kind !== 'invalid') taken.giveBack({ failed: 1 });
    if (answer.kind !== 'being-read') return answer;
    return { kind: 'invalid', problems: [{ path: 'link', message: KEPT_LIST_UNREAD }] };
  }

  async function foundBy(
    asked: { repository: string; ref: string | null; path: string },
    asker: Asker,
    onlyId: number | null,
  ): Promise<LookUpAnswer | { kind: 'being-read' }> {
    const { path } = asked;
    const anyone = readerFor(asker);
    const found = await anyone.resolve(asked.repository, asked.ref);
    if (found.kind === 'no-such-ref') return invalidRef(asked.ref);
    if (found.kind === 'not-found') return found;
    if (found.kind !== 'resolved') return unreadable(found);
    const { id, repository, sha, defaultBranch } = found.resolved;
    if (onlyId !== null && id !== onlyId) return { kind: 'not-found' };
    const ref = asked.ref === defaultBranch ? null : asked.ref;
    const answer = (key: CatalogKey, name: string | null, synced: Promise<unknown>) => ({
      ...key,
      ...{ kind: 'found' as const, repository, name, commit: sha, synced },
    });

    // A kept list, or the one plugin of it whose own folder the link names, as it is stored.
    const list: CatalogKey = { repositoryId: id, ref, path: '' };
    if (keptListOf(list)) {
      if (path === '') return answer(list, null, Promise.resolve());
      const stored = await store.listing(list);
      // Which of its plugins a folder is, if any, is known once it was read.
      if (!stored || stored.commit === '') return { kind: 'being-read' };
      const own = stored.marketplace.plugins.find(
        ({ source }) => source.kind === 'path' && source.path === path,
      );
      if (own) return answer(list, own.name, Promise.resolve());
    }

    const key: CatalogKey = { repositoryId: id, ref, path };
    const known = await store.listing(key, []);
    const isThere = known !== null && (await store.touchListing(key)) === 'touched';
    const now = clock.nowSeconds();
    if (isThere && (known.commit === sha || !maySyncForPerson(known.sync, now))) {
      return answer(key, null, Promise.resolve());
    }
    const read = await listAt(anyone, found, path, isoOf(now));
    if (read.kind === 'invalid' || read.kind === 'not-found') return read;
    if (read.kind !== 'read') return unreadable(read);
    if (isThere) return answer(key, null, sync(key, { asker, given: read.list }));
    await store.createListing(key, read.list, isoOf(nextDailySync(catalogKeyText(key), now)));
    return answer(key, null, Promise.resolve());
  }

  // Opened plugins, in lanes of their own: a person's never waits behind a long sync.
  const runRead = createLanes(READS_AT_ONCE);
  /** The readings that started, by listing and name: whoever asks meanwhile shares one. */
  const running = new Map<string, Promise<Ended>>();
  /** The same of one asker's, those that wait included, so a page that asks again starts no more. */
  const askedFor = new Map<string, Promise<Reading>>();
  const waitingOf = new Map<string, number>();

  /** An entry that was read, unless GitHub has to be asked of it again: then null. */
  async function standing(
    listing: CatalogListing,
    { row, place }: EntryToSync,
    name: string,
  ): Promise<Reading | null> {
    // Nothing would be read of it.
    if (place.kind === 'refused') return { state: 'refused', problem: place.problem };
    const entry = Object.hasOwn(listing.entries, name) ? listing.entries[name] : undefined;
    if (!entry || !row) return null;
    const isAskedLately = row.checkedAt >= askedAgainAt();
    if (entry.state === 'refused') {
      const leads = row.folder === null || place.kind === 'ask' || isOfFolder(row, place);
      return leads && isAskedLately ? { state: 'refused', problem: entry.problem } : null;
    }
    const isRight = place.kind === 'ask' ? isAskedLately : isOfFolder(row, place);
    if (!isRight) return null;
    const isPublic = await store.offered([entry], askedAgainAt());
    return isPublic.has(folderKey(entry)) ? { state: 'ready' } : null;
  }

  /** A stored version of an entry that may still be installed, when nothing newer can be read now. */
  async function olderOr(key: CatalogKey, name: string, otherwise: Reading): Promise<Reading> {
    const entries = (await store.listing(key, [name]))?.entries ?? {};
    const entry = Object.hasOwn(entries, name) ? entries[name] : undefined;
    if (entry?.state !== 'ready') return otherwise;
    const isPublic = await store.offered([entry], askedAgainAt());
    return isPublic.has(folderKey(entry)) ? { state: 'ready' } : otherwise;
  }

  /**
   * An entry of a listing with what it needs to be read, or null when the list has none of it. No
   * other plugin of the list is read: a page asks again every few seconds.
   */
  async function opened(key: CatalogKey, name: string, anyone: NotingReader) {
    const listing = await store.listing(key, [name]);
    const [entry] = listing?.marketplace.plugins ?? [];
    if (!listing || !entry) return null;
    const row = (await store.rows(key, [name])).get(name) ?? null;
    return { listing, entry, toSync: entryToSync(anyone, listing, key.ref, entry, row) };
  }

  async function readNow(key: CatalogKey, name: string, asker: Asker): Promise<Ended> {
    const anyone = readerFor(asker);
    const found = await opened(key, name, anyone);
    // Its list moved, or goes: the page asks again, and finds what is there then.
    if (!found) return ended({ state: 'reading' });
    const { listing, entry, toSync } = found;
    const now = await standing(listing, toSync, name);
    if (now) return ended(now);
    const source = publicSource(anyone, true);
    const read = await syncEntries<PluginFiles, Plugin>({
      entries: [toSync],
      roundAt: null,
      sources: { public: source, private: source },
      read: (_name, files, folder) => pluginOf(files, entry, folder.path),
      nowSeconds: () => clock.nowSeconds(),
      // GitHub not answering once is the answer: it is said, and never kept.
      limits: { ...syncLimits, unanswered: 1 },
      full: noRoomWords('marketplace', syncLimits),
    });
    const { stop } = read;
    if (stop?.kind === 'unavailable') return ended(await olderOr(key, name, { state: 'failed' }));
    if (stop?.kind === 'spent') {
      const waiting: Reading = { state: 'waiting', resumesAt: isoOf(stop.until) };
      return { answer: await olderOr(key, name, waiting), isShort: true };
    }
    if (stop?.kind === 'rate-limited') {
      return ended(await olderOr(key, name, { state: 'waiting', resumesAt: stop.resetsAt }));
    }
    if (read.left.length > 0) return ended(await olderOr(key, name, { state: 'failed' }));
    const isLink = keptListOf(key) === null;
    const installed = new Set(isLink ? await ports.users.installedEntries(key) : []);
    const saved = await store.saveEntry(key, listing.commit, name, {
      row: read.written.get(name) ?? null,
      dropped: read.dropped.includes(name),
      mayStay: read.mayStay.includes(name),
      most: syncLimits,
      opened: isLink ? { most: syncLimits.opened, installed } : null,
      now: isoOf(clock.nowSeconds()),
    });
    if (saved === 'moved') return ended({ state: 'reading' });
    const entries = (await store.listing(key, [name]))?.entries ?? {};
    const after = Object.hasOwn(entries, name) ? entries[name] : undefined;
    if (after?.state === 'refused') return ended({ state: 'refused', problem: after.problem });
    return ended(await olderOr(key, name, { state: 'reading' }));
  }

  /** A reading that starts now: those who ask meanwhile share it. */
  async function started(
    key: CatalogKey,
    text: string,
    work: () => Promise<Ended>,
  ): Promise<Reading> {
    const reading = work().catch((error: unknown): Ended => {
      ports.log.error(
        `Reading a plugin of public listing ${catalogKeyText(key)} stopped on an error.`,
        { err: error },
      );
      return ended({ state: 'failed' });
    });
    running.set(text, reading);
    const { answer } = await reading;
    if (running.get(text) === reading) running.delete(text);
    return answer;
  }

  /** What a reading under way answers, or null: there is none, or only its asker's share ended it. */
  async function shared(text: string): Promise<Reading | null> {
    const reading = await running.get(text);
    return reading && !reading.isShort ? reading.answer : null;
  }

  /**
   * Reads an opened plugin, once for everyone who asks while it is read: the first of them pays. One
   * that only waits its turn is nobody else's, so no workspace's queue keeps another's reading back.
   */
  async function inTurn(
    key: CatalogKey,
    name: string,
    asker: Asker,
    text: string,
  ): Promise<Reading> {
    const now = await shared(text);
    if (now) return now;
    const { workspace } = asker;
    const waiting = waitingOf.get(workspace) ?? 0;
    if (waiting >= READS_WAITING_MAX) {
      return olderOr(key, name, { state: 'waiting', resumesAt: null });
    }
    waitingOf.set(workspace, waiting + 1);
    try {
      return await runRead(
        workspace,
        async () => (await shared(text)) ?? started(key, text, () => readNow(key, name, asker)),
      );
    } finally {
      const left = (waitingOf.get(workspace) ?? 1) - 1;
      if (left > 0) waitingOf.set(workspace, left);
      else waitingOf.delete(workspace);
    }
  }

  function readOpened(key: CatalogKey, name: string, asker: Asker): Promise<Reading> {
    const text = `${catalogKeyText(key)} ${name}`;
    const own = `${asker.workspace} ${asker.person ?? ''} ${text}`;
    const asked = askedFor.get(own);
    if (asked) return asked;
    const reading = inTurn(key, name, asker, text).finally(() => askedFor.delete(own));
    askedFor.set(own, reading);
    return reading;
  }

  async function read(key: CatalogKey, name: string, asker: Asker): Promise<Reading> {
    // Most are read already: that waits for nothing, and counts for nobody.
    const found = await opened(key, name, readerFor(asker));
    const now = found && (await standing(found.listing, found.toSync, name));
    return now ?? readOpened(key, name, asker);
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
      { listings: [...KEPT_KEYS, ...listings], contents },
      { now: isoOf(now), before: isoOf(now - UNUSED_GRACE_SECONDS) },
    );
  }

  const ensureKept = () => store.ensureListings(KEPT_LISTS, isoOf(clock.nowSeconds()));

  /** The round's syncs that wait or run, so none is asked for twice. */
  const pending = new Set<string>();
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

  return {
    /** What a person's link to a public repository, or a folder of one, leads to. */
    lookUp: (
      repository: string,
      ref: string | null,
      path: string,
      asker: Asker,
    ): Promise<LookUpAnswer> => lookUp({ repository, ref, path }, asker),

    /** A plugin someone opened: read from GitHub, unless what is stored is right still. */
    read,

    /**
     * A person's Sync now: a sync, unless one runs or began in the last ten minutes (`busy`), or what
     * the asker, or GitHub, allows is spent (`failed`, with until when). Then what is stored, and how
     * its syncs stand, stay as they were.
     */
    async refresh(listing: CatalogKey & { repository: string }, asker: Asker): Promise<SyncAnswer> {
      const { repository, ...key } = listing;
      if (keptListOf(key)) await ensureKept();
      const answer = await sync(key, { asker });
      if (answer.kind !== 'missing') return answer;
      // What a workspace uses and the catalog does not hold: read by its name, and only itself.
      const found = await lookUp(
        { repository, ref: key.ref, path: key.path },
        asker,
        key.repositoryId,
      );
      if (found.kind === 'found') return { kind: 'synced', cut: false };
      if (found.kind === 'invalid') return found;
      if (found.kind !== 'too-many-failed') return { kind: 'failed', failure: found };
      return { kind: 'failed', failure: { kind: 'rate-limited', resetsAt: found.resetsAt } };
    },

    /** As much of each as is asked for, as pages show it: each ready entry with whether it is offered. */
    async listings(parts: readonly ListingPart[]): Promise<ShownListing[]> {
      const listings = await store.listings(parts);
      const isOffered = await offered(
        listings.flatMap(({ entries }) =>
          Object.values(entries).flatMap((each) => (each.state === 'ready' ? [each] : [])),
        ),
      );
      return listings.map((listing) => ({
        ...listing,
        entries: Object.fromEntries(
          Object.entries(listing.entries).map(([name, each]) => [
            name,
            each.state === 'ready' ? { ...each, isOffered: isOffered.has(folderKey(each)) } : each,
          ]),
        ),
      }));
    },
    async ready(key: CatalogKey, names: readonly string[], commit: string) {
      const ready = await store.ready(key, names, commit);
      const isOffered = await offered([...ready.values()]);
      return new Map([...ready].filter(([, each]) => isOffered.has(folderKey(each))));
    },
    /**
     * Of those, the ones a workspace may install now: whose repository was found public in the last
     * 20 hours, or that it has already (`held`). Any other is read again first, which asks.
     */
    async installable(
      key: CatalogKey,
      names: readonly string[],
      commit: string,
      held: readonly ContentKey[],
    ) {
      const ready = await store.ready(key, names, commit);
      const isPublic = await store.offered([...ready.values()], askedAgainAt());
      const has = new Set(held.map(folderKey));
      return new Map(
        [...ready].filter(([, each]) => isPublic.has(folderKey(each)) || has.has(folderKey(each))),
      );
    },
    /** Which of these stored folders are offered, by `folderKey`. */
    offered,
    files: (key: PinnedContent) => store.files(key),

    /**
     * Public repositories for a private marketplace's sync: where an entry's ref leads, and its
     * folder, read as anyone could, on what the asker may have read, and kept for every workspace.
     */
    publicReads(asker: Asker) {
      const anyone = readerFor(asker);
      return {
        place: (repository: string, ref: string | null, path: string) =>
          askPlace(anyone, { repository, ref, path }, null),
        source: publicSource(anyone, false),
      };
    },

    /**
     * The daily round: the kept lists whose sync is due, then the links that are due and something is
     * installed from, at most `LINKS_PER_ROUND` of them, one at a time, until GitHub's limit. A kept
     * list that was never read is due: that is its first load. How many synced.
     */
    async syncDue(): Promise<number> {
      await ensureKept();
      const now = clock.nowSeconds();
      const inUse = (await ports.users.listingsInUse()).filter((each) => each.isInstalled);
      const used = new Set(inUse.map(catalogKeyText));
      const due = await store.due(isoOf(now), isoOf(now - SYNC_CUT_OFF_SECONDS));
      const lists = due.filter((key) => keptListOf(key) !== null);
      const links = due
        .filter((key) => keptListOf(key) === null && used.has(catalogKeyText(key)))
        .slice(0, LINKS_PER_ROUND);
      const synced = (keys: readonly CatalogKey[], asker: 'lists' | 'links') =>
        keys.map((key) => inRound(key, () => sync(key, { asker })));
      const answers = await Promise.all([...synced(lists, 'lists'), ...synced(links, 'links')]);
      return answers.filter((answer) => answer.kind === 'synced').length;
    },

    cleanUp,
  };
}

export type Catalog = ReturnType<typeof createCatalog>;
