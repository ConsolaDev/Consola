/*
 * How a plugin marketplace syncs (CON-268), for the two parts that keep one: the public plugin
 * catalog (`catalog`, every workspace's public ones) and `company` (a workspace's private ones).
 * When a sync is due, what it may read, and the reading itself, over the ports each part hands in.
 * Plain TypeScript, no I/O.
 */

/**
 * `ok`: the last sync finished. `syncing`: one runs. `waiting`: a limit stopped the last one, and
 * nothing else did, so it goes on by itself (`SyncStop`). `failed`: something went wrong.
 */
export const SYNC_STATES = ['ok', 'syncing', 'waiting', 'failed'] as const;
export type SyncState = (typeof SYNC_STATES)[number];

/** How a marketplace's syncs stand. Times are ISO; a sync under way has no next one yet. */
export type SyncFacts = {
  state: SyncState;
  problem: string | null;
  syncedAt: string | null;
  syncedCommit: string | null;
  nextSyncAt: string | null;
  startedAt: string | null;
};

/** Before any sync: one is on its way. */
export const NEVER_SYNCED: SyncFacts = {
  state: 'syncing',
  problem: null,
  syncedAt: null,
  syncedCommit: null,
  nextSyncAt: null,
  startedAt: null,
};

/** A marketplace is synced at most this often for a person's add or Refresh. */
export const SYNC_THROTTLE_SECONDS = 10 * 60;
/** A marketplace synced this recently is not synced again by the daily round. */
export const DAILY_SYNC_SECONDS = 23 * 60 * 60;
/** Daily syncs are spread over this much more, by marketplace, so they do not all come at once. */
export const DAILY_SPREAD_SECONDS = 2 * 60 * 60;
/** A sync that failed for GitHub's not answering is tried again after this. */
export const FAILED_SYNC_RETRY_SECONDS = 60 * 60;
/**
 * Plugins GitHub does not answer for are asked of again that often for this long, so three times. Then
 * they wait for the daily sync, which asks as often again: no plugin has its list synced every hour
 * for good.
 */
export const SILENCE_RETRY_SECONDS = 3 * FAILED_SYNC_RETRY_SECONDS;
/**
 * A sync started this long ago that never finished was cut off (the process stopped). Well over
 * what one may take (`SYNC_LIMITS.seconds`), so it is never one that still runs.
 */
export const SYNC_CUT_OFF_SECONDS = 30 * 60;
/**
 * What nothing uses is dropped once nothing has for this long: well over a sync's longest, so
 * what a sync stored, and has not saved its entries of yet, is never dropped under it.
 */
export const UNUSED_GRACE_SECONDS = 2 * 60 * 60;

/** A spread of whole seconds below `DAILY_SPREAD_SECONDS`, the same for the same key. */
function spreadOf(key: string): number {
  // FNV-1a, 32 bits: no cryptography is asked of it, only an even spread.
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash % DAILY_SPREAD_SECONDS;
}

/** When a marketplace synced at `now` (in seconds) syncs next on its own, by its key. */
export const nextDailySync = (key: string, now: number): number =>
  now + DAILY_SYNC_SECONDS + spreadOf(key);

export const isoOf = (seconds: number): string => new Date(seconds * 1000).toISOString();

/** What stops a sync's reads with one credential, for now. */
export type ReadStop =
  /** GitHub's rate limit for that credential: when it resets, or null when GitHub did not say. */
  | { kind: 'rate-limited'; resetsAt: string | null }
  /** The share of reads with no credential that this sync may use, until then (in seconds). */
  | { kind: 'spent'; until: number }
  | { kind: 'unavailable' };

/** When GitHub's rate limit resets, in seconds: in an hour when it did not say, a day at most. */
export function resetOf(resetsAt: string | null, now: number): number {
  const resets = resetsAt === null ? Number.NaN : Math.ceil(Date.parse(resetsAt) / 1000);
  if (!Number.isFinite(resets)) return now + FAILED_SYNC_RETRY_SECONDS;
  return Math.min(Math.max(resets, now + 1), now + 24 * 60 * 60);
}

/**
 * How a sync that did not finish stands: `waiting` when only a limit stopped it (GitHub's, its share
 * of reads, or what one sync reads), `failed` when something went wrong. Either way it says why, and
 * when it goes on (in seconds).
 */
export type SyncStop = { state: 'waiting' | 'failed'; problem: string; nextAt: number };

