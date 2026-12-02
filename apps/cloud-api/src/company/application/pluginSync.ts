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
  nextDailySync,
  placeOf,
  PRIVATE_ELSEWHERE,
  SYNC_CUT_OFF_SECONDS,
  syncProblemOf,
} from '../domain/plugins.js';
import type { ContentHome, ContentKey, Listing } from '../domain/plugins.js';
import { contentKeyOf } from './pluginPorts.js';
import type {
  FolderRead,
  PluginStore,
  PrivateKey,
  PublicPluginCatalog,
  StoredContent,
  SyncedEntry,
  Unreadable,
} from './pluginPorts.js';
import { openPrivateRepository } from './pluginRepositories.js';
import type { OwnRepository, RepositoryAccessPorts, Resolved } from './pluginRepositories.js';

/*
 * A private marketplace's sync (CON-268), the one thing that reads GitHub for it, with the
 * workspace's token for its own repository alone. It reads the list at the ref's commit now and,
 * for every entry, where it leads; downloads only the folders it has not stored yet; reads each
 * entry's plugin from its stored files; and saves the entries, so preview, install and update read
 * nothing but what was stored. An entry in another repository is read as anyone could, by the
 * public plugin catalog, which keeps it for every workspace. A sync that does not finish keeps what
 * the last one stored and says why and when it tries again: at GitHub's reset for its rate limit,
 * never in a loop. A public marketplace's syncs are the catalog's.
 */

/** The folder of a repository that holds its marketplace's file, or a plugin's manifest. */
export const MANIFESTS = '.claude-plugin';

/** How many plugins' folders one download reads, so no sync holds every plugin's texts at once. */
const FOLDERS_PER_DOWNLOAD = 20;

export const NO_SUCH_REF =
  'Its repository has no branch, tag or commit of the name its entry gives.';

/** Runs work after any other the process runs through it: one sync at a time. */
export type Serial = <T>(work: () => Promise<T>) => Promise<T>;

/** What a private sync needs. */
export type SyncPorts = RepositoryAccessPorts & {
  store: PluginStore;
  catalog: Pick<PublicPluginCatalog, 'resolvePublic' | 'publicFolders' | 'files'>;
  serial: Serial;
  /** Logs a line: ids and codes only, never a repository's text. */
  report?: (line: string) => void;
};

/** A marketplace's list from its repository's `.claude-plugin` folder. */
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

/** A list as one read found it. */
export type ListRead = {
  repository: string;
  repositoryId: number;
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  problems: PluginProblem[];
};

export type ListAnswer =
  | { kind: 'read'; list: ListRead }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | Unreadable;

/** A repository's list through its owner's opening of it, at the commit `ref` names now. */
export async function readOwnList(
  own: OwnRepository,
  ref: string | null,
  readAt: string,
): Promise<ListAnswer> {
  const found = await own.resolve(ref);
  if (found.kind === 'no-such-ref') {
    const message =
      ref === null
        ? 'The repository is empty.'
        : 'The repository has no branch, tag or commit of that name.';
    return { kind: 'invalid', problems: [{ path: '', message }] };
  }
  if (found.kind !== 'resolved') return found;
  const read = await own.readFolders(found.resolved.sha, [{ path: MANIFESTS, keep: 'files' }]);
  switch (read.kind) {
    case 'not-found':
    case 'unavailable':
      return { kind: read.kind };
    case 'rate-limited':
      return read;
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
      repository: found.resolved.repository,
      repositoryId: found.resolved.id,
      commit: found.resolved.sha,
      readAt,
      marketplace: parsed.marketplace,
      problems: parsed.problems,
    },
  };
}

/** What one sync did. */
export type SyncAnswer =
  | { kind: 'synced' }
  | { kind: 'busy' }
  | { kind: 'missing' }
  | { kind: 'invalid'; problems: PluginProblem[] }
  | { kind: 'failed'; failure: Unreadable; problem: string };

