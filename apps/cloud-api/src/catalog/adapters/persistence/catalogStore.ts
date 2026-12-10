import { createHash } from 'node:crypto';
import type {
  Marketplace,
  MarketplaceEntry,
  Plugin,
  PluginFiles,
  PluginProblem,
} from '@consola/factory-spec';
import {
  and,
  asc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { leftOutWords, noRoomWords, withoutRoom } from '../../../shared/pluginRoom.js';
import type { Naming } from '../../../shared/pluginRoom.js';
import { folderKey } from '../../../shared/pluginSync.js';
import type { FolderState, RowFacts, SyncState, WrittenRow } from '../../../shared/pluginSync.js';
import type {
  CatalogStore,
  CatalogUse,
  EntryRead,
  PublicContent,
  RepositorySeen,
  PublicList,
  SyncedListing,
} from '../../application/ports.js';
import { isReadAsAnyone } from '../../application/publicReads.js';
import { catalogKeyText } from '../../domain/catalog.js';
import type {
  CatalogEntry,
  CatalogKey,
  CatalogListing,
  ContentKey,
  ListingPart,
  ReadyEntry,
} from '../../domain/catalog.js';
import type { Database, Transaction } from './database.js';
import {
  publicPluginEntries,
  publicPluginFilePaths,
  publicPluginFiles,
  publicPluginListed,
  publicPluginListings,
  publicPluginRepositories,
  publicPlugins,
} from './catalogTables.js';

type ListingRow = typeof publicPluginListings.$inferSelect;

/** Postgres takes 65,535 values in a statement: rows go in a few hundred at a time. */
const ROWS_PER_INSERT = 500;
/** How many unused rows one statement drops. */
const DROP_BATCH = 500;
/** How many folders one lookup asks for. */
const KEYS_PER_LOOKUP = 200;

const NOT_READ_AS_ANYONE =
  'Only what a read with no credential found is kept in the public plugin catalog.';

/** JSON this store wrote. Anything else is a row nothing here wrote, and an error, not a guess. */
function parsed<T>(json: string, what: string): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    // The parser's own words quote the text.
    throw new Error(`A stored ${what} does not read.`);
  }
}

/**
 * The failure of a write that carries files or what was read of them, named by its SQLSTATE alone.
 * The database's own error quotes every value of its statement, so none of it is passed on.
 */
function quiet(what: string, error: unknown): Error {
  let code: unknown = null;
  for (let current = error, depth = 0; current instanceof Error && depth < 5; depth++) {
    code = (current as { code?: unknown }).code ?? code;
    current = current.cause;
  }
  return new Error(`${what} failed${typeof code === 'string' ? ` (${code})` : ''}.`);
}

async function quietly<T>(what: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    throw quiet(what, error);
  }
}

/** Whether a list is what one read with no credential found, of that repository at that commit. */
const isPublicList = (list: PublicList): boolean =>
  list.proof.kind === 'read' && isReadAsAnyone(list.proof, list);

const refKeyOf = (ref: string | null) => ref ?? '';

const theListing = (key: CatalogKey) =>
  and(
    eq(publicPluginListings.repositoryId, key.repositoryId),
    eq(publicPluginListings.refKey, refKeyOf(key.ref)),
    eq(publicPluginListings.listPath, key.path),
  );

const itsListed = (key: CatalogKey) =>
  and(
    eq(publicPluginListed.repositoryId, key.repositoryId),
    eq(publicPluginListed.refKey, refKeyOf(key.ref)),
    eq(publicPluginListed.listPath, key.path),
  );

const itsEntries = (key: CatalogKey) =>
  and(
    eq(publicPluginEntries.repositoryId, key.repositoryId),
    eq(publicPluginEntries.refKey, refKeyOf(key.ref)),
    eq(publicPluginEntries.listPath, key.path),
  );

/** The listing, while the sync that started at `startedAt` is the one that runs. */
const itsSync = (key: CatalogKey, startedAt: string) =>
  and(
    theListing(key),
    eq(publicPluginListings.syncState, 'syncing'),
    eq(publicPluginListings.syncStartedAt, new Date(startedAt)),
  );

const theFolder = (key: ContentKey) =>
  and(
    eq(publicPlugins.repositoryKey, key.repository.toLowerCase()),
    eq(publicPlugins.commit, key.commit),
    eq(publicPlugins.path, key.path),
  );

const anyOf = (keys: readonly ContentKey[]): SQL | undefined => or(...keys.map(theFolder));

/** What a listing's page and syncs read of an entry: never the plugin's whole summary. */
const entryColumns = {
  repositoryId: publicPluginEntries.repositoryId,
  refKey: publicPluginEntries.refKey,
  listPath: publicPluginEntries.listPath,
  name: publicPluginEntries.name,
  state: publicPluginEntries.state,
  repository: publicPluginEntries.repository,
  commit: publicPluginEntries.commit,
  path: publicPluginEntries.path,
  digest: publicPluginEntries.digest,
  bytes: publicPluginEntries.bytes,
  problem: publicPluginEntries.problem,
  checkedAt: publicPluginEntries.checkedAt,
};
type EntryRow = Pick<typeof publicPluginEntries.$inferSelect, keyof typeof entryColumns>;

/** What a row says of its entry: nothing, when GitHub did not answer for it. */
function entryOf(row: EntryRow): CatalogEntry | null {
  if (row.state === 'unread') return null;
  if (row.state === 'ready' && row.repository && row.commit && row.path !== null && row.digest) {
    return {
      state: 'ready',
      repository: row.repository,
      commit: row.commit,
      path: row.path,
      digest: row.digest,
    };
  }
  return { state: 'refused', problem: row.problem ?? '', commit: row.commit };
}

/** What an entry names, for the rule (`keptOf`): a ready one keeps its folder, a refused one does not. */
function namingOf(row: EntryRow): Array<Naming & { name: string }> {
  const { name, repository, commit, path } = row;
  if (repository === null || commit === null || path === null) return [];
  const key = folderKey({ repository, commit, path });
  return [{ name, key, bytes: row.bytes ?? 0, keeps: row.state === 'ready' }];
}