/**
 * What a sync that read nothing of its list says, and when it tries again. The words name no time: a
 * page says it, in its reader's own zone.
 */
export function stopWords(stop: ReadStop, now: number): SyncStop {
  switch (stop.kind) {
    case 'rate-limited': {
      const problem = 'GitHub’s limit for reading repositories was reached.';
      return { state: 'waiting', problem, nextAt: resetOf(stop.resetsAt, now) };
    }
    case 'spent': {
      const problem = 'It waits its turn to read GitHub.';
      return { state: 'waiting', problem, nextAt: stop.until };
    }
    case 'unavailable': {
      const nextAt = now + FAILED_SYNC_RETRY_SECONDS;
      return { state: 'failed', problem: 'GitHub did not answer.', nextAt };
    }
  }
}

/** The most names a sync's words give of the plugins it left. */
const NAMED_MAX = 5;

function leftWords(left: readonly string[], isShared: boolean): string {
  const named = left.slice(0, NAMED_MAX).join(', ');
  const more = left.length - NAMED_MAX;
  const which = isShared ? '' : `: ${more > 0 ? `${named} and ${more} more` : named}`;
  return left.length === 1
    ? `One plugin is still to read${which}.`
    : `${left.length} plugins are still to read${which}.`;
}

/**
 * What a sync that left some plugins unread says, and when it goes on. It names a few of them (their
 * names are letters, digits, `.`, `_` and `-`, as factory-spec reads them), but for a list workspaces
 * share (`isShared`): its syncs read what some workspace installed, which is nobody else's business.
 */
export function cutWords(
  cut: { stop: ReadStop | null; left: readonly string[] },
  now: number,
  isShared = false,
): SyncStop {
  const left = leftWords(cut.left, isShared);
  if (cut.stop === null) {
    const problem = `It holds more than one sync reads, so it goes on in a few minutes. ${left}`;
    return { state: 'waiting', problem, nextAt: now };
  }
  const stopped = stopWords(cut.stop, now);
  return { ...stopped, problem: `${stopped.problem} ${left}` };
}

/**
 * Whether all a sync left is what GitHub did not answer for, and its round of syncs asked often enough
 * (`SILENCE_RETRY_SECONDS`): then the round is over, and the next one is the daily sync's.
 */
export function isSilenceOver(
  { left, silent }: { left: readonly string[]; silent: readonly string[] },
  roundAt: string | null,
  now: number,
): boolean {
  const isAllSilent = left.length > 0 && silent.length === left.length;
  return (
    isAllSilent && roundAt !== null && now - Date.parse(roundAt) / 1000 >= SILENCE_RETRY_SECONDS
  );
}

/**
 * The most one sync reads and holds, so no marketplace, however large, takes the process's memory,
 * GitHub's limit or the queue for good: what is past any of them is left for the next sync.
 */
export type SyncLimits = {
  /** Plugins' folders downloaded. */
  plugins: number;
  /** Bytes of their texts. */
  bytes: number;
  /** Characters of what was read of them, held until the sync is saved. */
  summaries: number;
  seconds: number;
  /** How many folders one download reads, so few texts are held at once. */
  foldersPerDownload: number;
  /** How many times GitHub may not answer a home's reads before the sync stops asking there. */
  unanswered: number;
  /** Bytes of texts one marketplace may hold, whatever any one sync reads of it. */
  stored: number;
  /** Bytes of texts one workspace's private marketplaces and their installs may hold together. */
  workspaceStored: number;
  /**
   * Bytes of texts kept of the plugins opened from one link that nobody installed: as another is
   * opened, those opened longest ago make room. More than one install can bring at most (21 plugins
   * of 4 MiB), so what a plugin needs never pushes the plugin out.
   */
  opened: number;
};

/** How much of a sync's time asking where entries lead may take, and then asking what is public. */
const ASKS_PART = 0.4;
const CHECKS_PART = 0.6;

export const SYNC_LIMITS: SyncLimits = {
  plugins: 300,
  bytes: 64 * 1024 * 1024,
  summaries: 16 * 1024 * 1024,
  seconds: 5 * 60,
  foldersPerDownload: 10,
  unanswered: 3,
  stored: 512 * 1024 * 1024,
  workspaceStored: 2 * 1024 * 1024 * 1024,
  opened: 96 * 1024 * 1024,
};

