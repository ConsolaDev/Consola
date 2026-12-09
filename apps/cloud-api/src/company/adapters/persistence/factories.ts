import { and, asc, eq, sql } from 'drizzle-orm';
import type { FactoryStore } from '../../application/ports.js';
import type { Factory, FactoryFile, FactoryVersion } from '../../domain/factory.js';
import type { Database } from './database.js';
import {
  brokenConstraint,
  FOREIGN_KEY_VIOLATION,
  failedWith,
  UNIQUE_VIOLATION,
} from './sqlState.js';
import { factories, factoryFiles, factoryVersions } from './tables.js';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Executor = Database | Transaction;

/** The version a factory is made with, holding its `factory.yml` alone. */
const FIRST_VERSION = 1;

/**
 * What a write that broke one of the factory's keys means: another factory's name or alias, or a
 * team that is not there (the only key a factory points along that can be missing). Undefined for
 * anything else, which the write throws.
 */
function brokenKey(error: unknown): 'name-taken' | 'alias-taken' | 'team-not-found' | undefined {
  if (failedWith(error, UNIQUE_VIOLATION)) {
    const constraint = brokenConstraint(error);
    if (constraint === 'factory_name_unique') return 'name-taken';
    if (constraint === 'factory_alias_unique') return 'alias-taken';
    return undefined;
  }
  return failedWith(error, FOREIGN_KEY_VIOLATION) ? 'team-not-found' : undefined;
}

/**
 * What a save writes on the factory's row: its latest version, and its names and its team when it
 * changes them.
 */
type SavedRow = Partial<Pick<typeof factories.$inferInsert, 'name' | 'alias' | 'teamId'>> & {
  latestVersion: number;
};

type Insertable = { workspaceId: string; factoryId: string; version: number };

/** A version's row and its files' rows. */
async function insertVersion(
  tx: Transaction,
  { workspaceId, factoryId, version }: Insertable,
  files: readonly FactoryFile[],
  personId: string,
): Promise<void> {
  await tx.insert(factoryVersions).values({ workspaceId, factoryId, version, savedBy: personId });
  if (files.length === 0) return;
  await tx
    .insert(factoryFiles)
    .values(files.map(({ path, content }) => ({ workspaceId, factoryId, version, path, content })));
}

const inFactory = (workspaceId: string, factoryId: string) =>
  and(eq(factories.workspaceId, workspaceId), eq(factories.factoryId, factoryId));

const inVersion = (workspaceId: string, factoryId: string, version: number) =>
  and(
    eq(factoryVersions.workspaceId, workspaceId),
    eq(factoryVersions.factoryId, factoryId),
    eq(factoryVersions.version, version),
  );

/**
 * The workspace's factories, or just the one `factoryId` names, each with when its latest
 * version was saved: by name whatever its case.
 */
async function readFactories(
  db: Executor,
  workspaceId: string,
  factoryId?: string,
): Promise<Factory[]> {
  const rows = await db
    .select({
      id: factories.factoryId,
      name: factories.name,
      alias: factories.alias,
      teamId: factories.teamId,
      source: factories.source,
      latestVersion: factories.latestVersion,
      updatedAt: factoryVersions.savedAt,
    })
    .from(factories)
    .innerJoin(
      factoryVersions,
      and(
        eq(factoryVersions.workspaceId, factories.workspaceId),
        eq(factoryVersions.factoryId, factories.factoryId),
        eq(factoryVersions.version, factories.latestVersion),
      ),
    )
    .where(
      factoryId === undefined
        ? eq(factories.workspaceId, workspaceId)
        : inFactory(workspaceId, factoryId),
    )
    .orderBy(sql`lower(${factories.name})`, asc(factories.factoryId));
  return rows.map(({ source, updatedAt, ...row }) => ({
    ...row,
    source: { kind: source },
    updatedAt: updatedAt.toISOString(),
  }));
}