/** A listing's key as one text, from a row of it. */
const keyTextOf = ({
  listPath,
  ...row
}: {
  repositoryId: number;
  refKey: string;
  listPath: string;
}) => `${row.repositoryId} ${row.refKey} ${listPath}`;

type ListedRow = Pick<typeof publicPluginListed.$inferSelect, 'entry'>;

function listingOf(
  row: ListingRow,
  listed: readonly ListedRow[],
  entries: readonly EntryRow[],
): CatalogListing {
  return {
    repositoryId: row.repositoryId,
    repository: row.repository,
    ref: row.ref,
    path: row.listPath,
    commit: row.commit,
    readAt: row.readAt.toISOString(),
    marketplace: {
      ...parsed<Omit<Marketplace, 'plugins'>>(row.marketplace, 'marketplace'),
      plugins: listed.map((each) => parsed<MarketplaceEntry>(each.entry, 'entry')),
    },
    pluginCount: row.pluginCount,
    problems: parsed<PluginProblem[]>(row.problems, "marketplace's problems"),
    entries: Object.fromEntries(
      entries.flatMap((row) => {
        const entry = entryOf(row);
        return entry === null ? [] : [[row.name, entry]];
      }),
    ),
    sync: {
      state: row.syncState as SyncState,
      problem: row.syncProblem,
      syncedAt: row.syncedAt?.toISOString() ?? null,
      syncedCommit: row.syncedCommit,
      nextSyncAt: row.nextSyncAt?.toISOString() ?? null,
      startedAt: row.syncStartedAt?.toISOString() ?? null,
    },
  };
}

/** The columns a list is kept in, but its plugins, which are rows of their own (`keepListed`). */
function listColumns(list: PublicList) {
  const { plugins, ...marketplace } = list.marketplace;
  return {
    repository: list.repository,
    commit: list.commit,
    readAt: new Date(list.readAt),
    marketplace: JSON.stringify(marketplace),
    pluginCount: plugins.length,
    problems: JSON.stringify(list.problems),
  };
}

/** Keeps a list's plugins in the place of those it had, with its listing held. */
async function keepListed(tx: Transaction, key: CatalogKey, list: PublicList): Promise<void> {
  await tx.delete(publicPluginListed).where(itsListed(key));
  const rows = list.marketplace.plugins.map((entry, position) => ({
    ...{ repositoryId: key.repositoryId, refKey: refKeyOf(key.ref), listPath: key.path },
    ...{ name: entry.name, position, entry: JSON.stringify(entry) },
  }));
  await inBatches(rows, ROWS_PER_INSERT, (batch) => tx.insert(publicPluginListed).values(batch));
}