/** Where a plugin's files are kept: the catalog every workspace shares, or a workspace's own. */
export type FolderHome = 'public' | 'private';

/** A plugin's folder: of a repository, at a commit (`path` is `` for the root). */
export type SyncFolder = { home: FolderHome; repository: string; commit: string; path: string };

/** A folder as one text: the same folder of a repository, whatever its name's case. */
export const folderKey = (folder: Omit<SyncFolder, 'home'>): string =>
  `${folder.repository.toLowerCase()} ${folder.commit} ${folder.path}`;

const homeKey = (folder: SyncFolder) => `${folder.home} ${folderKey(folder)}`;

/** What a stored folder is: files, with their digest, or why they were not kept. */
export type FolderState =
  /** `bytes`: of its texts. */
  | { state: 'read'; digest: string; bytes: number }
  /** `isUnread`: it is refused for its repository, not for its files, which nobody read. */
  | { state: 'refused'; problem: string; isUnread?: true }
  /**
   * Read before, and its files dropped since: no plugin could be made of them with the entry that
   * led to it, whose row says why. Only another entry has it downloaded again.
   */
  | { state: 'dropped'; digest: string };

/** An entry's stored row, as the last sync that reached it left it. */
export type RowFacts = {
  /** `unread`: GitHub did not answer for it, which is kept only for when that was. */
  state: 'ready' | 'refused' | 'unread';
  /** Where it led, by `folderKey`, and which home; null when it led nowhere. */
  folder: { home: FolderHome; key: string } | null;
  digest: string | null;
  /** When a sync last reached it, ISO. */
  checkedAt: string;
};

/** An entry of a list, and where it leads. */
export type EntryToSync = {
  name: string;
  /** Its stored row, only when the entry is word for word what that row was read with. */
  row: RowFacts | null;
  place:
    | { kind: 'refused'; problem: string }
    | { kind: 'folder'; folder: SyncFolder }
    /** Its ref has to be asked of GitHub, with the credential of `home`'s repository. */
    | { kind: 'ask'; home: FolderHome; ask: () => Promise<AskedPlace> };
};

export type AskedPlace =
  | { kind: 'folder'; folder: SyncFolder }
  | { kind: 'refused'; problem: string }
  | ReadStop;

/** Budget passed to a single-pass repository download so large archives flush in bounded batches. */
export type ReadBudget = {
  maxBytes: number;
  maxStored: number;
  batchSize: number;
  deadline: number;
};

/** The folders of one home: what is stored of them, and reading and storing what is not. */
export type FolderSource<Files> = {
  /**
   * Which are stored already, by `folderKey`. They stay stored while the sync runs. A public one's
   * repository is asked for again first, until `until`: those there was no asking of (`unasked`) are
   * left for the next sync, with what stopped it.
   */
  known(folders: readonly SyncFolder[], until: number): Promise<KnownFolders>;
  /**
   * Reads folders of one repository and commit in a single download, flushing them to storage in
   * batches. May return newly downloaded files in `files` so they can be parsed directly without a
   * database round-trip.
   */
  read(
    folders: readonly SyncFolder[],
    budget?: ReadBudget,
  ): Promise<
    | {
        kind: 'stored';
        states: Map<string, FolderState>;
        files?: ReadonlyMap<string, { digest: string; files: Files }>;
        noRoom?: ReadonlySet<string>;
      }
    /** None of them can be read, in words; nothing was stored. */
    | { kind: 'refused'; problem: string }
    | ReadStop
  >;
  /** A stored folder's files, only of that digest. */
  files(folder: SyncFolder, digest: string): Promise<Files | null>;
};

export type KnownFolders = {
  states: Map<string, FolderState>;
  unasked: ReadonlySet<string>;
  stop: ReadStop | null;
};

/** An entry's row as a sync writes it. */
export type WrittenRow<Summary> =
  | { state: 'ready'; folder: SyncFolder; digest: string; bytes: number; summary: Summary }
  /**
   * `folder`: the files that were read and cannot be installed, and `bytes` what they hold until they
   * are dropped. Null when none were: its repository cannot be read, say, which may change though its
   * entry does not, so it is asked again.
   */
  | { state: 'refused'; problem: string; folder: SyncFolder | null; bytes?: number }
  /** GitHub did not answer for it: it is not read, and is asked of behind the others next time. */
  | { state: 'unread'; folder: null; bytes?: undefined };

