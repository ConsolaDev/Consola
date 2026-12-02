import { createHash } from 'node:crypto';
import type { Marketplace, Plugin, PluginFiles, PluginProblem } from '@consola/factory-spec';
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type {
  CatalogStore,
  CatalogUse,
  PublicContent,
  StoredContent,
  SyncedEntry,
} from '../../application/ports.js';
import { isReadAsAnyone } from '../../application/publicReads.js';
import { catalogKeyText, contentKeyText } from '../../domain/catalog.js';
import type {
  CatalogEntry,
  CatalogKey,
  CatalogListing,
  ContentKey,
  SyncState,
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
type EntryRow = typeof publicPluginEntries.$inferSelect;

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

/** A failed write, named by its SQLSTATE alone: the database's own words quote the files' texts. */
async function quietly<T>(what: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    let code: unknown = null;
    for (let current = error, depth = 0; current instanceof Error && depth < 5; depth++) {
      code = (current as { code?: unknown }).code ?? code;
      current = current.cause;
    }
    throw new Error(`${what} failed${typeof code === 'string' ? ` (${code})` : ''}.`);
  }
}

const refKeyOf = (ref: string | null) => ref ?? '';

const theListing = (key: CatalogKey) =>
  and(
    eq(publicPluginListings.repositoryId, key.repositoryId),
    eq(publicPluginListings.refKey, refKeyOf(key.ref)),
  );

const theFolder = (key: ContentKey) =>
  and(
    eq(publicPlugins.repositoryKey, key.repository.toLowerCase()),
    eq(publicPlugins.commit, key.commit),
    eq(publicPlugins.path, key.path),
  );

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

function entryRow(key: CatalogKey, name: string, entry: SyncedEntry) {
  const base = {
    repositoryId: key.repositoryId,
    refKey: refKeyOf(key.ref),
    name,
    state: entry.state,
  };
  if (entry.state === 'ready') {
    return {
      ...base,
      repository: entry.repository,
      repositoryKey: entry.repository.toLowerCase(),
      commit: entry.commit,
      path: entry.path,
      digest: entry.digest,
      problem: null,
      summary: JSON.stringify(entry.summary),
    };
  }
  return {
    ...base,
    repository: entry.folder?.repository ?? null,
    repositoryKey: entry.folder?.repository.toLowerCase() ?? null,
    commit: entry.commit,
    path: entry.folder?.path ?? null,
    digest: null,
    problem: entry.problem,
    summary: null,
  };
}

async function insertInBatches<T>(rows: readonly T[], insert: (batch: T[]) => Promise<unknown>) {
  for (let at = 0; at < rows.length; at += ROWS_PER_INSERT) {
    await insert(rows.slice(at, at + ROWS_PER_INSERT));
  }
}

/** Keeps one folder's files, each text once by its bytes' digest, in `tx`. */
async function keepFolder(
  tx: Transaction,
  key: ContentKey,
  files: PluginFiles,
): Promise<void> {
  const repositoryKey = key.repository.toLowerCase();
  const texts = files.texts.map(({ path, content }) => ({
    path,
    content,
    sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
    bytes: Buffer.byteLength(content, 'utf8'),
  }));
  const distinct = new Map(texts.map((text) => [text.sha256, text]));
  await insertInBatches([...distinct.values()], (batch) =>
    tx
      .insert(publicPluginFiles)
      .values(batch.map(({ sha256, content, bytes }) => ({ sha256, content, bytes })))
      .onConflictDoNothing(),
  );
  const paths = [
    ...texts.map(({ path, sha256 }) => ({ filePath: path, sha256 })),
    ...files.binaries.map((path) => ({ filePath: path, sha256: null })),
  ];
  await insertInBatches(paths, (batch) =>
    tx.insert(publicPluginFilePaths).values(
      batch.map((each) => ({ repositoryKey, commit: key.commit, path: key.path, ...each })),
    ),
  );
}

/** A filter on many folders' keys, as `(repository_key, commit, path)` triples. */
function anyOf(keys: readonly ContentKey[]): SQL | undefined {
  return or(...keys.map((key) => theFolder(key)));
}

