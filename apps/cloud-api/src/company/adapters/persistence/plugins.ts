import type {
  Marketplace,
  MarketplaceEntry,
  Plugin,
  PluginFiles,
  PluginProblem,
} from '@consola/factory-spec';
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { contentKeyOf } from '../../application/pluginPorts.js';
import type {
  KeptMarketplace,
  PluginStore,
  PrivateKey,
  StoredContent,
  SyncedEntry,
} from '../../application/pluginPorts.js';
import type {
  ContentHome,
  ContentKey,
  EntryState,
  Listing,
  PluginInstall,
  SyncState,
} from '../../domain/plugins.js';
import type { Database, Transaction } from './database.js';
import {
  pluginContentFiles,
  pluginContents,
  pluginEntries,
  pluginInstalls,
  pluginListings,
  pluginMarketplaces,
} from './pluginTables.js';
import { FOREIGN_KEY_VIOLATION, UNIQUE_VIOLATION, failedWith } from './sqlState.js';

type MarketplaceRow = typeof pluginMarketplaces.$inferSelect;
type ListingRow = typeof pluginListings.$inferSelect;
type EntryRow = typeof pluginEntries.$inferSelect;
type InstallRow = typeof pluginInstalls.$inferSelect;

/** Postgres takes 65,535 values in a statement: rows go in a few hundred at a time. */
const ROWS_PER_INSERT = 500;
/** How many folders one lookup asks for. */
const KEYS_PER_LOOKUP = 200;

/** JSON this store wrote. Anything else is a row nothing here wrote, and an error, not a guess. */
function parsed<T>(json: string, what: string): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    // The parser's own words quote the text.
    throw new Error(`A stored ${what} does not read.`);
  }
}

/** A failed write, named by its SQLSTATE alone. */
class QuietFailure extends Error {
  constructor(
    what: string,
    readonly code: string | null,
  ) {
    super(`${what} failed${code === null ? '' : ` (${code})`}.`);
  }
}

/**
 * The failure of a write that carries files or what was read of them. The database's own error
 * quotes every value of its statement, the files' texts included, so none of it is passed on.
 */
function quiet(what: string, error: unknown): QuietFailure {
  if (error instanceof QuietFailure) return error;
  const codes = [UNIQUE_VIOLATION, FOREIGN_KEY_VIOLATION];
  return new QuietFailure(what, codes.find((code) => failedWith(error, code)) ?? null);
}

async function quietly<T>(what: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    throw quiet(what, error);
  }
}

async function insertInBatches<T>(rows: readonly T[], insert: (batch: T[]) => Promise<unknown>) {
  for (let at = 0; at < rows.length; at += ROWS_PER_INSERT) {
    await insert(rows.slice(at, at + ROWS_PER_INSERT));
  }
}

function entryOf(row: EntryRow): EntryState {
  if (row.state === 'ready' && row.repository && row.commit && row.path !== null && row.digest) {
    return {
      state: 'ready',
      home: (row.home ?? 'private') as ContentHome,
      repository: row.repository,
      commit: row.commit,
      path: row.path,
      digest: row.digest,
    };
  }
  return { state: 'refused', problem: row.problem ?? '', commit: row.commit };
}