/** What one sync made of a list's entries. */
export type EntriesRead<Summary> = {
  /** The rows this sync read, by name. */
  written: Map<string, WrittenRow<Summary>>;
  /** Entries this sync reached, whose rows are right as they are. */
  unchanged: string[];
  /** Entries an earlier part of the same round of syncs reached, whose rows stay. */
  reachedBefore: string[];
  /**
   * Entries left for the next sync. Their rows stay when the entry is still what they hold, but for
   * one GitHub did not answer for that was not ready: that one is not read (`written`).
   */
  left: string[];
  /** Of `left`, those GitHub did not answer for, or was not asked of once it did not answer. */
  silent: string[];
  /** The rows of `left` that stay. */
  leftStay: string[];
  /** Of `written`, those whose own row may stay in their place: it is of the very same entry. */
  mayStay: string[];
  /** Entries refused as before, whose folder's files are dropped already. */
  dropped: string[];
  /** Entries there was no room to download, in the list's whole: `full` says so of each. */
  noRoom: string[];
  /** What stopped it, when GitHub or a share of it did. */
  stop: ReadStop | null;
  /** The limit, GitHub's or a share, that did: null when none did. */
  limit: ReadStop | null;
};

export type EntriesSync<Files, Summary> = {
  entries: readonly EntryToSync[];
  /**
   * When the round of syncs this one goes on with began (ISO), or null when it begins one: a ref
   * asked since then is not asked again, so a list of many refs is got through a part at a time.
   */
  roundAt: string | null;
  sources: Record<FolderHome, FolderSource<Files>>;
  /** What a folder's files are, read with the entry: its summary, or why it cannot be installed. */
  read(
    name: string,
    files: Files | null,
    folder: SyncFolder,
  ): { ok: true; summary: Summary } | { ok: false; problem: string };
  nowSeconds(): number;
  limits?: Partial<SyncLimits>;
  /** What an entry there is no room for says. */
  full: string;
};

type Folded = { entry: EntryToSync; folder: SyncFolder };

/** The stop to say, of those that came up: what GitHub said first, then what it did not. */
function worstStop(stops: readonly ReadStop[]): ReadStop | null {
  for (const kind of ['rate-limited', 'unavailable', 'spent'] as const) {
    const found = stops.find((each) => each.kind === kind);
    if (found) return found;
  }
  return null;
}

/**
 * Reads a list's entries, as far as one sync may: where each leads, the folders not stored yet, a
 * few a download, stored as they come, and each plugin's files read back one at a time, just long
 * enough to be parsed. The entries no sync has reached for longest come first, so a list one sync
 * cannot read whole is got through by the next ones; an entry is read whole or left as it was.
 * One credential's limit stops what is read with it alone. A source that throws stops it all.
 */
