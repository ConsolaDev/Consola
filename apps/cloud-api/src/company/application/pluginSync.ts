import { readMarketplaceFolder, readPlugin } from '@consola/factory-spec';
import type { MarketplaceEntry, Plugin, PluginFiles, PluginProblem } from '@consola/factory-spec';
import type { RunInLane } from '../../shared/lanes.js';
import {
  NO_SUCH_COMMIT,
  NO_SUCH_REF,
  noFilesWords,
  noRefWords,
  placeOf,
} from '../../shared/pluginPlace.js';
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
  EntryToSync,
  FolderSource,
  FolderState,
  ReadStop,
  SyncLimits,
  SyncStop,
} from '../../shared/pluginSync.js';
import { noRoomWords } from '../../shared/pluginRoom.js';
import { NOT_COVERED } from '../domain/plugins.js';
import type { Listing } from '../domain/plugins.js';
import type {
  PluginStore,
  PrivateKey,
  PrivateList,
  PublicPluginCatalog,
  SyncAnswer,
  Unreadable,
} from './pluginPorts.js';
import { openPrivateRepository } from './pluginRepositories.js';
import type { Opened, OwnRepository, RepositoryAccessPorts } from './pluginRepositories.js';

/*
 * A private marketplace's sync (CON-268), the one thing that reads GitHub for it, with the
 * workspace's token for its own repository alone. It reads the list at the ref's commit now and,
 * for every entry, where it leads; downloads only the folders it has not stored yet; reads each
 * entry's plugin from its stored files (`syncEntries`); and saves the entries, so preview, install
 * and update read nothing but what was stored. An entry in another repository is read as anyone
 * could, by the public plugin catalog, which keeps it for every workspace. A sync that cannot read
 * it all saves what it did, whole plugins only, says what it left and goes on at the next one; one
 * that could not read the list keeps what was there.
 *
 * Nothing one workspace does stops another's: its syncs wait in a lane of their own, a rate limit
 * is its installation's, and what it reads with no credential comes off its own part of those.
 */

/** The folder of a repository that holds its marketplace's file, or a plugin's manifest. */
const MANIFESTS = '.claude-plugin';

/** A push syncs a marketplace at most this often; one that comes sooner waits for the round. */
const PUSH_SPACING_SECONDS = 60;

/** What a private sync needs. */
export type SyncPorts = RepositoryAccessPorts & {
  store: PluginStore;
  catalog: Pick<PublicPluginCatalog, 'publicReads'>;
  /** The queue every plugin sync of the process runs in. */
  run: RunInLane;
};

export type ListAnswer =
  | { kind: 'read'; list: Omit<PrivateList, 'installationId'> }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | Unreadable;

/** A repository's list through its owner's opening of it, at the commit `ref` names now. */
export async function readOwnList(
  own: OwnRepository,
  ref: string | null,
  readAt: string,
  before?: Pick<Listing, 'commit' | 'marketplace' | 'problems'>,
): Promise<ListAnswer> {
  const found = await own.resolve(ref);
  if (found.kind === 'no-such-ref') {
    return { kind: 'invalid', problems: [{ path: '', message: noRefWords(ref) }] };
  }
  if (found.kind !== 'resolved') return found;
  const { id, repository, sha } = found.resolved;
  if (before && before.commit !== '' && sha === before.commit && before.problems.length === 0) {
    return {
      kind: 'read',
      list: {
        repository,
        repositoryId: id,
        commit: sha,
        readAt,
        marketplace: before.marketplace,
        problems: before.problems,
      },
    };
  }
  const read = await own.readFolders(sha, [{ path: MANIFESTS, keep: 'files' }]);
  switch (read.kind) {
    case 'not-found':
    case 'unavailable':
    case 'rate-limited':
      return read;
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
    list: { repository, repositoryId: id, commit: sha, readAt, marketplace, problems },
  };
}

/** The workspace's own repository cannot be read any more: the sync saves nothing of it. */
class RepositoryLost extends Error {}
/** The marketplace was removed as it synced. */
class MarketplaceGone extends Error {}

const keyText = (key: PrivateKey) => `${key.workspaceId} ${key.sourceId}`;

