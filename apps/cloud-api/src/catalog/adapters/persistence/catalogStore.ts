import { createHash } from 'node:crypto';
import type { Marketplace, Plugin, PluginFiles, PluginProblem } from '@consola/factory-spec';
import { and, asc, eq, inArray, isNull, lte, notExists, notInArray, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { leftOutWords, noRoomWords, withoutRoom } from '../../../shared/pluginRoom.js';
import { folderKey } from '../../../shared/pluginSync.js';
import type { FolderState, RowFacts, SyncState, WrittenRow } from '../../../shared/pluginSync.js';
import type {
  CatalogStore,
  CatalogUse,
  PublicContent,
  PublicList,
} from '../../application/ports.js';
import { isReadAsAnyone } from '../../application/publicReads.js';
import { catalogKeyText } from '../../domain/catalog.js';
import type {
  CatalogEntry,
  CatalogKey,
  CatalogListing,
  ContentKey,
  ReadyEntry,
} from '../../domain/catalog.js';
import type { Database, Transaction } from './database.js';
import {
  publicPluginEntries,
  publicPluginFilePaths,
  publicPluginFiles,
  publicPluginListings,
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
  );

const itsEntries = (key: CatalogKey) =>
  and(
    eq(publicPluginEntries.repositoryId, key.repositoryId),
    eq(publicPluginEntries.refKey, refKeyOf(key.ref)),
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

function entryOf(row: EntryRow): CatalogEntry {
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

function listingOf(row: ListingRow, entries: readonly EntryRow[]): CatalogListing {
  return {
    repositoryId: row.repositoryId,
    repository: row.repository,
    ref: row.ref,
    commit: row.commit,
    readAt: row.readAt.toISOString(),
    marketplace: parsed<Marketplace>(row.marketplace, 'marketplace'),
    problems: parsed<PluginProblem[]>(row.problems, "marketplace's problems"),
    entries: Object.fromEntries(entries.map((entry) => [entry.name, entryOf(entry)])),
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

/** The columns a list is kept in. */
const listColumns = (list: PublicList) => ({
  repository: list.repository,
  commit: list.commit,
  readAt: new Date(list.readAt),
  marketplace: JSON.stringify(list.marketplace),
  problems: JSON.stringify(list.problems),
});

function entryRow(key: CatalogKey, name: string, row: WrittenRow<Plugin>, checkedAt: Date) {
  return {
    repositoryId: key.repositoryId,
    refKey: refKeyOf(key.ref),
    name,
    state: row.state,
    repository: row.folder?.repository ?? null,
    repositoryKey: row.folder?.repository.toLowerCase() ?? null,
    commit: row.folder?.commit ?? null,
    path: row.folder?.path ?? null,
    digest: row.state === 'ready' ? row.digest : null,
    bytes: row.state === 'ready' ? row.bytes : null,
    problem: row.state === 'refused' ? row.problem : null,
    summary: row.state === 'ready' ? JSON.stringify(row.summary) : null,
    checkedAt,
  };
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

/** Keeps one folder's files, each text once by its bytes' digest, in `tx`. */
async function keepFolder(tx: Transaction, key: ContentKey, files: PluginFiles): Promise<void> {
  const repositoryKey = key.repository.toLowerCase();
  const texts = files.texts.map(({ path, content }) => ({
    path,
    content,
    sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
    bytes: Buffer.byteLength(content, 'utf8'),
  }));
  const distinct = [...new Map(texts.map((text) => [text.sha256, text])).values()].sort((a, b) =>
    // In one order, so two syncs that keep the same files never wait for each other.
    a.sha256 < b.sha256 ? -1 : 1,
  );
  await inBatches(distinct, ROWS_PER_INSERT, (batch) =>
    tx
      .insert(publicPluginFiles)
      .values(batch.map(({ sha256, content, bytes }) => ({ sha256, content, bytes })))
      // Written again as it is, which holds it: a cleanup meanwhile never drops it from under this.
      .onConflictDoUpdate({
        target: publicPluginFiles.sha256,
        set: { bytes: sql`excluded.bytes` },
      }),
  );
  const paths = [
    ...texts.map(({ path, sha256 }) => ({ filePath: path, sha256 })),
    ...files.binaries.map((path) => ({ filePath: path, sha256: null })),
  ];
  await inBatches(paths, ROWS_PER_INSERT, (batch) =>
    tx
      .insert(publicPluginFilePaths)
      .values(
        batch.map((each) => ({ repositoryKey, commit: key.commit, path: key.path, ...each })),
      ),
  );
}

const folderColumns = {
  repository: publicPlugins.repositoryKey,
  commit: publicPlugins.commit,
  path: publicPlugins.path,
  state: publicPlugins.state,
  digest: publicPlugins.digest,
  bytes: publicPlugins.bytes,
  problem: publicPlugins.problem,
};

/**
 * What these folders hold together, each text once by its digest: the bytes of `base`, and what each
 * of `added` holds beyond it and the ones before.
 */
async function bytesOfFolders(
  tx: Transaction,
  base: readonly ContentKey[],
  added: readonly ContentKey[],
): Promise<{ base: number; added: number[] }> {
  const bytes = { base: 0, added: added.map(() => 0) };
  const all = [
    ...base.map((folder) => ({ folder, order: 0 })),
    ...added.map((folder, index) => ({ folder, order: index + 1 })),
  ];
  if (all.length === 0) return bytes;
  const wanted = sql.join(
    all.map(
      ({ folder, order }) =>
        sql`(${folder.repository.toLowerCase()}, ${folder.commit}, ${folder.path}, ${order}::int)`,
    ),
    sql`, `,
  );
  const counted = await tx.execute(sql`
    select held.first_order as first_order, sum(held.bytes) as bytes from (
      select file.sha256, min(wanted.sort_order) as first_order, max(body.bytes) as bytes
      from (values ${wanted}) as wanted(repository_key, commit, path, sort_order)
      join ${publicPluginFilePaths} as file
        on file.repository_key = wanted.repository_key and file.commit = wanted.commit
        and file.path = wanted.path
      join ${publicPluginFiles} as body on body.sha256 = file.sha256
      group by file.sha256
    ) as held group by held.first_order`);
  for (const row of (counted as unknown as { rows: Array<Record<string, unknown>> }).rows) {
    const order = Number(row.first_order);
    if (order === 0) bytes.base += Number(row.bytes);
    else bytes.added[order - 1] = Number(row.bytes);
  }
  return bytes;
}

/** What is stored of these folders, each marked as used now. */
async function foldersKnown(
  db: Database,
  keys: readonly ContentKey[],
): Promise<Map<string, FolderState>> {
  const known = new Map<string, FolderState>();
  await inBatches(keys, KEYS_PER_LOOKUP, async (batch) => {
    const rows = await db
      .update(publicPlugins)
      .set({ unusedSince: null })
      .where(anyOf(batch))
      .returning(folderColumns);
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
  /** A listing with its entries, as one sync left them: both are read at one moment. */
  async function listingNow(key: CatalogKey): Promise<CatalogListing | null> {
    return db.transaction(
      async (tx) => {
        const [row] = await tx.select().from(publicPluginListings).where(theListing(key));
        if (!row) return null;
        const entries = await tx
          .select(entryColumns)
          .from(publicPluginEntries)
          .where(itsEntries(key));
        return listingOf(row, entries);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async function dropListings(used: CatalogUse, at: Date, cutOff: Date): Promise<number> {
    const listed = new Set(used.listings.map(catalogKeyText));
    const rows = await db
      .select({
        repositoryId: publicPluginListings.repositoryId,
        ref: publicPluginListings.ref,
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
    const referenced = new Set(used.contents.map(folderKey));
    /** Folders no plugin could be made of: their files go, and the record of it stays. */
    const refused = new Set<string>();
    const entries = await db
      .select({
        state: publicPluginEntries.state,
        repository: publicPluginEntries.repositoryKey,
        commit: publicPluginEntries.commit,
        path: publicPluginEntries.path,
      })
      .from(publicPluginEntries);
    for (const { state, repository, commit, path } of entries) {
      if (repository === null || commit === null || path === null) continue;
      const key = folderKey({ repository, commit, path });
      (state === 'ready' ? referenced : refused).add(key);
    }
    const rows = await db
      .select({
        state: publicPlugins.state,
        repository: publicPlugins.repositoryKey,
        commit: publicPlugins.commit,
        path: publicPlugins.path,
        unusedSince: publicPlugins.unusedSince,
      })
      .from(publicPlugins);
    const mark: ContentKey[] = [];
    const unmark: ContentKey[] = [];
    const drop: ContentKey[] = [];
    const empty: ContentKey[] = [];
    for (const { unusedSince, state, ...key } of rows) {
      const inUse = referenced.has(folderKey(key));
      const isOld = unusedSince !== null && unusedSince <= cutOff;
      if (inUse && unusedSince !== null) unmark.push(key);
      else if (!inUse && unusedSince === null) mark.push(key);
      else if (!inUse && isOld && !refused.has(folderKey(key))) drop.push(key);
      else if (!inUse && isOld && state === 'read') empty.push(key);
    }
    await inBatches(unmark, DROP_BATCH, (batch) =>
      db.update(publicPlugins).set({ unusedSince: null }).where(anyOf(batch)),
    );
    await inBatches(mark, DROP_BATCH, (batch) =>
      db.update(publicPlugins).set({ unusedSince: at }).where(anyOf(batch)),
    );
    let dropped = 0;
    await inBatches(empty, KEYS_PER_LOOKUP, async (batch) => {
      const gone = await db.transaction(async (tx) => {
        const emptied = await tx
          .update(publicPlugins)
          .set({ state: 'dropped', bytes: 0 })
          .where(and(anyOf(batch), lte(publicPlugins.unusedSince, cutOff)))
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
        }
        return emptied;
      });
      dropped += gone.length;
    });
    await inBatches(drop, DROP_BATCH, async (batch) => {
      const gone = await db
        .delete(publicPlugins)
        // Asked again: a sync may have found it, and marked it used, since it was read here.
        .where(and(anyOf(batch), lte(publicPlugins.unusedSince, cutOff)))
        .returning({ path: publicPlugins.path });
      dropped += gone.length;
    });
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
        .delete(publicPluginFiles)
        .where(and(inArray(publicPluginFiles.sha256, ids), notExists(isHeld)))
        .returning({ sha256: publicPluginFiles.sha256 })
        .catch(() => []);
      dropped += gone.length;
      if (gone.length < DROP_BATCH) return dropped;
    }
  }

  return {
    listing: listingNow,

    async listings(keys) {
      const found: CatalogListing[] = [];
      for (const key of keys) {
        const listing = await listingNow(key);
        if (listing) found.push(listing);
      }
      return found;
    },

    async listingsThere(keys) {
      const there: CatalogKey[] = [];
      await inBatches(keys, KEYS_PER_LOOKUP, async (batch) => {
        const rows = await db
          .select({
            repositoryId: publicPluginListings.repositoryId,
            ref: publicPluginListings.ref,
          })
          .from(publicPluginListings)
          .where(or(...batch.map(theListing)));
        there.push(...rows);
      });
      return there;
    },

    async createListing(key, list) {
      if (!isPublicList(list)) throw new Error(NOT_READ_AS_ANYONE);
      await quietly('Keeping a public listing', () =>
        db
          .insert(publicPluginListings)
          .values({
            repositoryId: key.repositoryId,
            refKey: refKeyOf(key.ref),
            ref: key.ref,
            ...listColumns(list),
            syncState: 'syncing',
          })
          .onConflictDoUpdate({
            target: [publicPluginListings.repositoryId, publicPluginListings.refKey],
            set: { unusedSince: null },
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

    async rows(key) {
      const rows = await db.select(entryColumns).from(publicPluginEntries).where(itsEntries(key));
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
              state: entryOf(row).state,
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
              ...(synced.cut === null
                ? {
                    syncState: 'ok',
                    syncProblem: null,
                    syncedAt: now,
                    syncedCommit: list.commit,
                    syncRoundAt: null,
                  }
                : {
                    syncState: 'failed',
                    syncProblem: synced.cut,
                    syncRoundAt: sql`coalesce(${publicPluginListings.syncRoundAt}, ${publicPluginListings.syncStartedAt})`,
                  }),
            })
            .where(itsSync(key, startedAt))
            .returning({ repositoryId: publicPluginListings.repositoryId });
          if (saved.length === 0) return 'superseded' as const;

          // What has no room is left out, or its row stays as it was.
          const before = await tx
            .select(entryColumns)
            .from(publicPluginEntries)
            .where(itsEntries(key));
          const held = new Map<string, ContentKey>();
          /** Refused entries' folders, whose files are dropped a while after: stored until then. */
          const refused: ContentKey[] = [];
          for (const row of before) {
            const { repository, commit, path } = row;
            if (repository === null || commit === null || path === null) continue;
            const folder = { repository, commit, path };
            if (row.state === 'ready') held.set(row.name, folder);
            else refused.push(folder);
          }
          for (const row of synced.written.values()) {
            if (row.state === 'refused' && row.folder) refused.push(row.folder);
          }
          const mayStay = new Set(synced.mayStay);
          const oldOf = (name: string) => (mayStay.has(name) ? (held.get(name) ?? null) : null);
          const none = await withoutRoom<ContentKey>({
            room: { most: synced.most.stored },
            staying: [
              ...[...synced.unchanged, ...synced.kept].flatMap((name) => held.get(name) ?? []),
              ...refused,
            ],
            read: [...synced.written].flatMap(([name, row]) =>
              row.state === 'ready' ? [{ name, folder: row.folder, old: oldOf(name) }] : [],
            ),
            bytesOf: (base, added) => bytesOfFolders(tx, base, added),
          });
          const staysFull = [...none.keys()].filter((name) => oldOf(name) !== null);
          const leftOut = leftOutWords([...synced.noRoom, ...none.keys()]);
          if (leftOut !== null) {
            const problems = [...list.problems, { path: '', message: leftOut }];
            await tx
              .update(publicPluginListings)
              .set({ problems: JSON.stringify(problems) })
              .where(theListing(key));
          }
          const reached = [...synced.unchanged, ...staysFull];
          const stay = [...reached, ...synced.kept];
          await tx
            .delete(publicPluginEntries)
            .where(
              and(
                itsEntries(key),
                stay.length > 0 ? notInArray(publicPluginEntries.name, stay) : undefined,
              ),
            );
          if (reached.length > 0) {
            await tx
              .update(publicPluginEntries)
              .set({ checkedAt: now })
              .where(and(itsEntries(key), inArray(publicPluginEntries.name, reached)));
          }
          const written = [...synced.written].flatMap(
            ([name, row]): Array<[string, WrittenRow<Plugin>]> => {
              const reason = none.get(name);
              if (reason === undefined) return [[name, row]];
              if (oldOf(name) !== null) return [];
              const problem = noRoomWords(reason, synced.most);
              return [[name, { state: 'refused', problem, folder: null }]];
            },
          );
          const ready = written.flatMap(([, row]) => (row.state === 'ready' ? [row.folder] : []));
          const stored = new Set<string>();
          await inBatches(ready, KEYS_PER_LOOKUP, async (batch) => {
            const found = await tx.select(folderColumns).from(publicPlugins).where(anyOf(batch));
            for (const key of found) stored.add(folderKey(key));
          });
          const rows = written
            // An entry whose folder is not stored is never served: the next sync reads it.
            .filter(([, row]) => row.state === 'refused' || stored.has(folderKey(row.folder)))
            .map(([name, row]) => entryRow(key, name, row, now));
          await inBatches(rows, ROWS_PER_INSERT, (batch) =>
            tx.insert(publicPluginEntries).values(batch),
          );
          return 'saved' as const;
        }),
      );
    },

    async saveSyncFailed(key, startedAt, { problem, nextSyncAt }) {
      await db
        .update(publicPluginListings)
        .set({ syncState: 'failed', syncProblem: problem, nextSyncAt: new Date(nextSyncAt) })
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
            eq(publicPluginListings.commit, commit),
          ),
        )
        .where(and(itsEntries(key), inArray(publicPluginEntries.name, [...names])));
      const found = new Map<string, ReadyEntry>();
      for (const row of rows) {
        const entry = entryOf(row);
        if (entry.state !== 'ready' || row.summary === null) continue;
        const { state: _state, ...at } = entry;
        found.set(row.name, { ...at, summary: parsed<Plugin>(row.summary, 'plugin') });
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
      const { read, repository, commit, paths, keepEmpty } = content;
      // Whatever its type says, only an answer the catalog's reads with no credential made, of
      // this repository at this commit.
      const asAnyone = isReadAsAnyone(read, content);
      if (!asAnyone || (read.kind !== 'read' && read.kind !== 'too-large')) {
        throw new Error(NOT_READ_AS_ANYONE);
      }
      const readAt = new Date(content.readAt);
      const states = new Map<string, FolderState>();
      await quietly('Keeping public plugins', () =>
        db.transaction(async (tx) => {
          for (const [index, path] of paths.entries()) {
            const key = { repository, commit, path };
            const folder = read.kind === 'read' ? read.folders[index] : undefined;
            const refusal = folder?.ok === false ? folder.message : 'It was not read.';
            const state: FolderState =
              folder?.ok === true
                ? { state: 'read', digest: folder.digest, bytes: textBytesOf(folder.files) }
                : { state: 'refused', problem: read.kind === 'too-large' ? read.message : refusal };
            states.set(folderKey(key), state);
            const isEmpty =
              folder?.ok === true &&
              folder.files.texts.length === 0 &&
              folder.files.binaries.length === 0;
            if (isEmpty && !keepEmpty) continue;
            const inserted = await tx
              .insert(publicPlugins)
              .values({
                repositoryKey: repository.toLowerCase(),
                commit,
                path,
                repository,
                readAt,
                state: state.state,
                problem: state.state === 'refused' ? state.problem : null,
                digest: state.state === 'read' ? state.digest : null,
                bytes: state.state === 'read' ? state.bytes : 0,
              })
              .onConflictDoUpdate({
                target: [publicPlugins.repositoryKey, publicPlugins.commit, publicPlugins.path],
                set: { unusedSince: null },
              })
              .returning({ isNew: sql<boolean>`(xmax = 0)`, state: publicPlugins.state });
            const [there] = inserted;
            if (folder?.ok !== true || !(there?.isNew || there?.state === 'dropped')) continue;
            if (!there.isNew) {
              // Its files were dropped: these are them again.
              await tx
                .update(publicPlugins)
                .set({ state: 'read', bytes: textBytesOf(folder.files) })
                .where(theFolder(key));
            }
            await keepFolder(tx, key, folder.files);
          }
        }),
      );
      return states;
    },

    async dropUnused(used, { now, before }) {
      const at = new Date(now);
      const cutOff = new Date(before);
      const listings = await dropListings(used, at, cutOff);
      const folders = await dropFolders(used, at, cutOff);
      return listings + folders + (await dropFiles());
    },

    async due(now, cutOff) {
      const { nextSyncAt, syncState, syncStartedAt } = publicPluginListings;
      return db
        .select({
          repositoryId: publicPluginListings.repositoryId,
          ref: publicPluginListings.ref,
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