export async function syncEntries<Files, Summary>(
  sync: EntriesSync<Files, Summary>,
): Promise<EntriesRead<Summary>> {
  const { sources, nowSeconds } = sync;
  const limits = { ...SYNC_LIMITS, ...sync.limits };
  const begun = nowSeconds();
  const deadline = begun + limits.seconds;
  // Asking where entries lead, then whether stored folders are still public, each ends while there
  // is time left to download.
  const asksEnd = begun + limits.seconds * ASKS_PART;
  const checksEnd = begun + limits.seconds * CHECKS_PART;
  const result: EntriesRead<Summary> = {
    written: new Map(),
    unchanged: [],
    reachedBefore: [],
    left: [],
    silent: [],
    leftStay: [],
    mayStay: [],
    dropped: [],
    noRoom: [],
    stop: null,
    limit: null,
  };
  /** There is no room for it: its row stays, or one says so. */
  const passOver = ({ name, row }: EntryToSync) => {
    if (row && row.state !== 'unread') result.unchanged.push(name);
    else result.written.set(name, { state: 'refused', problem: sync.full, folder: null });
  };
  let silence: ReadStop | null = null;
  /**
   * GitHub did not answer for it, which says nothing of it: the version it has stays, and one that
   * has none is not read. It goes behind the others next time, so a few that GitHub never answers for
   * keep no other from being read.
   */
  const unanswered = ({ name, row }: EntryToSync, stop: ReadStop) => {
    if (row?.state === 'ready') result.unchanged.push(name);
    else {
      silence = stop;
      result.written.set(name, { state: 'unread', folder: null });
      result.left.push(name);
      result.silent.push(name);
    }
  };
  const isOut = (tally: Map<FolderHome, number>, home: FolderHome) => {
    const times = (tally.get(home) ?? 0) + 1;
    tally.set(home, times);
    return times >= limits.unanswered;
  };
  const askTally = new Map<FolderHome, number>();
  const readTally = new Map<FolderHome, number>();

  // Asking which commit a ref names and downloading are limited apart, and each home's apart.
  const askStopped = new Map<FolderHome, ReadStop>();
  const readStopped = new Map<FolderHome, ReadStop>();
  /** It is left for the next sync: for `stop`, when one kept it from being asked of or downloaded. */
  const leave = ({ name, row }: EntryToSync, stop?: ReadStop | null) => {
    result.left.push(name);
    if (stop?.kind === 'unavailable') result.silent.push(name);
    if (row) result.leftStay.push(name);
  };

  // Where each entry leads, the longest unreached first.
  const reached = ({ row }: EntryToSync) => row?.checkedAt ?? '';
  const inOrder = [...sync.entries].sort((a, b) => {
    const [x, y] = [reached(a), reached(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const folded: Folded[] = [];
  for (const entry of inOrder) {
    const { name, row, place } = entry;
    if (place.kind === 'refused') {
      result.written.set(name, { state: 'refused', problem: place.problem, folder: null });
      continue;
    }
    if (place.kind === 'folder') {
      folded.push({ entry, folder: place.folder });
      continue;
    }
    const isReached = row !== null && row.state !== 'unread';
    if (isReached && sync.roundAt !== null && row.checkedAt >= sync.roundAt) {
      result.reachedBefore.push(name);
      continue;
    }
    const askStop = askStopped.get(place.home);
    if (askStop || nowSeconds() >= asksEnd) {
      leave(entry, askStop);
      continue;
    }
    const asked = await place.ask();
    if (asked.kind === 'folder') folded.push({ entry, folder: asked.folder });
    else if (asked.kind === 'refused') {
      result.written.set(name, { state: 'refused', problem: asked.problem, folder: null });
    } else if (asked.kind === 'unavailable') {
      if (isOut(askTally, place.home)) askStopped.set(place.home, asked);
      unanswered(entry, asked);
    } else {
      askStopped.set(place.home, asked);
      leave(entry);
    }
  }

  // The folders, from what is stored and what is read now.
  const states = new Map<string, FolderState>();
  /** Stored folders there was no asking of whether they are still public. */
  const unasked = new Set<string>();
  const knownStop = new Map<FolderHome, ReadStop | null>();
  for (const home of ['private', 'public'] as const) {
    const folders = folded.map(({ folder }) => folder).filter((folder) => folder.home === home);
    if (folders.length === 0) continue;
    const known = await sources[home].known(folders, checksEnd);
    for (const [key, state] of known.states) states.set(`${home} ${key}`, state);
    for (const key of known.unasked) unasked.add(`${home} ${key}`);
    knownStop.set(home, known.stop);
    if (known.stop && !askStopped.has(home)) askStopped.set(home, known.stop);
  }
  const groups = new Map<string, SyncFolder[]>();
  const wanted = new Set<string>();
  /** Its files were dropped, and the row of the very same entry says why it is refused. */
  const isRefusedAsBefore = ({ entry: { row }, folder }: Folded) =>
    states.get(homeKey(folder))?.state === 'dropped' &&
    row?.state === 'refused' &&
    row.folder?.home === folder.home &&
    row.folder.key === folderKey(folder);
  for (const each of folded) {
    const { folder } = each;
    const key = homeKey(folder);
    const state = states.get(key);
    if (wanted.has(key) || (state && state.state !== 'dropped') || isRefusedAsBefore(each)) {
      continue;
    }
    wanted.add(key);
    const group = `${folder.home} ${folder.repository.toLowerCase()} ${folder.commit}`;
    const same = groups.get(group);
    if (same) same.push(folder);
    else groups.set(group, [folder]);
  }
  const spent = { plugins: 0, bytes: 0 };
  // What the list's folders hold together: none is downloaded past what one list may.
  const bytesOf = (state: FolderState) => (state.state === 'read' ? state.bytes : 0);
  let stored = 0;
  for (const state of states.values()) stored += bytesOf(state);
  const unread = new Map<string, ReadStop>();
  const noRoom = new Set<string>();
  const downloadedFiles = new Map<string, { digest: string; files: Files }>();
  for (const group of groups.values()) {
    const [first] = group;
    const room = limits.plugins - spent.plugins;
    if (!first || readStopped.has(first.home)) continue;
    if (room <= 0 || spent.bytes >= limits.bytes || nowSeconds() >= deadline) break;
    if (stored >= limits.stored) {
      for (const folder of group) noRoom.add(homeKey(folder));
      continue;
    }
    const batch = group.slice(0, room);
    const read = await sources[first.home].read(batch, {
      maxBytes: limits.bytes - spent.bytes,
      maxStored: limits.stored - stored,
      batchSize: limits.foldersPerDownload,
      deadline,
    });
    if (read.kind === 'stored') {
      const batchSize = Math.max(1, limits.foldersPerDownload);
      for (let at = 0; at < batch.length; at += batchSize) {
        if (stored >= limits.stored) {
          for (const folder of batch.slice(at)) noRoom.add(homeKey(folder));
          break;
        }
        if (spent.bytes >= limits.bytes) break;
        for (const folder of batch.slice(at, at + batchSize)) {
          const key = folderKey(folder);
          const fullKey = homeKey(folder);
          if (read.noRoom?.has(key)) {
            noRoom.add(fullKey);
            continue;
          }
          const state = read.states.get(key);
          if (!state) continue;
          const bytes = bytesOf(state);
          spent.plugins += 1;
          spent.bytes += bytes;
          stored += bytes;
          states.set(fullKey, state);
          const inMemory = read.files?.get(key);
          if (inMemory) downloadedFiles.set(fullKey, inMemory);
        }
      }
    } else if (read.kind === 'refused') {
      spent.plugins += batch.length;
      for (const folder of batch) {
        const { problem } = read;
        states.set(homeKey(folder), { state: 'refused', problem, isUnread: true });
      }
    } else if (read.kind === 'unavailable') {
      spent.plugins += batch.length;
      for (const folder of batch) unread.set(homeKey(folder), read);
      if (isOut(readTally, first.home)) readStopped.set(first.home, read);
    } else readStopped.set(first.home, read);
  }

  // Each plugin, parsing newly downloaded folders from memory and reading cached ones from storage.
  let summaries = 0;
  for (const { entry, folder } of folded) {
    const { name, row } = entry;
    const state = states.get(homeKey(folder));
    if (unasked.has(homeKey(folder))) {
      leave(entry, knownStop.get(folder.home));
      continue;
    }
    if (isRefusedAsBefore({ entry, folder })) {
      result.unchanged.push(name);
      result.dropped.push(name);
      continue;
    }
    if (!state || state.state === 'dropped') {
      const stop = unread.get(homeKey(folder));
      if (noRoom.has(homeKey(folder))) {
        result.noRoom.push(name);
        passOver(entry);
      } else if (stop) unanswered(entry, stop);
      else leave(entry, readStopped.get(folder.home));
      continue;
    }
    if (state.state === 'refused') {
      const { problem, isUnread } = state;
      result.written.set(name, { state: 'refused', problem, folder: isUnread ? null : folder });
      continue;
    }
    if (
      row?.state === 'ready' &&
      row.folder?.home === folder.home &&
      row.folder.key === folderKey(folder) &&
      row.digest === state.digest
    ) {
      result.unchanged.push(name);
      continue;
    }
    if (summaries >= limits.summaries || nowSeconds() >= deadline) {
      leave(entry);
      continue;
    }
    const cached = downloadedFiles.get(homeKey(folder));
    const files =
      cached && cached.digest === state.digest
        ? cached.files
        : await sources[folder.home].files(folder, state.digest);
    const read = sync.read(name, files, folder);
    if (read.ok) {
      summaries += JSON.stringify(read.summary).length;
      const { summary } = read;
      const { digest, bytes } = state;
      result.written.set(name, { state: 'ready', folder, digest, bytes, summary });
      if (row?.state === 'ready') result.mayStay.push(name);
    } else {
      const { bytes } = state;
      result.written.set(name, { state: 'refused', problem: read.problem, folder, bytes });
    }
  }
  const stops = [...askStopped.values(), ...readStopped.values()];
  result.stop = worstStop(silence === null ? stops : [...stops, silence]);
  result.limit = worstStop(stops.filter(({ kind }) => kind !== 'unavailable'));
  return result;
}