function listingOf(row: ListingRow, entries: readonly EntryRow[]): Listing {
  return {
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

const marketplaceOf = (row: MarketplaceRow) => ({
  workspaceId: row.workspaceId,
  marketplaceId: row.marketplaceId,
  repository: row.repository,
  repositoryId: row.repositoryId,
  ref: row.ref,
  private: row.private,
  addedBy: row.addedBy,
  addedAt: row.addedAt.toISOString(),
});

const installOf = (row: InstallRow): PluginInstall => ({
  workspaceId: row.workspaceId,
  installId: row.installId,
  marketplaceId: row.marketplaceId,
  name: row.name,
  home: row.home as ContentHome,
  repository: row.repository,
  commit: row.commit,
  path: row.path,
  digest: row.digest,
  entry: parsed<MarketplaceEntry>(row.entry, 'entry'),
  plugin: parsed<Plugin>(row.plugin, 'plugin'),
  installedBy: row.installedBy,
  installedAt: row.installedAt.toISOString(),
});

const installRow = (install: PluginInstall): typeof pluginInstalls.$inferInsert => ({
  workspaceId: install.workspaceId,
  installId: install.installId,
  marketplaceId: install.marketplaceId,
  name: install.name,
  home: install.home,
  repository: install.repository,
  repositoryKey: install.repository.toLowerCase(),
  commit: install.commit,
  path: install.path,
  digest: install.digest,
  entry: JSON.stringify(install.entry),
  plugin: JSON.stringify(install.plugin),
  installedBy: install.installedBy,
  installedAt: new Date(install.installedAt),
});

function entryRow(key: PrivateKey, name: string, entry: SyncedEntry) {
  const base = { ...key, name, state: entry.state };
  if (entry.state === 'ready') {
    return {
      ...base,
      home: entry.home,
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
    home: entry.folder ? 'private' : null,
    repository: entry.folder?.repository ?? null,
    repositoryKey: entry.folder?.repository.toLowerCase() ?? null,
    commit: entry.commit,
    path: entry.folder?.path ?? null,
    digest: null,
    problem: entry.problem,
    summary: null,
  };
}

const theMarketplace = (workspaceId: string, marketplaceId: string) =>
  and(
    eq(pluginMarketplaces.workspaceId, workspaceId),
    eq(pluginMarketplaces.marketplaceId, marketplaceId),
  );

const theListing = (key: PrivateKey) =>
  and(
    eq(pluginListings.workspaceId, key.workspaceId),
    eq(pluginListings.marketplaceId, key.marketplaceId),
  );

const theInstall = (workspaceId: string, installId: string) =>
  and(eq(pluginInstalls.workspaceId, workspaceId), eq(pluginInstalls.installId, installId));

const theContent = (workspaceId: string, key: ContentKey) =>
  and(
    eq(pluginContents.workspaceId, workspaceId),
    eq(pluginContents.repositoryKey, key.repository.toLowerCase()),
    eq(pluginContents.commit, key.commit),
    eq(pluginContents.path, key.path),
  );

function anyContentOf(workspaceId: string, keys: readonly ContentKey[]): SQL | undefined {
  return or(...keys.map((key) => theContent(workspaceId, key)));
}

/** What was approved is not what is there any more: the transaction is rolled back. */
class Changed extends Error {}

/** Holds a private listing at the commit it was approved at, so it does not move meanwhile. */
async function holdListing(tx: Transaction, at: { key: PrivateKey; commit: string } | null) {
  if (at === null) return;
  const [held] = await tx
    .select({ commit: pluginListings.commit })
    .from(pluginListings)
    .where(theListing(at.key))
    .for('share');
  if (held?.commit !== at.commit) throw new Changed();
}

async function addInstall(tx: Transaction, install: PluginInstall): Promise<boolean> {
  const inserted = await tx
    .insert(pluginInstalls)
    .values(installRow(install))
    .onConflictDoNothing({
      target: [pluginInstalls.workspaceId, pluginInstalls.marketplaceId, pluginInstalls.name],
    })
    .returning({ installId: pluginInstalls.installId });
  return inserted.length > 0;
}

/** What a workspace keeps of its plugins: its marketplaces, its installs and its private listings. */
export function createPluginStore(db: Database): PluginStore {
  async function writing<T extends string>(
    what: string,
    write: (tx: Transaction) => Promise<T>,
  ): Promise<T | 'changed'> {
    try {
      return await db.transaction(write);
    } catch (error) {
      if (error instanceof Changed) return 'changed';
      throw quiet(what, error);
    }
  }

  async function listingsOf(workspaceId: string, marketplaceIds: readonly string[]) {
    if (marketplaceIds.length === 0) return new Map<string, Listing>();
    const ids = [...marketplaceIds];
    const [rows, entries] = await Promise.all([
      db
        .select()
        .from(pluginListings)
        .where(
          and(
            eq(pluginListings.workspaceId, workspaceId),
            inArray(pluginListings.marketplaceId, ids),
          ),
        ),
      db
        .select()
        .from(pluginEntries)
        .where(
          and(
            eq(pluginEntries.workspaceId, workspaceId),
            inArray(pluginEntries.marketplaceId, ids),
          ),
        )
        .orderBy(asc(pluginEntries.name)),
    ]);
    return new Map(
      rows.map((row) => [
        row.marketplaceId,
        listingOf(
          row,
          entries.filter((entry) => entry.marketplaceId === row.marketplaceId),
        ),
      ]),
    );
  }

  return {
    async marketplaces(workspaceId) {
      const rows = await db
        .select()
        .from(pluginMarketplaces)
        .where(eq(pluginMarketplaces.workspaceId, workspaceId))
        .orderBy(asc(pluginMarketplaces.addedAt), asc(pluginMarketplaces.marketplaceId));
      const listings = await listingsOf(
        workspaceId,
        rows.filter((row) => row.private).map((row) => row.marketplaceId),
      );
      return rows.map(
        (row): KeptMarketplace => ({
          ...marketplaceOf(row),
          listing: listings.get(row.marketplaceId) ?? null,
        }),
      );
    },

    async insertMarketplace(added, privateListing) {
      return quietly('Adding a marketplace', () =>
        db.transaction(async (tx) => {
          const inserted = await tx
            .insert(pluginMarketplaces)
            .values({
              workspaceId: added.workspaceId,
              marketplaceId: added.marketplaceId,
              repository: added.repository,
              repositoryKey: added.repository.toLowerCase(),
              repositoryId: added.repositoryId,
              ref: added.ref,
              refKey: added.ref ?? '',
              private: added.private,
              addedBy: added.addedBy,
              addedAt: new Date(added.addedAt),
            })
            .onConflictDoNothing({
              target: [pluginMarketplaces.workspaceId, pluginMarketplaces.repositoryKey],
            })
            .returning({ marketplaceId: pluginMarketplaces.marketplaceId });
          if (inserted.length === 0) return 'exists' as const;
          if (added.private && privateListing) {
            await tx.insert(pluginListings).values({
              workspaceId: added.workspaceId,
              marketplaceId: added.marketplaceId,
              commit: privateListing.commit,
              readAt: new Date(privateListing.readAt),
              marketplace: JSON.stringify(privateListing.marketplace),
              problems: JSON.stringify(privateListing.problems),
              syncState: privateListing.sync.state,
              syncProblem: privateListing.sync.problem,
            });
          }
          return 'inserted' as const;
        }),
      );
    },

    async removeMarketplace(workspaceId, marketplaceId) {
      try {
        const removed = await db
          .delete(pluginMarketplaces)
          .where(theMarketplace(workspaceId, marketplaceId))
          .returning({ marketplaceId: pluginMarketplaces.marketplaceId });
        return removed.length > 0 ? 'removed' : 'not_found';
      } catch (error) {
        // An install of it, one made this moment included, holds it.
        if (failedWith(error, FOREIGN_KEY_VIOLATION)) return 'in_use';
        throw error;
      }
    },

    async installs(workspaceId) {
      const rows = await db
        .select()
        .from(pluginInstalls)
        .where(eq(pluginInstalls.workspaceId, workspaceId))
        .orderBy(asc(pluginInstalls.name), asc(pluginInstalls.installId));
      return rows.map(installOf);
    },

    async insertInstalls(installs, privateListing) {
      const [first, ...needed] = installs;
      if (!first) return 'inserted';
      return writing('Installing a plugin', async (tx) => {
        await holdListing(tx, privateListing);
        if (!(await addInstall(tx, first))) return 'already_installed';
        for (const each of needed) if (!(await addInstall(tx, each))) throw new Changed();
        return 'inserted';
      });
    },

    async replaceInstall(updated, added, { fromCommit, privateListing }) {
      const { workspaceId, installId, marketplaceId, name, ...changed } = installRow(updated);
      return writing('Updating a plugin', async (tx) => {
        await holdListing(tx, privateListing);
        const replaced = await tx
          .update(pluginInstalls)
          .set(changed)
          .where(
            and(
              theInstall(workspaceId, installId),
              eq(pluginInstalls.marketplaceId, marketplaceId),
              eq(pluginInstalls.name, name),
              eq(pluginInstalls.commit, fromCommit),
            ),
          )
          .returning({ installId: pluginInstalls.installId });
        if (replaced.length === 0) throw new Changed();
        for (const each of added) if (!(await addInstall(tx, each))) throw new Changed();
        return 'replaced';
      });
    },

    async removeInstall(workspaceId, installId) {
      const removed = await db
        .delete(pluginInstalls)
        .where(theInstall(workspaceId, installId))
        .returning({ installId: pluginInstalls.installId });
      return removed.length > 0 ? 'removed' : 'not_found';
    },

    async privateSummaries(key, names) {
      if (names.length === 0) return new Map();
      const rows = await db
        .select({ name: pluginEntries.name, summary: pluginEntries.summary })
        .from(pluginEntries)
        .where(
          and(
            eq(pluginEntries.workspaceId, key.workspaceId),
            eq(pluginEntries.marketplaceId, key.marketplaceId),
            eq(pluginEntries.state, 'ready'),
            inArray(pluginEntries.name, [...names]),
          ),
        );
      return new Map(
        rows.flatMap(({ name, summary }) =>
          summary === null ? [] : [[name, parsed<Plugin>(summary, 'plugin')] as const],
        ),
      );
    },

    async privateFiles(workspaceId, key) {
      const [content] = await db
        .select({ state: pluginContents.state })
        .from(pluginContents)
        .where(theContent(workspaceId, key));
      if (content?.state !== 'read') return null;
      const rows = await db
        .select({ filePath: pluginContentFiles.filePath, content: pluginContentFiles.content })
        .from(pluginContentFiles)
        .where(
          and(
            eq(pluginContentFiles.workspaceId, workspaceId),
            eq(pluginContentFiles.repositoryKey, key.repository.toLowerCase()),
            eq(pluginContentFiles.commit, key.commit),
            eq(pluginContentFiles.path, key.path),
          ),
        )
        .orderBy(asc(pluginContentFiles.filePath));
      const texts: Array<{ path: string; content: string }> = [];
      const binaries: string[] = [];
      for (const row of rows) {
        if (row.content === null) binaries.push(row.filePath);
        else texts.push({ path: row.filePath, content: row.content });
      }
      return { texts, binaries };
    },

    async privateListing(key) {
      const [row] = await db
        .select()
        .from(pluginMarketplaces)
        .where(theMarketplace(key.workspaceId, key.marketplaceId));
      if (!row?.private) return null;
      const listing = (await listingsOf(key.workspaceId, [key.marketplaceId])).get(
        key.marketplaceId,
      );
      if (!listing) return null;
      return { repository: row.repository, repositoryId: row.repositoryId, ref: row.ref, listing };
    },

    async startSync(key, { now, cutOff }) {
      const started = await db
        .update(pluginListings)
        .set({ syncState: 'syncing', syncStartedAt: new Date(now), nextSyncAt: null })
        .where(
          and(
            theListing(key),
            or(
              sql`${pluginListings.syncState} <> 'syncing'`,
              isNull(pluginListings.syncStartedAt),
              lte(pluginListings.syncStartedAt, new Date(cutOff)),
            ),
          ),
        )
        .returning({ marketplaceId: pluginListings.marketplaceId });
      if (started.length > 0) return 'started';
      const [there] = await db
        .select({ marketplaceId: pluginListings.marketplaceId })
        .from(pluginListings)
        .where(theListing(key));
      return there ? 'busy' : 'missing';
    },

    async saveSync(key, synced) {
      return quietly('Saving a marketplace’s sync', () =>
        db.transaction(async (tx) => {
          const saved = await tx
            .update(pluginListings)
            .set({
              commit: synced.commit,
              readAt: new Date(synced.readAt),
              marketplace: JSON.stringify(synced.marketplace),
              problems: JSON.stringify(synced.problems),
              syncState: 'ok',
              syncProblem: null,
              syncedAt: new Date(synced.syncedAt),
              syncedCommit: synced.commit,
              nextSyncAt: new Date(synced.nextSyncAt),
            })
            .where(theListing(key))
            .returning({ marketplaceId: pluginListings.marketplaceId });
          if (saved.length === 0) return 'missing' as const;
          await tx
            .update(pluginMarketplaces)
            .set({ repository: synced.repository })
            .where(theMarketplace(key.workspaceId, key.marketplaceId));
          await tx
            .delete(pluginEntries)
            .where(
              and(
                eq(pluginEntries.workspaceId, key.workspaceId),
                eq(pluginEntries.marketplaceId, key.marketplaceId),
              ),
            );
          const rows = Object.entries(synced.entries).map(([name, entry]) =>
            entryRow(key, name, entry),
          );
          await insertInBatches(rows, (batch) => tx.insert(pluginEntries).values(batch));
          return 'saved' as const;
        }),
      );
    },

    async saveSyncFailed(key, { problem, nextSyncAt }) {
      await db
        .update(pluginListings)
        .set({ syncState: 'failed', syncProblem: problem, nextSyncAt: new Date(nextSyncAt) })
        .where(theListing(key));
    },

    async contentsKnown(workspaceId, keys) {
      const known = new Map<string, StoredContent>();
      for (let at = 0; at < keys.length; at += KEYS_PER_LOOKUP) {
        const batch = keys.slice(at, at + KEYS_PER_LOOKUP);
        const rows = await db.select().from(pluginContents).where(anyContentOf(workspaceId, batch));
        for (const row of rows) {
          known.set(
            contentKeyOf({ repository: row.repositoryKey, commit: row.commit, path: row.path }),
            row.state === 'read' && row.digest !== null
              ? { state: 'read', digest: row.digest }
              : { state: 'refused', problem: row.problem ?? '' },
          );
        }
      }
      return known;
    },

    async keepContent(workspaceId, content) {
      const { read, repository, commit, paths } = content;
      const readAt = new Date(content.readAt);
      const repositoryKey = repository.toLowerCase();
      await quietly('Keeping private plugins', () =>
        db.transaction(async (tx) => {
          for (const [index, path] of paths.entries()) {
            const folder = read.kind === 'read' ? read.folders[index] : undefined;
            const kept =
              folder?.ok === true
                ? { state: 'read', problem: null, digest: folder.digest }
                : {
                    state: 'refused',
                    problem:
                      read.kind === 'too-large'
                        ? read.message
                        : folder?.ok === false
                          ? folder.message
                          : 'It was not read.',
                    digest: null,
                  };
            const inserted = await tx
              .insert(pluginContents)
              .values({ workspaceId, repositoryKey, commit, path, repository, readAt, ...kept })
              .onConflictDoNothing()
              .returning({ path: pluginContents.path });
            if (inserted.length === 0 || folder?.ok !== true) continue;
            const rows = [
              ...folder.files.texts.map((file) => ({ filePath: file.path, content: file.content })),
              ...folder.files.binaries.map((filePath) => ({ filePath, content: null })),
            ].map((file) => ({ workspaceId, repositoryKey, commit, path, ...file }));
            await insertInBatches(rows, (batch) => tx.insert(pluginContentFiles).values(batch));
          }
        }),
      );
    },

    async dropUnused(workspaceId) {
      const gone = await db.execute(sql`
        delete from ${pluginContents} as content
        where content.workspace_id = ${workspaceId}
          and not exists (
            select 1 from ${pluginEntries} as entry
            where entry.workspace_id = content.workspace_id
              and entry.home = 'private'
              and entry.repository_key = content.repository_key
              and entry.commit = content.commit
              and entry.path = content.path
          )
          and not exists (
            select 1 from ${pluginInstalls} as install
            where install.workspace_id = content.workspace_id
              and install.home = 'private'
              and install.repository_key = content.repository_key
              and install.commit = content.commit
              and install.path = content.path
          )
        returning content.path`);
      return Array.isArray(gone) ? gone.length : ((gone as { rows?: unknown[] }).rows?.length ?? 0);
    },

    async due(now, cutOff, limit) {
      const rows = await db
        .select({
          workspaceId: pluginListings.workspaceId,
          marketplaceId: pluginListings.marketplaceId,
        })
        .from(pluginListings)
        .where(
          and(
            or(isNull(pluginListings.nextSyncAt), lte(pluginListings.nextSyncAt, new Date(now))),
            or(
              sql`${pluginListings.syncState} <> 'syncing'`,
              isNull(pluginListings.syncStartedAt),
              lte(pluginListings.syncStartedAt, new Date(cutOff)),
            ),
          ),
        )
        .orderBy(sql`${pluginListings.nextSyncAt} asc nulls first`)
        .limit(limit);
      return rows;
    },

    async privateMarketplacesOf(workspaceId, repositoryId) {
      return db
        .select({ marketplaceId: pluginMarketplaces.marketplaceId, ref: pluginMarketplaces.ref })
        .from(pluginMarketplaces)
        .where(
          and(
            eq(pluginMarketplaces.workspaceId, workspaceId),
            eq(pluginMarketplaces.repositoryId, repositoryId),
            eq(pluginMarketplaces.private, true),
          ),
        );
    },
  };
}

/**
 * What the workspaces use of the public plugin catalog, by its keys alone: the public
 * marketplaces they added, and the public folders their installs and their private marketplaces'
 * entries are of. The ring hands it to the catalog, which drops what nobody uses; it is the
 * catalog's `CatalogUsers`, structurally, and imports nothing of the catalog.
 */
export function createPluginCatalogUse(db: Database) {
  return {
    async listingsInUse(): Promise<Array<{ repositoryId: number; ref: string | null }>> {
      return db
        .selectDistinct({ repositoryId: pluginMarketplaces.repositoryId, ref: pluginMarketplaces.ref })
        .from(pluginMarketplaces)
        .where(eq(pluginMarketplaces.private, false));
    },
    async contentsInUse(): Promise<ContentKey[]> {
      const [installs, entries] = await Promise.all([
        db
          .selectDistinct({
            repository: pluginInstalls.repositoryKey,
            commit: pluginInstalls.commit,
            path: pluginInstalls.path,
          })
          .from(pluginInstalls)
          .where(eq(pluginInstalls.home, 'public')),
        db
          .selectDistinct({
            repository: pluginEntries.repositoryKey,
            commit: pluginEntries.commit,
            path: pluginEntries.path,
          })
          .from(pluginEntries)
          .where(eq(pluginEntries.home, 'public')),
      ]);
      return [
        ...installs,
        ...entries.flatMap((each) =>
          each.repository !== null && each.commit !== null && each.path !== null
            ? [{ repository: each.repository, commit: each.commit, path: each.path }]
            : [],
        ),
      ];
    },
  };
}