/** The public plugin catalog's tables, every workspace's. */
export function createCatalogStore(db: Database): CatalogStore {
  async function entriesOf(keys: readonly CatalogKey[]): Promise<EntryRow[]> {
    if (keys.length === 0) return [];
    return db
      .select()
      .from(publicPluginEntries)
      .where(
        or(
          ...keys.map((key) =>
            and(
              eq(publicPluginEntries.repositoryId, key.repositoryId),
              eq(publicPluginEntries.refKey, refKeyOf(key.ref)),
            ),
          ),
        ),
      )
      .orderBy(asc(publicPluginEntries.name));
  }

  async function listings(keys: readonly CatalogKey[]): Promise<CatalogListing[]> {
    if (keys.length === 0) return [];
    const rows = await db
      .select()
      .from(publicPluginListings)
      .where(or(...keys.map(theListing)));
    const entries = await entriesOf(rows.map((row) => ({ repositoryId: row.repositoryId, ref: row.ref })));
    return rows.map((row) =>
      listingOf(
        row,
        entries.filter(
          (entry) => entry.repositoryId === row.repositoryId && entry.refKey === row.refKey,
        ),
      ),
    );
  }

  return {
    async listing(key) {
      const [found] = await listings([key]);
      return found ?? null;
    },

    listings,

    async createListing(key, listing, proof) {
      if (!isReadAsAnyone(proof)) throw new Error(NOT_READ_AS_ANYONE);
      await quietly('Keeping a public listing', () =>
        db
          .insert(publicPluginListings)
          .values({
            repositoryId: key.repositoryId,
            refKey: refKeyOf(key.ref),
            ref: key.ref,
            repository: listing.repository,
            commit: listing.commit,
            readAt: new Date(listing.readAt),
            marketplace: JSON.stringify(listing.marketplace),
            problems: JSON.stringify(listing.problems),
            syncState: listing.sync.state,
            syncProblem: listing.sync.problem,
            syncedAt: null,
            syncedCommit: null,
            nextSyncAt: null,
            syncStartedAt: null,
          })
          .onConflictDoNothing(),
      );
    },

    async startSync(key, { now, cutOff, notSince }) {
      const free = or(
        sql`${publicPluginListings.syncState} <> 'syncing'`,
        isNull(publicPluginListings.syncStartedAt),
        lte(publicPluginListings.syncStartedAt, new Date(cutOff)),
      );
      const quiet =
        notSince === undefined
          ? undefined
          : or(
              isNull(publicPluginListings.syncStartedAt),
              lte(publicPluginListings.syncStartedAt, new Date(notSince)),
            );
      const started = await db
        .update(publicPluginListings)
        .set({ syncState: 'syncing', syncStartedAt: new Date(now), nextSyncAt: null })
        .where(and(theListing(key), free, quiet))
        .returning({ repositoryId: publicPluginListings.repositoryId });
      if (started.length > 0) return 'started';
      const [there] = await db
        .select({ repositoryId: publicPluginListings.repositoryId })
        .from(publicPluginListings)
        .where(theListing(key));
      return there ? 'busy' : 'missing';
    },

    async saveSync(key, synced, proof) {
      if (proof !== null && !isReadAsAnyone(proof)) throw new Error(NOT_READ_AS_ANYONE);
      return quietly('Saving a public listing’s sync', () =>
        db.transaction(async (tx) => {
          const list =
            proof === null
              ? {}
              : {
                  repository: synced.repository,
                  commit: synced.commit,
                  readAt: new Date(synced.readAt),
                  marketplace: JSON.stringify(synced.marketplace),
                  problems: JSON.stringify(synced.problems),
                };
          const saved = await tx
            .update(publicPluginListings)
            .set({
              ...list,
              syncState: 'ok',
              syncProblem: null,
              syncedAt: new Date(synced.syncedAt),
              syncedCommit: synced.commit,
              nextSyncAt: new Date(synced.nextSyncAt),
            })
            .where(theListing(key))
            .returning({ repositoryId: publicPluginListings.repositoryId });
          if (saved.length === 0) return 'missing' as const;
          await tx
            .delete(publicPluginEntries)
            .where(
              and(
                eq(publicPluginEntries.repositoryId, key.repositoryId),
                eq(publicPluginEntries.refKey, refKeyOf(key.ref)),
              ),
            );
          const rows = Object.entries(synced.entries).map(([name, entry]) =>
            entryRow(key, name, entry),
          );
          await insertInBatches(rows, (batch) => tx.insert(publicPluginEntries).values(batch));
          return 'saved' as const;
        }),
      );
    },

    async saveSyncFailed(key, { problem, nextSyncAt }) {
      await db
        .update(publicPluginListings)
        .set({ syncState: 'failed', syncProblem: problem, nextSyncAt: new Date(nextSyncAt) })
        .where(theListing(key));
    },

    async summaries(key, names) {
      if (names.length === 0) return new Map();
      const rows = await db
        .select({ name: publicPluginEntries.name, summary: publicPluginEntries.summary })
        .from(publicPluginEntries)
        .where(
          and(
            eq(publicPluginEntries.repositoryId, key.repositoryId),
            eq(publicPluginEntries.refKey, refKeyOf(key.ref)),
            eq(publicPluginEntries.state, 'ready'),
            inArray(publicPluginEntries.name, [...names]),
          ),
        );
      return new Map(
        rows.flatMap(({ name, summary }) =>
          summary === null ? [] : [[name, parsed<Plugin>(summary, 'plugin')] as const],
        ),
      );
    },

    async files(key) {
      const [folder] = await db.select({ state: publicPlugins.state }).from(publicPlugins).where(theFolder(key));
      if (folder?.state !== 'read') return null;
      const rows = await db
        .select({
          filePath: publicPluginFilePaths.filePath,
          sha256: publicPluginFilePaths.sha256,
          content: publicPluginFiles.content,
        })
        .from(publicPluginFilePaths)
        .leftJoin(publicPluginFiles, eq(publicPluginFiles.sha256, publicPluginFilePaths.sha256))
        .where(
          and(
            eq(publicPluginFilePaths.repositoryKey, key.repository.toLowerCase()),
            eq(publicPluginFilePaths.commit, key.commit),
            eq(publicPluginFilePaths.path, key.path),
          ),
        )
        .orderBy(asc(publicPluginFilePaths.filePath));
      const texts: Array<{ path: string; content: string }> = [];
      const binaries: string[] = [];
      for (const row of rows) {
        if (row.sha256 === null || row.content === null) binaries.push(row.filePath);
        else texts.push({ path: row.filePath, content: row.content });
      }
      return { texts, binaries };
    },

    async contentsKnown(keys) {
      const known = new Map<string, StoredContent>();
      for (let at = 0; at < keys.length; at += KEYS_PER_LOOKUP) {
        const batch = keys.slice(at, at + KEYS_PER_LOOKUP);
        const rows = await db.select().from(publicPlugins).where(anyOf(batch));
        for (const row of rows) {
          known.set(
            contentKeyText({ repository: row.repositoryKey, commit: row.commit, path: row.path }),
            row.state === 'read' && row.digest !== null
              ? { state: 'read', digest: row.digest }
              : { state: 'refused', problem: row.problem ?? '' },
          );
        }
      }
      return known;
    },

    async keepContent(content: PublicContent) {
      // Whatever its type says, only an answer the catalog's reads with no credential made.
      if (!isReadAsAnyone(content.read)) throw new Error(NOT_READ_AS_ANYONE);
      const { read, repository, commit, paths } = content;
      const readAt = new Date(content.readAt);
      await quietly('Keeping public plugins', () =>
        db.transaction(async (tx) => {
          for (const [index, path] of paths.entries()) {
            const key = { repository, commit, path };
            const folder = read.kind === 'read' ? read.folders[index] : undefined;
            const kept =
              folder?.ok === true
                ? { state: 'read', problem: null, digest: folder.digest }
                : {
                    state: 'refused',
                    problem:
                      read.kind === 'too-large'
                        ? read.message
                        : (folder?.ok === false ? folder.message : 'It was not read.'),
                    digest: null,
                  };
            const inserted = await tx
              .insert(publicPlugins)
              .values({
                repositoryKey: repository.toLowerCase(),
                commit,
                path,
                repository,
                readAt,
                ...kept,
              })
              .onConflictDoNothing()
              .returning({ path: publicPlugins.path });
            if (inserted.length > 0 && folder?.ok === true) await keepFolder(tx, key, folder.files);
          }
        }),
      );
    },

    async dropUnused(used: CatalogUse, { now, before }) {
      const at = new Date(now);
      const cutOff = new Date(before);
      let dropped = 0;

      // Listings: those a workspace added.
      const listed = new Set(used.listings.map(catalogKeyText));
      const listingRows = await db
        .select({
          repositoryId: publicPluginListings.repositoryId,
          ref: publicPluginListings.ref,
          unusedSince: publicPluginListings.unusedSince,
        })
        .from(publicPluginListings);
      for (const row of listingRows) {
        const key = { repositoryId: row.repositoryId, ref: row.ref };
        const inUse = listed.has(catalogKeyText(key));
        if (inUse && row.unusedSince !== null) {
          await db.update(publicPluginListings).set({ unusedSince: null }).where(theListing(key));
        } else if (!inUse && row.unusedSince === null) {
          await db.update(publicPluginListings).set({ unusedSince: at }).where(theListing(key));
        } else if (!inUse && row.unusedSince !== null && row.unusedSince <= cutOff) {
          dropped += (
            await db
              .delete(publicPluginListings)
              .where(theListing(key))
              .returning({ repositoryId: publicPluginListings.repositoryId })
          ).length;
        }
      }

      // Folders: those a listing's entry or a workspace leads to.
      const referenced = new Set(used.contents.map(contentKeyText));
      const entryRows = await db
        .select({
          repositoryKey: publicPluginEntries.repositoryKey,
          commit: publicPluginEntries.commit,
          path: publicPluginEntries.path,
        })
        .from(publicPluginEntries);
      for (const row of entryRows) {
        if (row.repositoryKey === null || row.commit === null || row.path === null) continue;
        referenced.add(
          contentKeyText({ repository: row.repositoryKey, commit: row.commit, path: row.path }),
        );
      }
      const folderRows = await db
        .select({
          repositoryKey: publicPlugins.repositoryKey,
          commit: publicPlugins.commit,
          path: publicPlugins.path,
          unusedSince: publicPlugins.unusedSince,
        })
        .from(publicPlugins);
      const mark: ContentKey[] = [];
      const unmark: ContentKey[] = [];
      const drop: ContentKey[] = [];
      for (const row of folderRows) {
        const key = { repository: row.repositoryKey, commit: row.commit, path: row.path };
        const inUse = referenced.has(contentKeyText(key));
        if (inUse && row.unusedSince !== null) unmark.push(key);
        else if (!inUse && row.unusedSince === null) mark.push(key);
        else if (!inUse && row.unusedSince !== null && row.unusedSince <= cutOff) drop.push(key);
      }
      for (let index = 0; index < unmark.length; index += DROP_BATCH) {
        await db
          .update(publicPlugins)
          .set({ unusedSince: null })
          .where(anyOf(unmark.slice(index, index + DROP_BATCH)));
      }
      for (let index = 0; index < mark.length; index += DROP_BATCH) {
        await db
          .update(publicPlugins)
          .set({ unusedSince: at })
          .where(anyOf(mark.slice(index, index + DROP_BATCH)));
      }
      for (let index = 0; index < drop.length; index += DROP_BATCH) {
        dropped += (
          await db
            .delete(publicPlugins)
            .where(anyOf(drop.slice(index, index + DROP_BATCH)))
            .returning({ path: publicPlugins.path })
        ).length;
      }

      // Files: those no folder holds any more.
      for (;;) {
        const gone = await db.execute(sql`
          delete from ${publicPluginFiles} where ${publicPluginFiles.sha256} in (
            select ${publicPluginFiles.sha256} from ${publicPluginFiles}
            where not exists (
              select 1 from ${publicPluginFilePaths}
              where ${publicPluginFilePaths.sha256} = ${publicPluginFiles.sha256}
            )
            limit ${DROP_BATCH}
          )
          returning ${publicPluginFiles.sha256}`);
        const count = Array.isArray(gone) ? gone.length : ((gone as { rows?: unknown[] }).rows?.length ?? 0);
        dropped += count;
        if (count < DROP_BATCH) break;
      }
      return dropped;
    },

    async due(now, cutOff, limit) {
      const rows = await db
        .select({ repositoryId: publicPluginListings.repositoryId, ref: publicPluginListings.ref })
        .from(publicPluginListings)
        .where(
          and(
            or(
              isNull(publicPluginListings.nextSyncAt),
              lte(publicPluginListings.nextSyncAt, new Date(now)),
            ),
            or(
              sql`${publicPluginListings.syncState} <> 'syncing'`,
              isNull(publicPluginListings.syncStartedAt),
              lte(publicPluginListings.syncStartedAt, new Date(cutOff)),
            ),
          ),
        )
        .orderBy(sql`${publicPluginListings.nextSyncAt} asc nulls first`)
        .limit(limit);
      return rows.map((row) => ({ repositoryId: row.repositoryId, ref: row.ref }));
    },
  };
}