/** A sync stopped by what GitHub answered: nothing of it is saved. */
class SyncStopped extends Error {
  constructor(readonly failure: Unreadable) {
    super('A sync stopped on what GitHub answered.');
  }
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const keyText = (key: PrivateKey) => `${key.workspaceId} ${key.marketplaceId}`;

/** What an entry leads to, before any folder is read. */
type Placed =
  | { name: string; entry: MarketplaceEntry; kind: 'refused'; problem: string }
  | { name: string; entry: MarketplaceEntry; kind: 'folder'; home: ContentHome; key: ContentKey };

/** Where each entry of a private list leads: its own folders with its token, others' as anyone. */
async function placeEntries(
  ports: SyncPorts,
  own: OwnRepository,
  list: ListRead,
  ref: string | null,
): Promise<Placed[]> {
  const asked = new Map<string, ReturnType<SyncPorts['catalog']['resolvePublic']>>();
  const resolvePublic = (repository: string, at: string | null) => {
    const key = `${repository.toLowerCase()} ${at ?? ''}`;
    const known = asked.get(key);
    if (known) return known;
    const asking = ports.catalog.resolvePublic(repository, at);
    asked.set(key, asking);
    return asking;
  };
  const placed: Placed[] = [];
  for (const entry of list.marketplace.plugins) {
    const { name } = entry;
    const place = placeOf({ repository: list.repository, commit: list.commit, ref }, entry);
    if (place.kind === 'unsupported') {
      placed.push({ name, entry, kind: 'refused', problem: place.message });
      continue;
    }
    if (place.kind === 'own') {
      let commit = place.sha;
      if (commit === null) {
        const found: Resolved = await own.resolve(place.ref);
        if (found.kind === 'no-such-ref') {
          placed.push({ name, entry, kind: 'refused', problem: NO_SUCH_REF });
          continue;
        }
        if (found.kind === 'not-found') throw new SyncStopped({ kind: 'not-found' });
        if (found.kind !== 'resolved') throw new SyncStopped(found);
        commit = found.resolved.sha;
      }
      const key = { repository: own.repository, commit, path: place.path };
      placed.push({ name, entry, kind: 'folder', home: 'private', key });
      continue;
    }
    let found: { repository: string; commit: string };
    if (place.sha !== null) {
      found = { repository: place.repository, commit: place.sha };
    } else {
      const resolved = await resolvePublic(place.repository, place.ref);
      if (resolved.kind === 'refused') {
        placed.push({ name, entry, kind: 'refused', problem: resolved.problem });
        continue;
      }
      if (resolved.kind !== 'resolved') throw new SyncStopped(resolved);
      found = resolved;
    }
    const key = { repository: found.repository, commit: found.commit, path: place.path };
    placed.push({ name, entry, kind: 'folder', home: 'public', key });
  }
  return placed;
}

type Folder = { content: StoredContent; files: PluginFiles | null };

/** The workspace's own folders, the new ones downloaded with its token and kept. */
async function ownFolders(
  ports: SyncPorts,
  key: PrivateKey,
  own: OwnRepository,
  keys: readonly ContentKey[],
): Promise<Map<string, Folder>> {
  const found = new Map<string, Folder>();
  const known = await ports.store.contentsKnown(key.workspaceId, keys);
  const byCommit = new Map<string, ContentKey[]>();
  for (const each of keys) {
    const text = contentKeyOf(each);
    const content = known.get(text);
    if (content) found.set(text, { content, files: null });
    else if (!byCommit.get(each.commit)?.some((other) => other.path === each.path)) {
      byCommit.set(each.commit, [...(byCommit.get(each.commit) ?? []), each]);
    }
  }
  for (const [commit, group] of byCommit) {
    for (let at = 0; at < group.length; at += FOLDERS_PER_DOWNLOAD) {
      const batch = group.slice(at, at + FOLDERS_PER_DOWNLOAD);
      const paths = batch.map((each) => each.path);
      const read = await own.readFolders(
        commit,
        paths.map((path) => ({ path, keep: 'files' as const })),
      );
      if (read.kind === 'not-found') throw new SyncStopped({ kind: 'not-found' });
      if (read.kind === 'unavailable' || read.kind === 'rate-limited') {
        throw new SyncStopped(read.kind === 'unavailable' ? { kind: 'unavailable' } : read);
      }
      await ports.store.keepContent(key.workspaceId, {
        repository: own.repository,
        commit,
        paths,
        read,
        readAt: iso(ports.clock.nowSeconds()),
      });
      for (const [index, each] of batch.entries()) {
        const folder = read.kind === 'read' ? read.folders[index] : undefined;
        const content: StoredContent =
          read.kind === 'too-large'
            ? { state: 'refused', problem: read.message }
            : folder?.ok === true
              ? { state: 'read', digest: folder.digest }
              : { state: 'refused', problem: folder?.ok === false ? folder.message : 'It was not read.' };
        found.set(contentKeyOf(each), { content, files: folder?.ok === true ? folder.files : null });
      }
    }
  }
  return found;
}

/** Public plugins' folders, by the catalog, which keeps the new ones for every workspace. */
async function publicFolders(
  ports: SyncPorts,
  keys: readonly ContentKey[],
): Promise<Map<string, Folder>> {
  const found = new Map<string, Folder>();
  const groups = new Map<string, ContentKey[]>();
  for (const each of keys) {
    const group = `${each.repository.toLowerCase()} ${each.commit}`;
    groups.set(group, [...(groups.get(group) ?? []), each]);
  }
  for (const group of groups.values()) {
    const [first] = group;
    if (!first) continue;
    const paths = [...new Set(group.map((each) => each.path))];
    const answer = await ports.catalog.publicFolders(first.repository, first.commit, paths);
    if (answer.kind === 'unavailable' || answer.kind === 'rate-limited') {
      throw new SyncStopped(answer.kind === 'unavailable' ? { kind: 'unavailable' } : answer);
    }
    for (const each of group) {
      const folder =
        answer.kind === 'read'
          ? answer.folders.get(each.path)
          : {
              content: {
                state: 'refused' as const,
                problem: answer.kind === 'refused' ? answer.problem : PRIVATE_ELSEWHERE,
              },
              files: null,
            };
      if (folder) found.set(contentKeyOf(each), folder);
    }
  }
  return found;
}

/** Every entry's state, its plugin read from its folder's files unless nothing changed. */
async function entriesOf(
  ports: SyncPorts,
  key: PrivateKey,
  own: OwnRepository,
  before: Listing,
  placed: readonly Placed[],
): Promise<Record<string, SyncedEntry>> {
  const folders = placed.filter((each) => each.kind === 'folder');
  const mine = await ownFolders(
    ports,
    key,
    own,
    folders.filter((each) => each.home === 'private').map((each) => each.key),
  );
  const theirs = await publicFolders(
    ports,
    folders.filter((each) => each.home === 'public').map((each) => each.key),
  );
  const unchanged = (each: Extract<Placed, { kind: 'folder' }>) => {
    if (!Object.hasOwn(before.entries, each.name)) return false;
    const was = before.entries[each.name];
    const wasEntry = before.marketplace.plugins.find((entry) => entry.name === each.name);
    return (
      was?.state === 'ready' &&
      was.home === each.home &&
      contentKeyOf(was) === contentKeyOf(each.key) &&
      JSON.stringify(wasEntry) === JSON.stringify(each.entry)
    );
  };
  const kept = await ports.store.privateSummaries(
    key,
    folders.filter(unchanged).map((each) => each.name),
  );
  const entries: Record<string, SyncedEntry> = {};
  for (const each of placed) {
    if (each.kind === 'refused') {
      entries[each.name] = { state: 'refused', problem: each.problem, commit: null };
      continue;
    }
    const folder = (each.home === 'private' ? mine : theirs).get(contentKeyOf(each.key));
    const refused = (problem: string): SyncedEntry => ({
      state: 'refused',
      problem,
      commit: each.key.commit,
      folder: { repository: each.key.repository, path: each.key.path },
    });
    if (!folder || folder.content.state === 'refused') {
      const problem =
        folder?.content.state === 'refused' ? folder.content.problem : 'It was not read.';
      entries[each.name] = refused(problem);
      continue;
    }
    const summary = kept.get(each.name);
    const files =
      summary !== undefined || folder.files !== null
        ? folder.files
        : each.home === 'private'
          ? await ports.store.privateFiles(key.workspaceId, each.key)
          : await ports.catalog.files(each.key);
    const read = summary ? { ok: true as const, plugin: summary } : pluginOf(files, each.entry, each.key.path);
    entries[each.name] = read.ok
      ? {
          state: 'ready',
          home: each.home,
          ...each.key,
          digest: folder.content.digest,
          summary: read.plugin,
        }
      : refused(read.problem);
  }
  return entries;
}

/** A list a person's add just read with the token, so the sync it starts does not read it again. */
export type GivenList = ListRead;

/** Syncs one private listing. It never throws: what goes wrong is kept on it, and answered. */
export async function syncPrivate(
  ports: SyncPorts,
  key: PrivateKey,
  given?: GivenList,
): Promise<SyncAnswer> {
  const { store, clock } = ports;
  const now = clock.nowSeconds();
  const started = await store.startSync(key, {
    now: iso(now),
    cutOff: iso(now - SYNC_CUT_OFF_SECONDS),
  });
  if (started !== 'started') return { kind: started };

  const failed = async (failure: Unreadable): Promise<SyncAnswer> => {
    const { problem, nextAt } = syncProblemOf(failure, clock.nowSeconds());
    await store.saveSyncFailed(key, { problem, nextSyncAt: iso(nextAt) });
    return { kind: 'failed', failure, problem };
  };

  try {
    const stored = await store.privateListing(key);
    if (!stored) return { kind: 'missing' };
    const opening = await openPrivateRepository(ports, key.workspaceId, stored.repositoryId);
    if (opening.kind !== 'opened') return await failed(opening);
    let list: ListRead;
    let entries: Record<string, SyncedEntry>;
    try {
      const answer = given
        ? ({ kind: 'read', list: given } as const)
        : await readOwnList(opening.own, stored.ref, iso(clock.nowSeconds()));
      if (answer.kind === 'invalid') {
        const words = answer.problems[0]?.message ?? 'It is no plugin marketplace.';
        await store.saveSyncFailed(key, {
          problem: `Its list could not be read: ${words}`,
          nextSyncAt: iso(nextDailySync(keyText(key), clock.nowSeconds())),
        });
        return { kind: 'invalid', problems: answer.problems };
      }
      if (answer.kind !== 'read') return await failed(answer);
      list = answer.list;
      const placed = await placeEntries(ports, opening.own, list, stored.ref);
      entries = await entriesOf(ports, key, opening.own, stored.listing, placed);
    } finally {
      await opening.close();
    }
    const syncedAt = clock.nowSeconds();
    const saved = await store.saveSync(key, {
      repository: list.repository,
      commit: list.commit,
      readAt: list.readAt,
      marketplace: list.marketplace,
      problems: list.problems,
      entries,
      syncedAt: iso(syncedAt),
      nextSyncAt: iso(nextDailySync(keyText(key), syncedAt)),
    });
    if (saved === 'missing') return { kind: 'missing' };
    await store.dropUnused(key.workspaceId);
    return { kind: 'synced' };
  } catch (error) {
    if (!(error instanceof SyncStopped)) {
      ports.report?.(
        `A plugin sync of workspace ${key.workspaceId}'s marketplace ${key.marketplaceId} stopped on an error (${error instanceof Error ? error.name : 'error'}).`,
      );
    }
    return failed(error instanceof SyncStopped ? error.failure : { kind: 'unavailable' });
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
 * A workspace's private syncs, one at a time with every other sync of the process (`serial`): a
 * person's add or Refresh, the daily round (`syncDue`, which stops at GitHub's rate limit until its
 * reset) and a push to a private marketplace's repository (`pushed`). Each is `syncPrivate`, which
 * never throws.
 */
export function createPluginSyncs(ports: SyncPorts) {
  /** Until when, in seconds, the daily round waits for GitHub's rate limit. */
  let limitedUntil = 0;
  const pending = new Set<string>();
  const sync = (key: PrivateKey, given?: GivenList): Promise<SyncAnswer> =>
    ports.serial(() => syncPrivate(ports, key, given));

  return {
    sync,

    /** Syncs every private listing whose day is up, one at a time, until GitHub's limit. */
    async syncDue(limit = 50): Promise<number> {
      const now = ports.clock.nowSeconds();
      if (now < limitedUntil) return 0;
      const due = await ports.store.due(iso(now), iso(now - SYNC_CUT_OFF_SECONDS), limit);
      let synced = 0;
      for (const key of due) {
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

    /**
     * A signed push to a repository the workspace holds through the app: its private marketplaces
     * of that repository read at the ref pushed sync, once each while one waits.
     */
    async pushed(
      workspaceId: string,
      push: { repositoryId: number; ref: string | null; defaultBranch: string | null },
    ): Promise<void> {
      const marketplaces = await ports.store.privateMarketplacesOf(workspaceId, push.repositoryId);
      await Promise.all(
        marketplaces
          .filter((each) => pushedTo(each.ref, push))
          .map((each) => {
            const key = { workspaceId, marketplaceId: each.marketplaceId };
            const text = keyText(key);
            if (pending.has(text)) return Promise.resolve();
            pending.add(text);
            return sync(key).finally(() => pending.delete(text));
          }),
      );
    },
  };
}

export type PluginSyncs = ReturnType<typeof createPluginSyncs>;