/** One version of a factory, with its files by path (byte order, whatever the collation), or null. */
async function readVersion(
  db: Executor,
  workspaceId: string,
  factoryId: string,
  version: number,
): Promise<FactoryVersion | null> {
  const [saved] = await db
    .select({ savedAt: factoryVersions.savedAt, savedBy: factoryVersions.savedBy })
    .from(factoryVersions)
    .where(inVersion(workspaceId, factoryId, version));
  if (!saved) return null;
  const files = await db
    .select({ path: factoryFiles.path, content: factoryFiles.content })
    .from(factoryFiles)
    .where(
      and(
        eq(factoryFiles.workspaceId, workspaceId),
        eq(factoryFiles.factoryId, factoryId),
        eq(factoryFiles.version, version),
      ),
    )
    .orderBy(sql`${factoryFiles.path} collate "C"`);
  return {
    factoryId,
    version,
    savedAt: saved.savedAt.toISOString(),
    savedBy: saved.savedBy,
    files,
  };
}

/** The workspace's factories and their files' versions on the app's database. */
export function createFactoryStore(db: Database): FactoryStore {
  return {
    list(workspaceId) {
      return readFactories(db, workspaceId);
    },

    async get(workspaceId, factoryId) {
      return (await readFactories(db, workspaceId, factoryId))[0] ?? null;
    },

    async workspaceOf(factoryId) {
      const [row] = await db
        .select({ workspaceId: factories.workspaceId })
        .from(factories)
        .where(eq(factories.factoryId, factoryId))
        .limit(1);
      return row?.workspaceId ?? null;
    },

    async create(workspaceId, { name, alias, teamId, personId, files }) {
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(factories)
            .values({ workspaceId, teamId, name, alias, latestVersion: FIRST_VERSION })
            .returning({ id: factories.factoryId });
          if (!row) throw new Error('the new factory was not returned');
          const version = { workspaceId, factoryId: row.id, version: FIRST_VERSION };
          await insertVersion(tx, version, files, personId);
          const [made] = await readFactories(tx, workspaceId, row.id);
          if (!made) throw new Error('the new factory was not read back');
          return made;
        });
      } catch (error) {
        const broken = brokenKey(error);
        if (broken !== undefined) return broken;
        throw error;
      }
    },

    async move(workspaceId, factoryId, teamId) {
      try {
        return await db.transaction(async (tx) => {
          // Checked by the factory's foreign key to its team, which holds the team's row (`for key
          // share`) until the transaction ends: a delete of that team in between waits for it,
          // then finds the team owns a factory; one made first leaves no team to move to.
          const moved = await tx
            .update(factories)
            .set({ teamId })
            .where(inFactory(workspaceId, factoryId))
            .returning({ id: factories.factoryId });
          if (moved.length === 0) return 'not-found' as const;
          const [factory] = await readFactories(tx, workspaceId, factoryId);
          return factory ?? ('not-found' as const);
        });
      } catch (error) {
        // The only key a move can break is the one to its team: the factory's own stay.
        if (failedWith(error, FOREIGN_KEY_VIOLATION)) return 'team-not-found';
        throw error;
      }
    },

    version(workspaceId, factoryId, version) {
      return readVersion(db, workspaceId, factoryId, version);
    },

    async save(workspaceId, factoryId, { baseVersion, files, personId, identity, teamId }) {
      const set: SavedRow = { latestVersion: baseVersion + 1 };
      if (identity !== undefined) {
        set.name = identity.name;
        set.alias = identity.alias;
      }
      if (teamId !== undefined) set.teamId = teamId;
      try {
        return await db.transaction(async (tx) => {
          const version = baseVersion + 1;
          // The compare-and-set: of two saves from one version, the second finds it moved. The
          // names and the team change in the same statement, so a name or alias another factory
          // has, or a team that is gone, saves nothing.
          const moved = await tx
            .update(factories)
            .set(set)
            .where(and(inFactory(workspaceId, factoryId), eq(factories.latestVersion, baseVersion)))
            .returning({ id: factories.factoryId });
          if (moved.length === 0) {
            const [factory] = await tx
              .select({ latestVersion: factories.latestVersion })
              .from(factories)
              .where(inFactory(workspaceId, factoryId));
            return factory
              ? { kind: 'moved' as const, latestVersion: factory.latestVersion }
              : { kind: 'not-found' as const };
          }
          await insertVersion(tx, { workspaceId, factoryId, version }, files, personId);
          const saved = await readVersion(tx, workspaceId, factoryId, version);
          if (!saved) throw new Error('the saved version was not read back');
          return { kind: 'saved' as const, version: saved };
        });
      } catch (error) {
        const broken = brokenKey(error);
        if (broken !== undefined) return { kind: broken };
        throw error;
      }
    },
  };
}
