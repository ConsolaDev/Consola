import type { Marketplace, Plugin, PluginFiles, PluginProblem } from '@consola/factory-spec';
import { and, asc, eq } from 'drizzle-orm';
import type { InstallWithFiles, PluginStore } from '../../application/pluginPorts.js';
import type {
  LatestOfPlugin,
  MarketplaceReadNow,
  PluginInstall,
  StoredMarketplace,
} from '../../domain/plugins.js';
import type { Database, Transaction } from './database.js';
import { pluginFiles, pluginInstalls, pluginMarketplaces } from './pluginTables.js';
import { FOREIGN_KEY_VIOLATION, UNIQUE_VIOLATION, failedWith } from './sqlState.js';

type MarketplaceRow = typeof pluginMarketplaces.$inferSelect;
type InstallRow = typeof pluginInstalls.$inferSelect;

/** Postgres takes 65,535 values in a statement; a file is four. */
const FILES_PER_INSERT = 1000;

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

const marketplaceOf = (row: MarketplaceRow): StoredMarketplace => ({
  workspaceId: row.workspaceId,
  marketplaceId: row.marketplaceId,
  repository: row.repository,
  repositoryId: row.repositoryId,
  ref: row.ref,
  private: row.private,
  commit: row.commit,
  readAt: row.readAt.toISOString(),
  marketplace: parsed<Marketplace>(row.marketplace, 'marketplace'),
  problems: parsed<PluginProblem[]>(row.problems, "marketplace's problems"),
  latest: parsed<Record<string, LatestOfPlugin>>(row.latest, "marketplace's latest"),
  addedBy: row.addedBy,
  addedAt: row.addedAt.toISOString(),
});

const readRow = (read: Omit<MarketplaceReadNow, 'repository' | 'repositoryId'>) => ({
  private: read.private,
  commit: read.commit,
  readAt: new Date(read.readAt),
  marketplace: JSON.stringify(read.marketplace),
  problems: JSON.stringify(read.problems),
  latest: JSON.stringify(read.latest),
});

const named = (repository: string) => ({ repository, repositoryKey: repository.toLowerCase() });

const installOf = (row: InstallRow): PluginInstall => ({
  workspaceId: row.workspaceId,
  installId: row.installId,
  marketplaceId: row.marketplaceId,
  name: row.name,
  repository: row.repository,
  commit: row.commit,
  path: row.path,
  digest: row.digest,
  plugin: parsed<Plugin>(row.plugin, 'plugin'),
  installedBy: row.installedBy,
  installedAt: row.installedAt.toISOString(),
});

const installRow = (install: PluginInstall): typeof pluginInstalls.$inferInsert => ({
  workspaceId: install.workspaceId,
  installId: install.installId,
  marketplaceId: install.marketplaceId,
  name: install.name,
  repository: install.repository,
  commit: install.commit,
  path: install.path,
  digest: install.digest,
  plugin: JSON.stringify(install.plugin),
  installedBy: install.installedBy,
  installedAt: new Date(install.installedAt),
});

async function writeFiles(tx: Transaction, { install, files }: InstallWithFiles) {
  const { workspaceId, installId } = install;
  const rows: Array<typeof pluginFiles.$inferInsert> = [
    ...files.texts.map(({ path, content }) => ({ workspaceId, installId, path, content })),
    ...files.binaries.map((path) => ({ workspaceId, installId, path, content: null })),
  ];
  for (let at = 0; at < rows.length; at += FILES_PER_INSERT) {
    await tx.insert(pluginFiles).values(rows.slice(at, at + FILES_PER_INSERT));
  }
}

/** Adds the install and its files, unless its marketplace has the plugin installed already. */
async function addInstall(tx: Transaction, added: InstallWithFiles): Promise<boolean> {
  const inserted = await tx
    .insert(pluginInstalls)
    .values(installRow(added.install))
    .onConflictDoNothing({
      target: [pluginInstalls.workspaceId, pluginInstalls.marketplaceId, pluginInstalls.name],
    })
    .returning({ installId: pluginInstalls.installId });
  if (inserted.length === 0) return false;
  await writeFiles(tx, added);
  return true;
}

function filesFrom(rows: ReadonlyArray<{ path: string; content: string | null }>): PluginFiles {
  const texts: Array<{ path: string; content: string }> = [];
  const binaries: string[] = [];
  for (const { path, content } of rows) {
    if (content === null) binaries.push(path);
    else texts.push({ path, content });
  }
  return { texts, binaries };
}

const theMarketplace = (workspaceId: string, marketplaceId: string) =>
  and(
    eq(pluginMarketplaces.workspaceId, workspaceId),
    eq(pluginMarketplaces.marketplaceId, marketplaceId),
  );

const theInstall = (workspaceId: string, installId: string) =>
  and(eq(pluginInstalls.workspaceId, workspaceId), eq(pluginInstalls.installId, installId));

/** What was approved is not what is there any more: the transaction is rolled back. */
class Changed extends Error {}