/** A private marketplace's folders, read with the workspace's token for its repository. */
function ownSource(ports: SyncPorts, key: PrivateKey, opening: Opened): FolderSource<PluginFiles> {
  const { store, clock, limits } = ports;
  const { own, installationId } = opening;
  // Asked once a sync, however many of its entries pin a commit that is not there.
  let stillThere: ReturnType<typeof own.resolve> | undefined;
  return {
    async known(folders) {
      const states = await store.contentsKnown(key, folders, isoOf(clock.nowSeconds()));
      return { states, unasked: new Set<string>(), stop: null };
    },
    async read(folders, budget) {
      const [first] = folders;
      const states = new Map<string, FolderState>();
      if (!first) return { kind: 'stored', states };
      const { commit } = first;
      const paths = folders.map(({ path }) => path);
      const wanted = paths.map((path) => ({ path, keep: 'files' as const }));
      const read = await own.readFolders(commit, wanted);
      if (read.kind === 'not-found') {
        // An entry may pin any commit: only a repository that is not found itself is lost.
        stillThere ??= own.resolve(null);
        const still = await stillThere;
        if (still.kind === 'not-found') throw new RepositoryLost();
        if (still.kind === 'rate-limited') limits.reached(installationId, still.resetsAt);
        if (still.kind === 'rate-limited' || still.kind === 'unavailable') return still;
        return { kind: 'refused', problem: NO_SUCH_COMMIT };
      }
      if (read.kind === 'unavailable') return read;
      if (read.kind === 'rate-limited') {
        limits.reached(installationId, read.resetsAt);
        return read;
      }
      const readAt = isoOf(clock.nowSeconds());
      if (read.kind === 'too-large') {
        const kept = await store.keepContent(key, { commit, paths, read, readAt });
        if (kept === 'gone') throw new MarketplaceGone();
        for (const [index, folder] of folders.entries()) {
          const state = kept[index];
          if (state) states.set(folderKey(folder), state);
        }
        return { kind: 'stored', states };
      }
      const maxBytes = budget?.maxBytes ?? Number.POSITIVE_INFINITY;
      const maxStored = budget?.maxStored ?? Number.POSITIVE_INFINITY;
      const batchSize = Math.max(1, budget?.batchSize ?? SYNC_LIMITS.foldersPerDownload);
      const deadline = budget?.deadline ?? Number.POSITIVE_INFINITY;
      const files = new Map<string, { digest: string; files: PluginFiles }>();
      const noRoom = new Set<string>();
      let keptBytes = 0;
      let keptStored = 0;
      let batchIndices: number[] = [];
      const flush = async () => {
        if (batchIndices.length === 0) return;
        const batchPaths: string[] = [];
        const batchFolders: typeof read.folders = [];
        for (const index of batchIndices) {
          const path = paths[index];
          const got = read.folders[index];
          if (path !== undefined && got !== undefined) {
            batchPaths.push(path);
            batchFolders.push(got);
          }
        }
        const kept = await store.keepContent(key, {
          commit,
          paths: batchPaths,
          read: { kind: 'read', folders: batchFolders },
          readAt,
        });
        if (kept === 'gone') throw new MarketplaceGone();
        for (const [at, index] of batchIndices.entries()) {
          const folder = folders[index];
          const state = kept[at];
          if (folder && state) states.set(folderKey(folder), state);
        }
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
    files: (folder, digest) => store.privateFiles(key, { ...folder, digest }),
  };
}

type PublicReads = ReturnType<PublicPluginCatalog['publicReads']>;

/** Where an entry of the marketplace's own repository leads, for one that pins no commit. */
async function askOwnPlace(
  ports: SyncPorts,
  opening: Opened,
  at: { ref: string | null; path: string },
): Promise<AskedPlace> {
  const { own, installationId } = opening;
  const found = await own.resolve(at.ref);
  switch (found.kind) {
    case 'resolved': {
      const { repository, sha } = found.resolved;
      return {
        kind: 'folder',
        folder: { home: 'private', repository, commit: sha, path: at.path },
      };
    }
    case 'no-such-ref':
      return { kind: 'refused', problem: NO_SUCH_REF };
    case 'not-found':
      throw new RepositoryLost();
    case 'rate-limited':
      ports.limits.reached(installationId, found.resetsAt);
      return found;
    case 'unavailable':
      return found;
  }
}

/** Where each entry of a private list leads: its own folders with its token, others' as anyone. */
function entriesToSync(
  ports: SyncPorts,
  opening: Opened,
  reads: PublicReads,
  list: PrivateList,
  before: { ref: string | null; listing: Listing },
  rows: Awaited<ReturnType<PluginStore['rows']>>,
): EntryToSync[] {
  const listedBefore = new Map(
    before.listing.marketplace.plugins.map((entry) => [entry.name, JSON.stringify(entry)]),
  );
  const { repository, commit } = list;
  return list.marketplace.plugins.map((entry): EntryToSync => {
    const { name } = entry;
    const same = listedBefore.get(name) === JSON.stringify(entry);
    const row = (same ? rows.get(name) : undefined) ?? null;
    const place = placeOf({ repository, commit, ref: before.ref }, entry.source);
    if (place.kind === 'unsupported') {
      return { name, row, place: { kind: 'refused', problem: place.message } };
    }
    const { sha, ref, path } = place;
    const home = place.kind === 'own' ? 'private' : 'public';
    const named = place.kind === 'own' ? repository : place.repository;
    if (sha !== null) {
      const folder = { home, repository: named, commit: sha, path } as const;
      return { name, row, place: { kind: 'folder', folder } };
    }
    const ask = () =>
      place.kind === 'own'
        ? askOwnPlace(ports, opening, { ref, path })
        : reads.place(named, ref, path);
    return { name, row, place: { kind: 'ask', home, ask } };
  });
}

/** A plugin, from its folder's stored files and its entry, or why it cannot be installed. */
function pluginOf(
  files: PluginFiles | null,
  entry: MarketplaceEntry | undefined,
  path: string,
): { ok: true; summary: Plugin } | { ok: false; problem: string } {
  if (files === null || (files.texts.length === 0 && files.binaries.length === 0)) {
    return { ok: false, problem: noFilesWords(path) };
  }
  const read = readPlugin(files, entry);
  if (!read.ok) return { ok: false, problem: read.problems[0]?.message ?? 'It is no plugin.' };
  return { ok: true, summary: read.plugin };
}

/** A sync to run: who asked for it (null: nobody), and its list when that was just read. */
type Asked = { person: string | null; given?: PrivateList };

/** Reads the list, unless it was just read, and what it can of its entries, and saves it. */
async function syncStarted(
  ports: SyncPorts,
  key: PrivateKey,
  started: { startedAt: string; roundAt: string | null },
  { person, given }: Asked,
  syncLimits: SyncLimits,
): Promise<SyncAnswer> {
  const { store, clock, limits } = ports;
  const { startedAt } = started;
  const now = () => clock.nowSeconds();
  const unread = async (failure: Unreadable): Promise<SyncAnswer> => {
    const isLost = failure.kind === 'not-found';
    const { state, problem, nextAt }: SyncStop = isLost
      ? { state: 'failed', problem: NOT_COVERED, nextAt: now() + DAILY_SYNC_SECONDS }
      : stopWords(failure, now());
    // A GitHub that did not answer says nothing of whether it can be read.
    const stopped = {
      state,
      problem,
      nextSyncAt: isoOf(nextAt),
      ...(isLost ? { lost: true } : {}),
    };
    await store.saveSyncStopped(key, startedAt, stopped);
    return { kind: 'failed', failure };
  };

  const before = await store.privateListing(key);
  if (!before) return { kind: 'missing' };
  const opening = await openPrivateRepository(ports, key.workspaceId, before.repositoryId);
  if (opening.kind !== 'opened') return unread(opening);
  try {
    const answer: ListAnswer = given
      ? { kind: 'read', list: given }
      : await readOwnList(opening.own, before.ref, isoOf(now()), before.listing);
    if (answer.kind === 'invalid') {
      const words = answer.problems[0]?.message ?? 'It is no list of plugins.';
      const problem = `Its list could not be read: ${words}`;
      const nextSyncAt = isoOf(nextDailySync(keyText(key), now()));
      const stopped = { state: 'failed', problem, nextSyncAt, lost: false } as const;
      await store.saveSyncStopped(key, startedAt, stopped);
      return answer;
    }
    if (answer.kind === 'rate-limited') limits.reached(opening.installationId, answer.resetsAt);
    if (answer.kind !== 'read') return await unread(answer);

    const list: PrivateList = { ...answer.list, installationId: opening.installationId };
    const reads = ports.catalog.publicReads({ workspace: key.workspaceId, person });
    const entryOf = new Map(list.marketplace.plugins.map((entry) => [entry.name, entry]));
    // What is left of the workspace's room may be less than one marketplace's own.
    const left = Math.max(0, syncLimits.workspaceStored - (await store.bytesOfOthers(key)));
    const isWorkspaceFull = left < syncLimits.stored;
    const read = await syncEntries<PluginFiles, Plugin>({
      entries: entriesToSync(ports, opening, reads, list, before, await store.rows(key)),
      roundAt: started.roundAt,
      sources: { private: ownSource(ports, key, opening), public: reads.source },
      read: (name, files, folder) => pluginOf(files, entryOf.get(name), folder.path),
      nowSeconds: now,
      limits: { ...syncLimits, stored: Math.min(left, syncLimits.stored) },
      full: noRoomWords(isWorkspaceFull ? 'workspace' : 'marketplace', syncLimits),
    });
    const isCut = read.left.length > 0;
    const cut = isCut ? cutWords(read, now()) : null;
    const isSilent = isSilenceOver(read, started.roundAt, now());
    const daily = nextDailySync(keyText(key), now());
    const saved = await store.saveSync(key, startedAt, {
      list,
      written: read.written,
      unchanged: read.unchanged,
      kept: [...read.reachedBefore, ...read.leftStay],
      mayStay: read.mayStay,
      dropped: read.dropped,
      noRoom: read.noRoom,
      most: syncLimits,
      now: isoOf(now()),
      nextSyncAt: isoOf(cut === null || isSilent ? daily : cut.nextAt),
      cut,
      isRoundOver: !isCut || isSilent,
    });
    if (saved === 'superseded') return { kind: 'busy' };
    // What this sync did not find and nothing uses goes now: only this marketplace's own syncs
    // store in it, one at a time, so a repository pushed often holds little more than it lists.
    await store.dropUnused(startedAt, key);
    return { kind: 'synced', cut: isCut };
  } catch (error) {
    if (error instanceof RepositoryLost) return await unread({ kind: 'not-found' });
    if (error instanceof MarketplaceGone) return { kind: 'missing' };
    throw error;
  } finally {
    await opening.close();
  }
}

/** Whether a pushed ref is the one a marketplace is read at: its own, or the default branch. */
function pushedTo(
  ref: string | null,
  pushed: { ref: string | null; defaultBranch: string | null },
): boolean {
  if (pushed.ref === null) return true;
  const wanted = ref ?? pushed.defaultBranch;
  if (wanted === null) return true;
  return pushed.ref === `refs/heads/${wanted}` || pushed.ref === `refs/tags/${wanted}`;
}

/**
 * The workspaces' private syncs, each in its workspace's lane: a person's add or Refresh (at most
 * once in ten minutes), the daily round (`syncDue`) and a push to a private marketplace's
 * repository (`pushed`). None throws.
 */
export function createPluginSyncs(ports: SyncPorts, limits: Partial<SyncLimits> = {}) {
  const syncLimits = { ...SYNC_LIMITS, ...limits };
  const { store, clock } = ports;

  /** Syncs one private listing. What goes wrong is kept on it, and answered. */
  async function syncListing(
    key: PrivateKey,
    asked: Asked & { notWithin?: number; wanted?: boolean },
  ): Promise<SyncAnswer> {
    const now = clock.nowSeconds();
    const started = await store.startSync(key, {
      now: isoOf(now),
      cutOff: isoOf(now - SYNC_CUT_OFF_SECONDS),
      notSince: asked.notWithin === undefined ? undefined : isoOf(now - asked.notWithin),
    });
    if (started.kind !== 'started') {
      if (started.kind === 'busy' && asked.wanted) await store.wantSync(key);
      return { kind: started.kind };
    }
    try {
      return await syncStarted(ports, key, started, asked, syncLimits);
    } catch (error) {
      ports.log.error(
        `A plugin sync of workspace ${key.workspaceId}'s marketplace ${key.sourceId} stopped on an error.`,
        { workspaceId: key.workspaceId, err: error },
      );
      const stop: ReadStop = { kind: 'unavailable' };
      const { state, problem, nextAt } = stopWords(stop, clock.nowSeconds());
      const stopped = { state, problem, nextSyncAt: isoOf(nextAt) };
      await store.saveSyncStopped(key, started.startedAt, stopped).catch(() => {});
      return { kind: 'failed', failure: stop };
    }
  }

  const inLane = (key: PrivateKey, work: () => Promise<SyncAnswer>) =>
    ports.run(`workspace ${key.workspaceId}`, work);

  /** The syncs of the round, and of pushes, that wait their turn: each is asked for once. */
  const waiting = new Set<string>();
  async function once(
    what: string,
    key: PrivateKey,
    work: () => Promise<SyncAnswer>,
  ): Promise<SyncAnswer> {
    const text = `${what} ${keyText(key)}`;
    if (waiting.has(text)) return { kind: 'busy' };
    waiting.add(text);
    return inLane(key, () => {
      // Not once it starts: a push that comes after it read the list is another.
      waiting.delete(text);
      return work();
    });
  }

  return {
    /** The sync of a marketplace `person` just added, whose list was read. */
    syncAdded: (key: PrivateKey, person: string, list: PrivateList): Promise<SyncAnswer> =>
      inLane(key, () => syncListing(key, { person, given: list })),

    /** `person`'s Sync now: a sync, unless one began in the last ten minutes. */
    refresh: (key: PrivateKey, person: string): Promise<SyncAnswer> =>
      inLane(key, () => syncListing(key, { person, notWithin: SYNC_THROTTLE_SECONDS })),

    /** Syncs every private listing whose day is up. One workspace's never waits for another's. */
    async syncDue(): Promise<number> {
      const now = clock.nowSeconds();
      const due = await store.due(isoOf(now), isoOf(now - SYNC_CUT_OFF_SECONDS));
      const answers = await Promise.all(
        due.map((key) => once('round', key, () => syncListing(key, { person: null }))),
      );
      return answers.filter((answer) => answer.kind === 'synced').length;
    },

    /**
     * A signed push to a repository the workspace holds through the app: its private marketplaces
     * of that repository read at the ref pushed sync, at most once a minute each.
     */
    async pushed(
      workspaceId: string,
      push: { repositoryId: number; ref: string | null; defaultBranch: string | null },
    ): Promise<void> {
      const marketplaces = await store.privateSourcesOf(workspaceId, push.repositoryId);
      await Promise.all(
        marketplaces
          .filter((each) => pushedTo(each.ref, push))
          .map(({ sourceId }) => {
            const key = { workspaceId, sourceId };
            const asked = { person: null, notWithin: PUSH_SPACING_SECONDS, wanted: true };
            return once('push', key, () => syncListing(key, asked));
          }),
      );
    },

    /**
     * GitHub says an installation of the workspace's changed: each of its private marketplaces
     * syncs, at most once a minute, so what can no longer be read is known at once, and what can
     * be again.
     */
    async accessChanged(workspaceId: string): Promise<void> {
      const marketplaces = await store.privateSourcesOf(workspaceId);
      await Promise.all(
        marketplaces.map(({ sourceId }) => {
          const key = { workspaceId, sourceId };
          const asked = { person: null, notWithin: PUSH_SPACING_SECONDS, wanted: true };
          return once('push', key, () => syncListing(key, asked));
        }),
      );
    },

    /**
     * Drops every workspace's private files that nothing uses, and the public sources looked up a
     * while ago that nothing is installed from. It waits for no sync.
     */
    async cleanUp(): Promise<number> {
      const before = isoOf(clock.nowSeconds() - UNUSED_GRACE_SECONDS);
      return (await store.dropUnused(before)) + (await store.dropUnusedSources(before));
    },
  };
}

export type PluginSyncs = ReturnType<typeof createPluginSyncs>;