/** Parts of listings, all as they were at one moment, so no part of one is of two syncs. */
async function partsOf(db: Database, parts: readonly ListingPart[]): Promise<CatalogListing[]> {
  if (parts.length === 0) return [];
  // All of it, the plugins named, or none.
  const wanted = (
    its: (key: CatalogKey) => SQL | undefined,
    name: typeof publicPluginListed.name | typeof publicPluginEntries.name,
  ) =>
    parts.flatMap(({ names, ...key }) =>
      names === null
        ? [its(key)]
        : names.length > 0
          ? [and(its(key), inArray(name, [...names]))]
          : [],
    );
  const { refKey, listPath, repositoryId, entry } = publicPluginListed;
  return db.transaction(
    async (tx) => {
      const rows = await tx
        .select()
        .from(publicPluginListings)
        .where(or(...parts.map(theListing)));
      const listed = wanted(itsListed, publicPluginListed.name);
      const entries = wanted(itsEntries, publicPluginEntries.name);
      const listedRows =
        listed.length === 0
          ? []
          : await tx
              .select({ repositoryId, refKey, listPath, entry })
              .from(publicPluginListed)
              .where(or(...listed))
              .orderBy(asc(publicPluginListed.position));
      const entryRows =
        entries.length === 0
          ? []
          : await tx
              .select(entryColumns)
              .from(publicPluginEntries)
              .where(or(...entries));
      return rows.map((row) =>
        listingOf(
          row,
          listedRows.filter((each) => keyTextOf(each) === keyTextOf(row)),
          entryRows.filter((each) => keyTextOf(each) === keyTextOf(row)),
        ),
      );
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

function entryRow(key: CatalogKey, name: string, row: WrittenRow<Plugin>, checkedAt: Date) {
  return {
    repositoryId: key.repositoryId,
    refKey: refKeyOf(key.ref),
    listPath: key.path,
    name,
    state: row.state,
    repository: row.folder?.repository ?? null,
    repositoryKey: row.folder?.repository.toLowerCase() ?? null,
    commit: row.folder?.commit ?? null,
    path: row.folder?.path ?? null,
    digest: row.state === 'ready' ? row.digest : null,
    bytes: row.bytes ?? 0,
    problem: row.state === 'refused' ? row.problem : null,
    summary: row.state === 'ready' ? JSON.stringify(row.summary) : null,
    checkedAt,
  };
}

/** What was read of a listing's entries, before its room is asked. */
type EntriesRead = Pick<SyncedListing, 'written' | 'dropped' | 'mayStay' | 'most'> & {
  /** The rows that stay as they are. */
  staying: ReadonlySet<string>;
};

/**
 * Which of the plugins read have no room in their listing, the one way a sync's save and one opened
 * plugin's ask: each is left out, with why, or its own row stays in its place (`staysFull`).
 */
function roomOf(before: readonly EntryRow[], read: EntriesRead) {
  const namings = before.flatMap(namingOf);
  const held = new Map(namings.flatMap((each) => (each.keeps ? [[each.name, each] as const] : [])));
  const gone = new Set(read.dropped);
  const staying = [
    ...namings.flatMap((each): Naming[] => {
      if (!read.staying.has(each.name)) return [];
      return gone.has(each.name) ? [{ ...each, bytes: 0 }] : [each];
    }),
    // Until their files go.
    ...[...read.written.values()].flatMap((row): Naming[] =>
      row.state === 'refused' && row.folder
        ? [{ key: folderKey(row.folder), bytes: row.bytes ?? 0, keeps: false }]
        : [],
    ),
  ];
  const mayStay = new Set(read.mayStay);
  const oldOf = (name: string) => (mayStay.has(name) ? (held.get(name) ?? null) : null);
  const none = withoutRoom(
    [{ reason: 'marketplace', most: read.most.stored, staying }],
    [...read.written].flatMap(([name, row]) =>
      row.state === 'ready'
        ? [{ name, folder: { key: folderKey(row.folder), bytes: row.bytes }, old: oldOf(name) }]
        : [],
    ),
  );
  const written = [...read.written].flatMap(([name, row]): Array<[string, WrittenRow<Plugin>]> => {
    const reason = none.get(name);
    if (reason === undefined) return [[name, row]];
    if (oldOf(name) !== null) return [];
    const problem = noRoomWords(reason, read.most);
    return [[name, { state: 'refused', problem, folder: null }]];
  });
  return { none, written, staysFull: [...none.keys()].filter((name) => oldOf(name) !== null) };
}

/** Marks entries found right as they are, and those whose folders' files are dropped already. */
async function markReached(
  tx: Transaction,
  key: CatalogKey,
  { reached, dropped, now }: { reached: string[]; dropped: readonly string[]; now: Date },
): Promise<void> {
  if (dropped.length > 0) {
    await tx
      .update(publicPluginEntries)
      .set({ bytes: 0 })
      .where(and(itsEntries(key), inArray(publicPluginEntries.name, [...dropped])));
  }
  if (reached.length > 0) {
    await tx
      .update(publicPluginEntries)
      .set({ checkedAt: now })
      .where(and(itsEntries(key), inArray(publicPluginEntries.name, reached)));
  }
}

/** Writes entries' rows, but for one whose folder is not stored: it is never served. */
async function writeRows(
  tx: Transaction,
  key: CatalogKey,
  written: ReadonlyArray<[string, WrittenRow<Plugin>]>,
  now: Date,
): Promise<void> {
  const ready = written.flatMap(([, row]) => (row.state === 'ready' ? [row.folder] : []));
  const stored = new Set<string>();
  await inBatches(ready, KEYS_PER_LOOKUP, async (batch) => {
    const found = await tx.select(folderColumns).from(publicPlugins).where(anyOf(batch));
    for (const each of found) stored.add(folderKey(each));
  });
  const rows = written
    .filter(([, row]) => row.state !== 'ready' || stored.has(folderKey(row.folder)))
    .map(([name, row]) => entryRow(key, name, row, now));
  await inBatches(rows, ROWS_PER_INSERT, (batch) => tx.insert(publicPluginEntries).values(batch));
}

/** Drops the rows read longest ago of what nobody installed, until they fit: never `last`'s. */
async function makeRoom(
  tx: Transaction,
  key: CatalogKey,
  last: string,
  { most, installed }: NonNullable<EntryRead['opened']>,
): Promise<void> {
  const { name, bytes, state, checkedAt } = publicPluginEntries;
  const rows = await tx
    .select({ name, bytes })
    .from(publicPluginEntries)
    .where(and(itsEntries(key), eq(state, 'ready')))
    .orderBy(asc(checkedAt));
  const opened = rows.filter((row) => !installed.has(row.name));
  let held = opened.reduce((total, row) => total + (row.bytes ?? 0), 0);
  const gone: string[] = [];
  for (const row of opened) {
    if (held <= most) break;
    if (row.name === last) continue;
    gone.push(row.name);
    held -= row.bytes ?? 0;
  }
  if (gone.length === 0) return;
  await tx.delete(publicPluginEntries).where(and(itsEntries(key), inArray(name, gone)));
}

async function inBatches<T>(
  items: readonly T[],
  size: number,
  each: (batch: T[]) => Promise<unknown>,
) {
  for (let at = 0; at < items.length; at += size) await each(items.slice(at, at + size));
}

const textBytesOf = (files: PluginFiles): number =>
  files.texts.reduce((total, file) => total + Buffer.byteLength(file.content, 'utf8'), 0);

type FolderToKeep = {
  key: ContentKey & { repositoryId: number };
  state: FolderState;
  files: PluginFiles | null;
};

/**
 * Keeps a batch of folders and their files in one transaction, locking folders in canonical order
 * and files by digest order so concurrent syncs and cleanups never deadlock.
 */
async function keepBatch(
  tx: Transaction,
  folders: readonly FolderToKeep[],
  readAt: Date,
): Promise<void> {
  if (folders.length === 0) return;
  const sorted = [...folders].sort((a, b) => {
    const aRepo = a.key.repository.toLowerCase();
    const bRepo = b.key.repository.toLowerCase();
    if (aRepo !== bRepo) return aRepo < bRepo ? -1 : 1;
    if (a.key.commit !== b.key.commit) return a.key.commit < b.key.commit ? -1 : 1;
    return a.key.path < b.key.path ? -1 : a.key.path > b.key.path ? 1 : 0;
  });
  await holdFolders(
    tx,
    sorted.map(({ key }) => key),
  );
  const upserted = await tx
    .insert(publicPlugins)
    .values(
      sorted.map(({ key, state }) => ({
        repositoryKey: key.repository.toLowerCase(),
        commit: key.commit,
        path: key.path,
        repository: key.repository,
        repositoryId: key.repositoryId,
        readAt,
        state: state.state,
        problem: state.state === 'refused' ? state.problem : null,
        digest: state.state === 'read' ? state.digest : null,
        bytes: state.state === 'read' ? state.bytes : 0,
      })),
    )
    .onConflictDoUpdate({
      target: [publicPlugins.repositoryKey, publicPlugins.commit, publicPlugins.path],
      set: { unusedSince: null },
    })
    .returning({
      repository: publicPlugins.repositoryKey,
      commit: publicPlugins.commit,
      path: publicPlugins.path,
      isNew: sql<boolean>`(xmax = 0)`,
      state: publicPlugins.state,
    });

  const returned = new Map(upserted.map((row) => [folderKey(row), row]));
  const needFiles: Array<{ key: ContentKey & { repositoryId: number }; files: PluginFiles }> = [];
  for (const { key, files } of sorted) {
    if (files === null) continue;
    const there = returned.get(folderKey(key));
    if (!there || !(there.isNew || there.state === 'dropped')) continue;
    if (!there.isNew) {
      // Its files were dropped: these are them again.
      await tx
        .update(publicPlugins)
        .set({ state: 'read', bytes: textBytesOf(files), repositoryId: key.repositoryId })
        .where(theFolder(key));
    }
    needFiles.push({ key, files });
  }
  if (needFiles.length === 0) return;

  const distinctFiles = new Map<string, { sha256: string; content: string; bytes: number }>();
  const filePaths: Array<{
    repositoryKey: string;
    commit: string;
    path: string;
    filePath: string;
    sha256: string | null;
  }> = [];
  for (const { key, files } of needFiles) {
    const repositoryKey = key.repository.toLowerCase();
    for (const { path: filePath, content } of files.texts) {
      const sha256 = createHash('sha256').update(content, 'utf8').digest('hex');
      if (!distinctFiles.has(sha256)) {
        distinctFiles.set(sha256, {
          sha256,
          content,
          bytes: Buffer.byteLength(content, 'utf8'),
        });
      }
      filePaths.push({ repositoryKey, commit: key.commit, path: key.path, filePath, sha256 });
    }
    for (const filePath of files.binaries) {
      filePaths.push({ repositoryKey, commit: key.commit, path: key.path, filePath, sha256: null });
    }
  }

  const orderedFiles = [...distinctFiles.values()].sort((a, b) =>
    // In one order, so two syncs that keep the same files never wait for each other.
    a.sha256 < b.sha256 ? -1 : 1,
  );
  await inBatches(orderedFiles, ROWS_PER_INSERT, (batch) =>
    tx
      .insert(publicPluginFiles)
      .values(batch)
      // Written again as it is, which holds it: a cleanup meanwhile never drops it from under this.
      .onConflictDoUpdate({
        target: publicPluginFiles.sha256,
        set: { bytes: sql`excluded.bytes` },
      }),
  );
  await inBatches(filePaths, ROWS_PER_INSERT, (batch) =>
    tx.insert(publicPluginFilePaths).values(batch).onConflictDoNothing(),
  );
}

/**
 * Holds these folders' rows until the transaction ends, in one order wherever more than one is
 * held, so no two transactions wait for each other.
 */
const holdFolders = (tx: Transaction, keys: readonly ContentKey[]) =>
  tx
    .select({ path: publicPlugins.path })
    .from(publicPlugins)
    .where(anyOf(keys))
    .orderBy(asc(publicPlugins.repositoryKey), asc(publicPlugins.commit), asc(publicPlugins.path))
    .for('update');

const keyColumns = {
  repository: publicPlugins.repositoryKey,
  commit: publicPlugins.commit,
  path: publicPlugins.path,
};

const folderColumns = {
  ...keyColumns,
  state: publicPlugins.state,
  digest: publicPlugins.digest,
  bytes: publicPlugins.bytes,
  problem: publicPlugins.problem,
};

/** What is stored of these folders, each marked as used now. */
async function foldersKnown(
  db: Database,
  keys: readonly ContentKey[],
): Promise<Map<string, FolderState>> {
  const known = new Map<string, FolderState>();
  await inBatches(keys, KEYS_PER_LOOKUP, async (batch) => {
    const rows = await db.transaction(async (tx) => {
      await holdFolders(tx, batch);
      return tx
        .update(publicPlugins)
        .set({ unusedSince: null })
        .where(anyOf(batch))
        .returning(folderColumns);
    });
    for (const { state, digest, bytes, problem, ...key } of rows) {
      known.set(
        folderKey(key),
        state === 'read' && digest !== null
          ? { state: 'read', digest, bytes }
          : state === 'dropped'
            ? { state: 'dropped', digest: digest ?? '' }
            : { state: 'refused', problem: problem ?? '' },
      );
    }
  });
  return known;
}

/** The public plugin catalog's tables, every workspace's. */
export function createCatalogStore(db: Database): CatalogStore {
  async function dropListings(used: CatalogUse, at: Date, cutOff: Date): Promise<number> {
    const listed = new Set(used.listings.map(catalogKeyText));
    const rows = await db
      .select({
        repositoryId: publicPluginListings.repositoryId,
        ref: publicPluginListings.ref,
        path: publicPluginListings.listPath,
        unusedSince: publicPluginListings.unusedSince,
      })
      .from(publicPluginListings);
    let dropped = 0;
    for (const { unusedSince, ...key } of rows) {
      const inUse = listed.has(catalogKeyText(key));
      if (inUse && unusedSince !== null) {
        await db.update(publicPluginListings).set({ unusedSince: null }).where(theListing(key));
      } else if (!inUse && unusedSince === null) {
        await db.update(publicPluginListings).set({ unusedSince: at }).where(theListing(key));
      } else if (!inUse && unusedSince !== null && unusedSince <= cutOff) {
        const gone = await db
          .delete(publicPluginListings)
          // Asked again: it may be used since it was read here.
          .where(and(theListing(key), lte(publicPluginListings.unusedSince, cutOff)))
          .returning({ repositoryId: publicPluginListings.repositoryId });
        dropped += gone.length;
      }
    }
    return dropped;
  }

  async function dropFolders(used: CatalogUse, at: Date, cutOff: Date): Promise<number> {
    const usedUnique = [
      ...new Map(
        used.contents.map((content) => [
          folderKey(content),
          {
            repository: content.repository.toLowerCase(),
            commit: content.commit,
            path: content.path,
          },
        ]),
      ).values(),
    ];
    const usedRepos = usedUnique.map((each) => each.repository);
    const usedCommits = usedUnique.map((each) => each.commit);
    const usedPaths = usedUnique.map((each) => each.path);

    const isInstalled =
      usedUnique.length === 0
        ? null
        : sql`exists (
            select 1
            from unnest(
              ${sql.param(usedRepos)}::text[],
              ${sql.param(usedCommits)}::text[],
              ${sql.param(usedPaths)}::text[]
            ) as u(repository_key, commit, path)
            where u.repository_key = ${publicPlugins.repositoryKey}
              and u.commit = ${publicPlugins.commit}
              and u.path = ${publicPlugins.path}
          )`;

    const readyEntry = db
      .select({ one: sql`1` })
      .from(publicPluginEntries)
      .where(
        and(
          eq(publicPluginEntries.state, 'ready'),
          eq(publicPluginEntries.repositoryKey, publicPlugins.repositoryKey),
          eq(publicPluginEntries.commit, publicPlugins.commit),
          eq(publicPluginEntries.path, publicPlugins.path),
        ),
      );

    const anyEntry = db
      .select({ one: sql`1` })
      .from(publicPluginEntries)
      .where(
        and(
          eq(publicPluginEntries.repositoryKey, publicPlugins.repositoryKey),
          eq(publicPluginEntries.commit, publicPlugins.commit),
          eq(publicPluginEntries.path, publicPlugins.path),
        ),
      );

    const inUse = isInstalled ? or(exists(readyEntry), isInstalled) : exists(readyEntry);
    const notInUse = isInstalled
      ? and(notExists(readyEntry), sql`not (${isInstalled})`)
      : notExists(readyEntry);

    const lockBatch = (tx: Transaction, where: SQL | undefined, limit: number) =>
      tx
        .select(keyColumns)
        .from(publicPlugins)
        .where(where)
        .orderBy(
          asc(publicPlugins.repositoryKey),
          asc(publicPlugins.commit),
          asc(publicPlugins.path),
        )
        .limit(limit)
        .for('update', { skipLocked: true });

    // 1. Unmark folders that are back in use (ready entry or installed plugin).
    for (;;) {
      const { locked, affected } = await db.transaction(async (tx) => {
        const batch = await lockBatch(
          tx,
          and(isNotNull(publicPlugins.unusedSince), inUse),
          DROP_BATCH,
        );
        if (batch.length === 0) return { locked: 0, affected: 0 };
        const updated = await tx
          .update(publicPlugins)
          .set({ unusedSince: null })
          .where(and(anyOf(batch), isNotNull(publicPlugins.unusedSince)))
          .returning({ path: publicPlugins.path });
        return { locked: batch.length, affected: updated.length };
      });
      if (locked < DROP_BATCH || affected === 0) break;
    }

    let dropped = 0;

    // 2. Empty files of folders referenced only by refused entries, past the grace period.
    //    Runs before marking newly-unused folders so a folder marked in this call is not emptied yet.
    for (;;) {
      const { locked, affected } = await db.transaction(async (tx) => {
        const batch = await lockBatch(
          tx,
          and(
            isNotNull(publicPlugins.unusedSince),
            lte(publicPlugins.unusedSince, cutOff),
            eq(publicPlugins.state, 'read'),
            notInUse,
            exists(anyEntry),
          ),
          KEYS_PER_LOOKUP,
        );
        if (batch.length === 0) return { locked: 0, affected: 0 };
        const emptied = await tx
          .update(publicPlugins)
          .set({ state: 'dropped', bytes: 0 })
          .where(
            and(
              anyOf(batch),
              lte(publicPlugins.unusedSince, cutOff),
              eq(publicPlugins.state, 'read'),
              notInUse,
            ),
          )
          .returning(folderColumns);
        if (emptied.length > 0) {
          await tx
            .delete(publicPluginFilePaths)
            .where(
              or(
                ...emptied.map((key) =>
                  and(
                    eq(publicPluginFilePaths.repositoryKey, key.repository),
                    eq(publicPluginFilePaths.commit, key.commit),
                    eq(publicPluginFilePaths.path, key.path),
                  ),
                ),
              ),
            );
          await tx
            .update(publicPluginEntries)
            .set({ bytes: 0 })
            .where(
              and(
                eq(publicPluginEntries.state, 'refused'),
                or(
                  ...emptied.map((key) =>
                    and(
                      eq(publicPluginEntries.repositoryKey, key.repository),
                      eq(publicPluginEntries.commit, key.commit),
                      eq(publicPluginEntries.path, key.path),
                    ),
                  ),
                ),
              ),
            );
        }
        return { locked: batch.length, affected: emptied.length };
      });
      dropped += affected;
      if (locked < KEYS_PER_LOOKUP || affected === 0) break;
    }

    // 3. Delete folders referenced by nothing (no entries and no installs), past the grace period.
    for (;;) {
      const { locked, affected } = await db.transaction(async (tx) => {
        const batch = await lockBatch(
          tx,
          and(
            isNotNull(publicPlugins.unusedSince),
            lte(publicPlugins.unusedSince, cutOff),
            notInUse,
            notExists(anyEntry),
          ),
          DROP_BATCH,
        );
        if (batch.length === 0) return { locked: 0, affected: 0 };
        const gone = await tx
          .delete(publicPlugins)
          // Asked again: a sync may have found it, and marked it used, since it was read here.
          .where(
            and(
              anyOf(batch),
              lte(publicPlugins.unusedSince, cutOff),
              notInUse,
              notExists(anyEntry),
            ),
          )
          .returning({ path: publicPlugins.path });
        return { locked: batch.length, affected: gone.length };
      });
      dropped += affected;
      if (locked < DROP_BATCH || affected === 0) break;
    }

    // 4. Mark newly-unused folders with `at` so they enter the grace period.
    for (;;) {
      const { locked, affected } = await db.transaction(async (tx) => {
        const batch = await lockBatch(
          tx,
          and(isNull(publicPlugins.unusedSince), notInUse),
          DROP_BATCH,
        );
        if (batch.length === 0) return { locked: 0, affected: 0 };
        const updated = await tx
          .update(publicPlugins)
          .set({ unusedSince: at })
          .where(and(anyOf(batch), isNull(publicPlugins.unusedSince), notInUse))
          .returning({ path: publicPlugins.path });
        return { locked: batch.length, affected: updated.length };
      });
      if (locked < DROP_BATCH || affected === 0) break;
    }

    return dropped;
  }

  /** Files no folder holds any more. */
  async function dropFiles(): Promise<number> {
    const isHeld = db
      .select({ one: sql`1` })
      .from(publicPluginFilePaths)
      .where(eq(publicPluginFilePaths.sha256, publicPluginFiles.sha256));
    let dropped = 0;
    for (;;) {
      const unheld = await db
        .select({ sha256: publicPluginFiles.sha256 })
        .from(publicPluginFiles)
        .where(notExists(isHeld))
        .limit(DROP_BATCH);
      if (unheld.length === 0) return dropped;
      const ids = unheld.map(({ sha256 }) => sha256);
      // A folder stored this moment that holds one refuses it (its foreign key): the whole batch
      // stays, and the next cleanup drops what is still held by none.
      const gone = await db
        .transaction(async (tx) => {
          // Held in the order syncs keep them in, and never waited for: one a sync holds stays.
          const free = await tx
            .select({ sha256: publicPluginFiles.sha256 })
            .from(publicPluginFiles)
            .where(inArray(publicPluginFiles.sha256, ids))
            .orderBy(asc(publicPluginFiles.sha256))
            .for('update', { skipLocked: true });
          if (free.length === 0) return [];
          const its = free.map(({ sha256 }) => sha256);
          return tx
            .delete(publicPluginFiles)
            .where(and(inArray(publicPluginFiles.sha256, its), notExists(isHeld)))
            .returning({ sha256: publicPluginFiles.sha256 });
        })
        .catch(() => []);
      dropped += gone.length;
      if (gone.length < DROP_BATCH) return dropped;
    }
  }

  return {
    async listing(key, names) {
      const [listing] = await partsOf(db, [{ ...key, names: names ?? null }]);
      return listing ?? null;
    },

    listings: (parts) => partsOf(db, parts),

    async ensureListings(lists, now) {
      for (const { repositoryId, repository, title, description } of lists) {
        // Nothing read from GitHub is in it, so no read proves it: it is due, and a sync fills it.
        await db
          .insert(publicPluginListings)
          .values({
            repositoryId,
            refKey: '',
            ref: null,
            repository,
            commit: '',
            readAt: new Date(now),
            marketplace: JSON.stringify({ name: title, description }),
            problems: '[]',
            syncState: 'syncing',
          })
          .onConflictDoNothing();
      }
    },

    async createListing(key, list, nextSyncAt) {
      if (!isPublicList(list)) throw new Error(NOT_READ_AS_ANYONE);
      const { repositoryId, refKey, listPath } = publicPluginListings;
      await quietly('Keeping a public listing', () =>
        db.transaction(async (tx) => {
          const [made] = await tx
            .insert(publicPluginListings)
            .values({
              repositoryId: key.repositoryId,
              refKey: refKeyOf(key.ref),
              ref: key.ref,
              listPath: key.path,
              ...listColumns(list),
              syncState: 'ok',
              syncedAt: new Date(list.readAt),
              syncedCommit: list.commit,
              nextSyncAt: new Date(nextSyncAt),
            })
            .onConflictDoUpdate({
              target: [repositoryId, refKey, listPath],
              set: { unusedSince: null },
            })
            .returning({ isNew: sql<boolean>`(xmax = 0)` });
          if (made?.isNew) await keepListed(tx, key, list);
        }),
      );
    },

    async touchListing(key) {
      const touched = await db
        .update(publicPluginListings)
        .set({ unusedSince: null })
        .where(theListing(key))
        .returning({ repositoryId: publicPluginListings.repositoryId });
      return touched.length > 0 ? 'touched' : 'missing';
    },

    async startSync(key, { now, cutOff, notSince }) {
      const { syncState, syncStartedAt } = publicPluginListings;
      const startedBefore = (time: string) =>
        or(isNull(syncStartedAt), lte(syncStartedAt, new Date(time)));
      const free = or(sql`${syncState} <> 'syncing'`, startedBefore(cutOff));
      const quiet = notSince === undefined ? undefined : startedBefore(notSince);
      const [started] = await db
        .update(publicPluginListings)
        .set({ syncState: 'syncing', syncStartedAt: new Date(now), nextSyncAt: null })
        .where(and(theListing(key), free, quiet))
        .returning({ roundAt: publicPluginListings.syncRoundAt });
      if (started) {
        return { kind: 'started', startedAt: now, roundAt: started.roundAt?.toISOString() ?? null };
      }
      const [there] = await db
        .select({ repositoryId: publicPluginListings.repositoryId })
        .from(publicPluginListings)
        .where(theListing(key));
      return { kind: there ? 'busy' : 'missing' };
    },

    async rows(key, names) {
      const named = names && inArray(publicPluginEntries.name, [...names]);
      const rows = await db
        .select(entryColumns)
        .from(publicPluginEntries)
        .where(and(itsEntries(key), named));
      return new Map(
        rows.map((row): [string, RowFacts] => {
          const { repository, commit, path } = row;
          const folder =
            repository !== null && commit !== null && path !== null
              ? { home: 'public' as const, key: folderKey({ repository, commit, path }) }
              : null;
          return [
            row.name,
            {
              state: entryOf(row)?.state ?? 'unread',
              folder,
              digest: row.digest,
              checkedAt: row.checkedAt.toISOString(),
            },
          ];
        }),
      );
    },

    async saveSync(key, startedAt, synced) {
      const { list } = synced;
      if (!isPublicList(list)) throw new Error(NOT_READ_AS_ANYONE);
      const now = new Date(synced.now);
      return quietly('Saving a public listing’s sync', () =>
        db.transaction(async (tx) => {
          const saved = await tx
            .update(publicPluginListings)
            .set({
              ...listColumns(list),
              nextSyncAt: new Date(synced.nextSyncAt),
              syncState: synced.cut?.state ?? 'ok',
              syncProblem: synced.cut?.problem ?? null,
              ...(synced.cut === null ? { syncedAt: now, syncedCommit: list.commit } : {}),
              syncRoundAt: synced.isRoundOver
                ? null
                : sql`coalesce(${publicPluginListings.syncRoundAt}, ${publicPluginListings.syncStartedAt})`,
            })
            .where(itsSync(key, startedAt))
            .returning({ repositoryId: publicPluginListings.repositoryId });
          if (saved.length === 0) return 'superseded' as const;
          await keepListed(tx, key, list);

          // What has no room is left out, or its row stays as it was.
          const before = await tx
            .select(entryColumns)
            .from(publicPluginEntries)
            .where(itsEntries(key));
          const room = roomOf(before, {
            ...synced,
            staying: new Set([...synced.unchanged, ...synced.kept]),
          });
          const leftOut = leftOutWords([...synced.noRoom, ...room.none.keys()], true);
          if (leftOut !== null) {
            const problems = [...list.problems, { path: '', message: leftOut }];
            await tx
              .update(publicPluginListings)
              .set({ problems: JSON.stringify(problems) })
              .where(theListing(key));
          }
          const reached = [...synced.unchanged, ...room.staysFull];
          const stay = [...reached, ...synced.kept];
          const { name, state, repositoryKey, checkedAt } = publicPluginEntries;
          // Not ready before this sync, and for no files: whoever opens it asks again.
          const isOver = and(
            synced.kept.length > 0 ? inArray(name, [...synced.kept]) : sql`false`,
            ne(state, 'ready'),
            isNull(repositoryKey),
            lte(checkedAt, new Date(startedAt)),
          );
          await tx
            .delete(publicPluginEntries)
            .where(
              and(
                itsEntries(key),
                stay.length > 0 ? or(notInArray(name, stay), isOver) : undefined,
              ),
            );
          await markReached(tx, key, { reached, dropped: synced.dropped, now });
          await writeRows(tx, key, room.written, now);
          return 'saved' as const;
        }),
      );
    },

    async saveEntry(key, listCommit, name, read) {
      const now = new Date(read.now);
      return quietly('Saving a public plugin', () =>
        db.transaction(async (tx) => {
          // Held, so no sync moves its list meanwhile.
          const [listing] = await tx
            .select({ commit: publicPluginListings.commit })
            .from(publicPluginListings)
            .where(theListing(key))
            .for('update');
          if (listing?.commit !== listCommit) return 'moved' as const;
          const before = await tx
            .select(entryColumns)
            .from(publicPluginEntries)
            .where(itsEntries(key));
          const others = before.flatMap((row) => (row.name === name ? [] : [row.name]));
          const { row, dropped, mayStay, most } = read;
          const room = roomOf(before, {
            written: new Map(row === null ? [] : [[name, row]]),
            staying: new Set(row === null ? [...others, name] : others),
            dropped: dropped ? [name] : [],
            mayStay: mayStay ? [name] : [],
            most,
          });
          const stays = row === null || room.staysFull.length > 0;
          if (stays) {
            await markReached(tx, key, { reached: [name], dropped: dropped ? [name] : [], now });
          } else {
            await tx
              .delete(publicPluginEntries)
              .where(and(itsEntries(key), eq(publicPluginEntries.name, name)));
          }
          await writeRows(tx, key, room.written, now);
          if (read.opened) await makeRoom(tx, key, name, read.opened);
          return 'saved' as const;
        }),
      );
    },

    async saveSyncStopped(key, startedAt, { state, problem, nextSyncAt }) {
      await db
        .update(publicPluginListings)
        .set({ syncState: state, syncProblem: problem, nextSyncAt: new Date(nextSyncAt) })
        .where(itsSync(key, startedAt));
    },

    async ready(key, names, commit) {
      if (names.length === 0) return new Map();
      // One statement, so each is as one sync left it, and of the list at that very commit.
      const rows = await db
        .select({ ...entryColumns, summary: publicPluginEntries.summary })
        .from(publicPluginEntries)
        .innerJoin(
          publicPluginListings,
          and(
            eq(publicPluginListings.repositoryId, publicPluginEntries.repositoryId),
            eq(publicPluginListings.refKey, publicPluginEntries.refKey),
            eq(publicPluginListings.listPath, publicPluginEntries.listPath),
            eq(publicPluginListings.commit, commit),
          ),
        )
        .where(and(itsEntries(key), inArray(publicPluginEntries.name, [...names])));
      const found = new Map<string, ReadyEntry>();
      for (const row of rows) {
        const entry = entryOf(row);
        if (entry?.state !== 'ready' || row.summary === null) continue;
        const { state: _state, ...at } = entry;
        const bytes = row.bytes ?? 0;
        found.set(row.name, { ...at, bytes, summary: parsed<Plugin>(row.summary, 'plugin') });
      }
      return found;
    },

    async files(key) {
      const rows = await db
        .select({
          state: publicPlugins.state,
          filePath: publicPluginFilePaths.filePath,
          sha256: publicPluginFilePaths.sha256,
          content: publicPluginFiles.content,
        })
        .from(publicPlugins)
        .leftJoin(
          publicPluginFilePaths,
          and(
            eq(publicPluginFilePaths.repositoryKey, publicPlugins.repositoryKey),
            eq(publicPluginFilePaths.commit, publicPlugins.commit),
            eq(publicPluginFilePaths.path, publicPlugins.path),
          ),
        )
        .leftJoin(publicPluginFiles, eq(publicPluginFiles.sha256, publicPluginFilePaths.sha256))
        .where(and(theFolder(key), eq(publicPlugins.digest, key.digest)))
        .orderBy(asc(publicPluginFilePaths.filePath));
      if (rows[0]?.state !== 'read') return null;
      const texts: Array<{ path: string; content: string }> = [];
      const binaries: string[] = [];
      for (const { filePath, sha256, content } of rows) {
        if (filePath === null) continue;
        if (sha256 === null || content === null) binaries.push(filePath);
        else texts.push({ path: filePath, content });
      }
      return { texts, binaries };
    },

    contentsKnown: (keys) => foldersKnown(db, keys),

    async keepContent(content: PublicContent) {
      const { read, repository, repositoryId, commit, paths, arePathsPublic } = content;
      // Whatever its type says, only an answer the catalog's reads with no credential made, of
      // this repository at this commit.
      const asAnyone = isReadAsAnyone(read, content);
      if (!asAnyone || (read.kind !== 'read' && read.kind !== 'too-large')) {
        throw new Error(NOT_READ_AS_ANYONE);
      }
      const states = new Map<string, FolderState>();
      const toKeep = new Map<string, FolderToKeep>();
      for (const [index, path] of paths.entries()) {
        const key = { repository, commit, path };
        const folder = read.kind === 'read' ? read.folders[index] : undefined;
        const refusal = folder?.ok === false ? folder.message : 'It was not read.';
        const state: FolderState =
          folder?.ok === true
            ? { state: 'read', digest: folder.digest, bytes: textBytesOf(folder.files) }
            : { state: 'refused', problem: read.kind === 'too-large' ? read.message : refusal };
        const fKey = folderKey(key);
        states.set(fKey, state);
        const files = folder?.ok === true ? folder.files : null;
        const holds = files !== null && files.texts.length + files.binaries.length > 0;
        // A folder that holds files is the public repository's own. Any other path may be a private
        // list's word.
        if (!holds && !arePathsPublic) continue;
        toKeep.set(fKey, { key: { ...key, repositoryId }, state, files });
      }
      const readAt = new Date(content.readAt);
      await inBatches([...toKeep.values()], KEYS_PER_LOOKUP, (batch) =>
        quietly('Keeping public plugins', () =>
          db.transaction((tx) => keepBatch(tx, batch, readAt)),
        ),
      );
      return states;
    },

    async repositoriesSeen(repositories) {
      const found = new Map<string, RepositorySeen>();
      await inBatches(repositories, KEYS_PER_LOOKUP, async (batch) => {
        const rows = await db
          .select()
          .from(publicPluginRepositories)
          .where(inArray(publicPluginRepositories.repositoryKey, [...batch]));
        for (const { repositoryKey, repositoryId, publicAt, askedAt } of rows) {
          found.set(repositoryKey, {
            id: repositoryId,
            publicAt: publicAt?.toISOString() ?? null,
            askedAt: askedAt.toISOString(),
          });
        }
      });
      return found;
    },

    async notePublic(repositories, id, at) {
      const names = [...new Set(repositories.map((each) => each.toLowerCase()))].sort();
      const seen = { repositoryId: id, publicAt: new Date(at), askedAt: new Date(at) };
      await db
        .insert(publicPluginRepositories)
        .values(names.map((repositoryKey) => ({ repositoryKey, ...seen })))
        .onConflictDoUpdate({ target: publicPluginRepositories.repositoryKey, set: seen });
    },

    async noteNotPublic(repository) {
      await db
        .update(publicPluginRepositories)
        .set({ publicAt: null })
        .where(eq(publicPluginRepositories.repositoryKey, repository.toLowerCase()));
    },

    async noteAsked(repository, at) {
      const askedAt = new Date(at);
      await db
        .insert(publicPluginRepositories)
        .values({ repositoryKey: repository.toLowerCase(), askedAt })
        .onConflictDoUpdate({
          target: publicPluginRepositories.repositoryKey,
          set: { askedAt },
        });
    },

    async repositoryIds(keys) {
      const ids = new Map<string, number>();
      await inBatches(keys, KEYS_PER_LOOKUP, async (batch) => {
        const rows = await db
          .select({ ...keyColumns, id: publicPlugins.repositoryId })
          .from(publicPlugins)
          .where(anyOf(batch));
        for (const { id, ...key } of rows) if (id !== null) ids.set(folderKey(key), id);
      });
      return ids;
    },

    async offered(keys, since) {
      const found = new Set<string>();
      await inBatches(keys, KEYS_PER_LOOKUP, async (batch) => {
        const rows = await db
          .select(keyColumns)
          .from(publicPlugins)
          .innerJoin(
            publicPluginRepositories,
            and(
              eq(publicPluginRepositories.repositoryKey, publicPlugins.repositoryKey),
              eq(publicPluginRepositories.repositoryId, publicPlugins.repositoryId),
              gte(publicPluginRepositories.publicAt, new Date(since)),
            ),
          )
          .where(anyOf(batch));
        for (const row of rows) found.add(folderKey(row));
      });
      return found;
    },

    async dropUnused(used, { now, before }) {
      const at = new Date(now);
      const cutOff = new Date(before);
      const listings = await dropListings(used, at, cutOff);
      const folders = await dropFolders(used, at, cutOff);
      // A repository no sync has asked of for a week is named by nothing: none is offered by then.
      const week = new Date(at.getTime() - 7 * 24 * 60 * 60 * 1000);
      await db
        .delete(publicPluginRepositories)
        .where(
          or(
            and(
              isNotNull(publicPluginRepositories.publicAt),
              lte(publicPluginRepositories.publicAt, week),
            ),
            and(
              isNull(publicPluginRepositories.publicAt),
              lte(publicPluginRepositories.askedAt, week),
            ),
          ),
        );
      return listings + folders + (await dropFiles());
    },

    async due(now, cutOff) {
      const { nextSyncAt, syncState, syncStartedAt } = publicPluginListings;
      return db
        .select({
          repositoryId: publicPluginListings.repositoryId,
          ref: publicPluginListings.ref,
          path: publicPluginListings.listPath,
        })
        .from(publicPluginListings)
        .where(
          and(
            or(isNull(nextSyncAt), lte(nextSyncAt, new Date(now))),
            or(
              sql`${syncState} <> 'syncing'`,
              isNull(syncStartedAt),
              lte(syncStartedAt, new Date(cutOff)),
            ),
          ),
        )
        .orderBy(sql`${nextSyncAt} asc nulls first`);
    },
  };
}