/** Locks the marketplace as it was approved at, so nothing of it changes while it is installed from. */
async function holdMarketplace(tx: Transaction, install: PluginInstall, commit: string) {
  const [held] = await tx
    .select({ commit: pluginMarketplaces.commit })
    .from(pluginMarketplaces)
    .where(theMarketplace(install.workspaceId, install.marketplaceId))
    .for('share');
  if (held?.commit !== commit) throw new Changed();
}

/** The marketplaces a workspace added and the plugins installed for it, with their files. */
export function createPluginStore(db: Database): PluginStore {
  /** One transaction that writes all of it or, when what was approved changed, nothing. */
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

  return {
    async marketplaces(workspaceId) {
      const rows = await db
        .select()
        .from(pluginMarketplaces)
        .where(eq(pluginMarketplaces.workspaceId, workspaceId))
        .orderBy(asc(pluginMarketplaces.addedAt), asc(pluginMarketplaces.marketplaceId));
      return rows.map(marketplaceOf);
    },

    async insertMarketplace(marketplace) {
      const inserted = await quietly('Adding a marketplace', () =>
        db
          .insert(pluginMarketplaces)
          .values({
            workspaceId: marketplace.workspaceId,
            marketplaceId: marketplace.marketplaceId,
            ...named(marketplace.repository),
            repositoryId: marketplace.repositoryId,
            ref: marketplace.ref,
            ...readRow(marketplace),
            addedBy: marketplace.addedBy,
            addedAt: new Date(marketplace.addedAt),
          })
          .onConflictDoNothing({
            target: [pluginMarketplaces.workspaceId, pluginMarketplaces.repositoryKey],
          })
          .returning({ marketplaceId: pluginMarketplaces.marketplaceId }),
      );
      return inserted.length > 0 ? 'inserted' : 'exists';
    },

    async saveMarketplaceRead(workspaceId, marketplaceId, read) {
      const save = (values: Partial<typeof pluginMarketplaces.$inferInsert>) =>
        quietly('Saving what a marketplace held', () =>
          db
            .update(pluginMarketplaces)
            .set(values)
            .where(theMarketplace(workspaceId, marketplaceId))
            .returning({ marketplaceId: pluginMarketplaces.marketplaceId }),
        );
      let saved: Array<{ marketplaceId: string }>;
      try {
        saved = await save({ ...readRow(read), ...named(read.repository) });
      } catch (error) {
        // Renamed to a repository the workspace added under its new name already.
        if (!(error instanceof QuietFailure) || error.code !== UNIQUE_VIOLATION) throw error;
        saved = await save(readRow(read));
      }
      return saved.length > 0 ? 'saved' : 'not_found';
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

    async insertInstalls(plugin, needed, marketplaceCommit) {
      return writing('Installing a plugin', async (tx) => {
        await holdMarketplace(tx, plugin.install, marketplaceCommit);
        if (!(await addInstall(tx, plugin))) return 'already_installed';
        for (const each of needed) if (!(await addInstall(tx, each))) throw new Changed();
        return 'inserted';
      });
    },

    async replaceInstall(plugin, needed, { from, marketplaceCommit }) {
      const { workspaceId, installId, marketplaceId, name, ...changed } = installRow(
        plugin.install,
      );
      return writing('Updating a plugin', async (tx) => {
        await holdMarketplace(tx, plugin.install, marketplaceCommit);
        const replaced = await tx
          .update(pluginInstalls)
          .set(changed)
          .where(
            and(
              theInstall(workspaceId, installId),
              eq(pluginInstalls.marketplaceId, marketplaceId),
              eq(pluginInstalls.name, name),
              eq(pluginInstalls.commit, from),
            ),
          )
          .returning({ installId: pluginInstalls.installId });
        if (replaced.length === 0) throw new Changed();
        await tx
          .delete(pluginFiles)
          .where(
            and(eq(pluginFiles.workspaceId, workspaceId), eq(pluginFiles.installId, installId)),
          );
        await writeFiles(tx, plugin);
        for (const each of needed) if (!(await addInstall(tx, each))) throw new Changed();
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

    async filesOf(workspaceId, installId) {
      const rows = await db
        .select({ path: pluginFiles.path, content: pluginFiles.content })
        .from(pluginFiles)
        .where(and(eq(pluginFiles.workspaceId, workspaceId), eq(pluginFiles.installId, installId)))
        .orderBy(asc(pluginFiles.path));
      return filesFrom(rows);
    },

    async allFiles(workspaceId) {
      const rows = await db
        .select()
        .from(pluginFiles)
        .where(eq(pluginFiles.workspaceId, workspaceId))
        .orderBy(asc(pluginFiles.installId), asc(pluginFiles.path));
      const byInstall = new Map<string, typeof rows>();
      for (const row of rows) {
        const kept = byInstall.get(row.installId);
        if (kept) kept.push(row);
        else byInstall.set(row.installId, [row]);
      }
      return new Map([...byInstall].map(([installId, files]) => [installId, filesFrom(files)]));
    },
  };
}
