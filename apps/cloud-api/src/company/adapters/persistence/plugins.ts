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
  count,
  getTableColumns,
  eq,
  inArray,
  isNull,
  lte,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { keptOf, leftOutWords, noRoomWords, withoutRoom } from '../../../shared/pluginRoom.js';
import type { Naming } from '../../../shared/pluginRoom.js';
import { folderKey } from '../../../shared/pluginSync.js';
import type {
  FolderHome,
  FolderState,
  RowFacts,
  SyncState,
  WrittenRow,
} from '../../../shared/pluginSync.js';
import type {
  KeptSource,
  NewSource,
  PluginStore,
  PrivateKey,
  PrivateList,
} from '../../application/pluginPorts.js';
import type {
  ContentKey,
  EntryState,
  Listing,
  OwnContentKey,
  ApprovedInstall,
  InstalledMax,
  InstallFacts,
  PluginInstall,
  ReadyEntry,
} from '../../domain/plugins.js';
import { sourceKindOf } from '../../domain/plugins.js';
import type { Database, Transaction } from './database.js';
import {
  pluginContentFiles,
  pluginContents,
  pluginEntries,
  pluginInstalls,
  pluginListings,
  pluginMarketplaces,
  pluginTexts,
} from './pluginTables.js';
import { FOREIGN_KEY_VIOLATION, UNIQUE_VIOLATION, failedWith } from './sqlState.js';

type MarketplaceRow = typeof pluginMarketplaces.$inferSelect;
type ListingRow = typeof pluginListings.$inferSelect;
type InstallRow = typeof pluginInstalls.$inferSelect;

/** Postgres takes 65,535 values in a statement: rows go in a few hundred at a time. */
const ROWS_PER_INSERT = 500;
/** How many folders one lookup asks for. */
const KEYS_PER_LOOKUP = 200;
/** How many unused folders, with their files, one transaction drops. */
const DROP_BATCH = 100;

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

async function inBatches<T>(
  items: readonly T[],
  size: number,
  each: (batch: T[]) => Promise<unknown>,
) {
  for (let at = 0; at < items.length; at += size) await each(items.slice(at, at + size));
}

/** What a listing's page and syncs read of an entry: never the plugin's whole summary. */
const entryColumns = {
  sourceId: pluginEntries.sourceId,
  name: pluginEntries.name,
  state: pluginEntries.state,
  home: pluginEntries.home,
  repository: pluginEntries.repository,
  commit: pluginEntries.commit,
  path: pluginEntries.path,
  digest: pluginEntries.digest,
  bytes: pluginEntries.bytes,
  problem: pluginEntries.problem,
  checkedAt: pluginEntries.checkedAt,
};
type EntryRow = Pick<typeof pluginEntries.$inferSelect, keyof typeof entryColumns>;

const homeOf = (home: string | null): FolderHome => (home === 'public' ? 'public' : 'private');

/** What a row says of its entry: nothing, when GitHub did not answer for it. */
function entryOf(row: EntryRow): EntryState | null {
  if (row.state === 'unread') return null;
  if (row.state === 'ready' && row.repository && row.commit && row.path !== null && row.digest) {
    return {
      state: 'ready',
      home: homeOf(row.home),
      repository: row.repository,
      commit: row.commit,
      path: row.path,
      digest: row.digest,
      // Whoever reads it asks, of a public one.
      isOffered: true,
    };
  }
  return { state: 'refused', problem: row.problem ?? '', commit: row.commit };
}

function listingOf(row: ListingRow, entries: readonly EntryRow[]): Listing {
  const marketplace = parsed<Marketplace>(row.marketplace, 'marketplace');
  return {
    commit: row.commit,
    readAt: row.readAt.toISOString(),
    marketplace,
    pluginCount: marketplace.plugins.length,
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
    access: { installationId: row.installationId, lost: row.accessLost },
  };
}

const marketplaceOf = (row: MarketplaceRow) => ({
  workspaceId: row.workspaceId,
  sourceId: row.sourceId,
  repository: row.repository,
  repositoryId: row.repositoryId,
  ref: row.ref,
  path: row.path,
  private: row.private,
  addedBy: row.addedBy,
  addedAt: row.addedAt.toISOString(),
  checkedAt: row.checkedAt?.toISOString() ?? null,
});

const { entry: _entry, plugin: _plugin, ...installColumns } = getTableColumns(pluginInstalls);

const installOf = (row: Omit<InstallRow, 'entry' | 'plugin'>): PluginInstall => ({
  workspaceId: row.workspaceId,
  installId: row.installId,
  sourceId: row.sourceId,
  name: row.name,
  home: homeOf(row.home),
  repository: row.repository,
  commit: row.commit,
  path: row.path,
  digest: row.digest,
  bytes: row.bytes,
  marketplaceRepository: row.marketplaceRepository,
  forRunDigest: row.forRunDigest,
  carried: row.carried,
  entryDigest: row.entryDigest,
  facts: parsed<InstallFacts>(row.facts, 'facts'),
  installedBy: row.installedBy,
  installedAt: row.installedAt.toISOString(),
});

const installRow = (install: ApprovedInstall): typeof pluginInstalls.$inferInsert => ({
  workspaceId: install.workspaceId,
  installId: install.installId,
  sourceId: install.sourceId,
  name: install.name,
  home: install.home,
  repository: install.repository,
  repositoryKey: install.repository.toLowerCase(),
  commit: install.commit,
  path: install.path,
  digest: install.digest,
  bytes: install.bytes,
  marketplaceRepository: install.marketplaceRepository,
  forRunDigest: install.forRunDigest,
  carried: install.carried,
  entryDigest: install.entryDigest,
  facts: JSON.stringify(install.facts),
  entry: JSON.stringify(install.entry),
  plugin: JSON.stringify(install.plugin),
  installedBy: install.installedBy,
  installedAt: new Date(install.installedAt),
});

/** The columns a list is kept in. */
const listColumns = (list: PrivateList) => ({
  commit: list.commit,
  readAt: new Date(list.readAt),
  marketplace: JSON.stringify(list.marketplace),
  problems: JSON.stringify(list.problems),
  installationId: list.installationId,
  accessLost: false,
});

function entryRow(key: PrivateKey, name: string, row: WrittenRow<Plugin>, checkedAt: Date) {
  return {
    ...key,
    name,
    state: row.state,
    home: row.folder?.home ?? null,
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

const theMarketplace = (key: PrivateKey) =>
  and(
    eq(pluginMarketplaces.workspaceId, key.workspaceId),
    eq(pluginMarketplaces.sourceId, key.sourceId),
  );

const theListing = (key: PrivateKey) =>
  and(eq(pluginListings.workspaceId, key.workspaceId), eq(pluginListings.sourceId, key.sourceId));

const itsEntries = (key: PrivateKey) =>
  and(eq(pluginEntries.workspaceId, key.workspaceId), eq(pluginEntries.sourceId, key.sourceId));

/** The listing, while the sync that started at `startedAt` is the one that runs. */
const itsSync = (key: PrivateKey, startedAt: string) =>
  and(
    theListing(key),
    eq(pluginListings.syncState, 'syncing'),
    eq(pluginListings.syncStartedAt, new Date(startedAt)),
  );

const theInstall = (workspaceId: string, installId: string) =>
  and(eq(pluginInstalls.workspaceId, workspaceId), eq(pluginInstalls.installId, installId));

const theContent = (key: PrivateKey, content: OwnContentKey) =>
  and(
    eq(pluginContents.workspaceId, key.workspaceId),
    eq(pluginContents.sourceId, key.sourceId),
    eq(pluginContents.commit, content.commit),
    eq(pluginContents.path, content.path),
  );

const anyContentOf = (key: PrivateKey, contents: readonly OwnContentKey[]): SQL | undefined =>
  or(...contents.map((content) => theContent(key, content)));

const textBytesOf = (files: PluginFiles): number =>
  files.texts.reduce((total, file) => total + Buffer.byteLength(file.content, 'utf8'), 0);

const ownKey = ({ commit, path }: OwnContentKey) => `${commit} ${path}`;

/** What was approved is not what is there any more: the transaction is rolled back. */
class Changed extends Error {}

/** The workspace would have more than it may: the transaction is rolled back. */
class Full extends Error {}

/**
 * The advisory lock a workspace's plugins are counted under, in a key space of its own (the accounts'
 * invitations have others): held until the transaction ends, so what is counted stays so until what
 * is added is seen. Always taken first, so two never wait for each other.
 */
const WORKSPACE_PLUGINS_LOCK = 268_001;

const holdWorkspace = (tx: Transaction, workspaceId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(${sql.raw(String(WORKSPACE_PLUGINS_LOCK))}, hashtext(${workspaceId}))`,
  );

/**
 * Holds a marketplace until the transaction ends, so nothing else changes its listing, its files or
 * its installs meanwhile, and each statement after it sees what is there. Whether it is there.
 */
async function hold(tx: Transaction, key: PrivateKey): Promise<boolean> {
  const [held] = await tx
    .select({ sourceId: pluginMarketplaces.sourceId })
    .from(pluginMarketplaces)
    .where(theMarketplace(key))
    .for('update');
  return held !== undefined;
}

/** Which of these private folders are stored, each with its digest. */
async function storedOf(
  tx: Transaction,
  key: PrivateKey,
  contents: readonly OwnContentKey[],
): Promise<Map<string, string | null>> {
  const stored = new Map<string, string | null>();
  await inBatches(contents, KEYS_PER_LOOKUP, async (batch) => {
    const rows = await tx
      .select({
        commit: pluginContents.commit,
        path: pluginContents.path,
        digest: pluginContents.digest,
      })
      .from(pluginContents)
      .where(anyContentOf(key, batch));
    for (const row of rows) stored.set(ownKey(row), row.digest);
  });
  return stored;
}

/**
 * Throws, and so writes nothing, once the workspace, held, has more plugins than it may, or they
 * hold more together.
 */
async function holdRoom(tx: Transaction, workspaceId: string, most: InstalledMax): Promise<void> {
  const total = (of: SQL) => sql<number>`coalesce(sum(${of}), 0)`.mapWith(Number);
  const [held] = await tx
    .select({
      installs: count(),
      carried: total(sql`${pluginInstalls.carried}`),
      read: total(
        sql`octet_length(${pluginInstalls.plugin}) + octet_length(${pluginInstalls.entry})`,
      ),
    })
    .from(pluginInstalls)
    .where(eq(pluginInstalls.workspaceId, workspaceId));
  if (!held) return;
  if (held.installs > most.installs || held.carried > most.carried || held.read > most.read) {
    throw new Full();
  }
}

/** Throws once an install that what is written relies on is there no more, the workspace held. */
async function holdRelied(
  tx: Transaction,
  workspaceId: string,
  relies: readonly string[],
): Promise<void> {
  if (relies.length === 0) return;
  const [found] = await tx
    .select({ installs: count() })
    .from(pluginInstalls)
    .where(
      and(
        eq(pluginInstalls.workspaceId, workspaceId),
        inArray(pluginInstalls.installId, [...relies]),
      ),
    );
  if (found?.installs !== relies.length) throw new Changed();
}

/** Holds a private marketplace while its list is of the commit approved and what is new is stored. */
async function holdApproved(
  tx: Transaction,
  at: { key: PrivateKey; commit: string } | null,
  installs: readonly PluginInstall[],
): Promise<void> {
  if (at === null) return;
  if (!(await hold(tx, at.key))) throw new Changed();
  const [listing] = await tx
    .select({ commit: pluginListings.commit, lost: pluginListings.accessLost })
    .from(pluginListings)
    .where(theListing(at.key));
  if (listing?.commit !== at.commit || listing.lost) throw new Changed();
  const own = installs.filter((each) => each.home === 'private');
  const stored = await storedOf(tx, at.key, own);
  // The very files that were shown: the same folder, with the same digest.
  if (!own.every((each) => stored.get(ownKey(each)) === each.digest)) throw new Changed();
}

/** What each entry and install of a workspace names, by the marketplace it is of. */
type WorkspaceNaming = Naming & { sourceId: string; name: string | null };

/** A folder's key in a workspace: a marketplace's own, or the catalog's, whoever names that. */
const namedKey = (sourceId: string, folder: { home: FolderHome } & ContentKey): string =>
  folder.home === 'private' ? `own ${sourceId} ${ownKey(folder)}` : `public ${folderKey(folder)}`;

/**
 * Everything a workspace's private marketplaces' entries and all its installs name, for the rule
 * (`keptOf`): a ready entry and an install keep their folder, a refused entry does not.
 */
async function namingsOf(
  db: Pick<Database, 'select'>,
  workspaceId: string,
): Promise<WorkspaceNaming[]> {
  const entries = await db
    .select(entryColumns)
    .from(pluginEntries)
    .where(eq(pluginEntries.workspaceId, workspaceId));
  const installs = await db
    .select({
      sourceId: pluginInstalls.sourceId,
      home: pluginInstalls.home,
      repository: pluginInstalls.repository,
      commit: pluginInstalls.commit,
      path: pluginInstalls.path,
      bytes: pluginInstalls.bytes,
    })
    .from(pluginInstalls)
    .where(eq(pluginInstalls.workspaceId, workspaceId));
  return [
    ...entries.flatMap((row): WorkspaceNaming[] => {
      const { sourceId, name, repository, commit, path } = row;
      if (repository === null || commit === null || path === null) return [];
      const key = namedKey(sourceId, { home: homeOf(row.home), repository, commit, path });
      return [{ sourceId, name, key, bytes: row.bytes ?? 0, keeps: row.state === 'ready' }];
    }),
    ...installs.map(({ sourceId, home, bytes, ...content }): WorkspaceNaming => {
      const key = namedKey(sourceId, { home: homeOf(home), ...content });
      return { sourceId, name: null, key, bytes, keeps: true };
    }),
  ];
}

/** After an install of it went or moved: what nothing keeps now goes at once, its marketplace held. */
async function dropFilesOf(
  tx: Transaction,
  install: { workspaceId: string; sourceId: string; home: string } & OwnContentKey,
): Promise<void> {
  if (install.home !== 'private') return;
  const namings = await namingsOf(tx, install.workspaceId);
  const its = `own ${install.sourceId} ${ownKey(install)}`;
  if (namings.some((each) => each.key === its && each.keeps)) return;
  await tx.delete(pluginContents).where(theContent(install, install));
  await dropTextsOf(tx, install);
}

/**
 * Holds a marketplace's own folders to the rule, the marketplace held: those an install or a ready
 * entry names stay; those only a refused entry names lose their files, their digest staying, so they
 * are not downloaded again; those nothing names go, once no sync found them since `before`. How many
 * went or were emptied.
 */
async function dropByRule(tx: Transaction, key: PrivateKey, before: string): Promise<number> {
  const namings = (await namingsOf(tx, key.workspaceId)).filter(
    (each) => each.sourceId === key.sourceId,
  );
  const { kept } = keptOf(namings);
  const named = new Set(namings.map((each) => each.key));
  const rows = await tx
    .select({
      commit: pluginContents.commit,
      path: pluginContents.path,
      state: pluginContents.state,
      foundAt: pluginContents.foundAt,
    })
    .from(pluginContents)
    .where(
      and(
        eq(pluginContents.workspaceId, key.workspaceId),
        eq(pluginContents.sourceId, key.sourceId),
      ),
    );
  const isOld = (foundAt: Date) => foundAt < new Date(before);
  const empty: OwnContentKey[] = [];
  const drop: OwnContentKey[] = [];
  for (const { state, foundAt, ...content } of rows) {
    const its = `own ${key.sourceId} ${ownKey(content)}`;
    if (kept.has(its)) continue;
    if (!named.has(its)) {
      if (isOld(foundAt)) drop.push(content);
    } else if (state === 'read') empty.push(content);
  }
  if (empty.length + drop.length === 0) return 0;
  await inBatches(empty, KEYS_PER_LOOKUP, async (batch) => {
    await tx
      .update(pluginContents)
      .set({ state: 'dropped', bytes: 0 })
      .where(anyContentOf(key, batch));
    await tx
      .delete(pluginContentFiles)
      .where(
        and(
          eq(pluginContentFiles.workspaceId, key.workspaceId),
          eq(pluginContentFiles.sourceId, key.sourceId),
          or(
            ...batch.map(({ commit, path }) =>
              and(eq(pluginContentFiles.commit, commit), eq(pluginContentFiles.path, path)),
            ),
          ),
        ),
      );
    await tx
      .update(pluginEntries)
      .set({ bytes: 0 })
      .where(
        and(
          itsEntries(key),
          eq(pluginEntries.state, 'refused'),
          eq(pluginEntries.home, 'private'),
          or(
            ...batch.map(({ commit, path }) =>
              and(eq(pluginEntries.commit, commit), eq(pluginEntries.path, path)),
            ),
          ),
        ),
      );
  });
  await inBatches(drop, DROP_BATCH, (batch) =>
    tx.delete(pluginContents).where(anyContentOf(key, batch)),
  );
  await dropTextsOf(tx, key);
  return empty.length + drop.length;
}

/** Drops a marketplace's texts that no folder of its holds any more, the marketplace held. */
async function dropTextsOf(tx: Transaction, key: PrivateKey): Promise<void> {
  const isHeld = tx
    .select({ one: sql`1` })
    .from(pluginContentFiles)
    .where(
      and(
        eq(pluginContentFiles.workspaceId, pluginTexts.workspaceId),
        eq(pluginContentFiles.sourceId, pluginTexts.sourceId),
        eq(pluginContentFiles.sha256, pluginTexts.sha256),
      ),
    );
  await tx
    .delete(pluginTexts)
    .where(
      and(
        eq(pluginTexts.workspaceId, key.workspaceId),
        eq(pluginTexts.sourceId, key.sourceId),
        notExists(isHeld),
      ),
    );
}

const sourceRow = ({ addedAt, checkedAt, ...source }: NewSource) => ({
  ...source,
  addedAt: new Date(addedAt),
  checkedAt: checkedAt === null ? null : new Date(checkedAt),
});

async function addInstall(tx: Transaction, install: ApprovedInstall): Promise<boolean> {
  const inserted = await tx
    .insert(pluginInstalls)
    .values(installRow(install))
    .onConflictDoNothing({
      target: [pluginInstalls.workspaceId, pluginInstalls.sourceId, pluginInstalls.name],
    })
    .returning({ installId: pluginInstalls.installId });
  return inserted.length > 0;
}

/** Private marketplaces' listings, each with its entries. */
async function listingsOf(
  tx: Transaction,
  workspaceId: string,
  sourceIds: readonly string[],
): Promise<Map<string, Listing>> {
  if (sourceIds.length === 0) return new Map();
  const ids = [...sourceIds];
  const rows = await tx
    .select()
    .from(pluginListings)
    .where(and(eq(pluginListings.workspaceId, workspaceId), inArray(pluginListings.sourceId, ids)));
  const entries = await tx
    .select(entryColumns)
    .from(pluginEntries)
    .where(and(eq(pluginEntries.workspaceId, workspaceId), inArray(pluginEntries.sourceId, ids)));
  const of = new Map<string, EntryRow[]>();
  for (const entry of entries) {
    const same = of.get(entry.sourceId);
    if (same) same.push(entry);
    else of.set(entry.sourceId, [entry]);
  }
  return new Map(rows.map((row) => [row.sourceId, listingOf(row, of.get(row.sourceId) ?? [])]));
}

/** What a workspace keeps of its plugins: its marketplaces, its installs and its private listings. */
export function createPluginStore(db: Database): PluginStore {
  /** Writes a workspace's installs, held, so no two writes of one workspace's are at once. */
  async function writing<T extends string>(
    what: string,
    workspaceId: string,
    write: (tx: Transaction) => Promise<T>,
  ): Promise<T | 'changed' | 'full'> {
    try {
      return await db.transaction(async (tx) => {
        await holdWorkspace(tx, workspaceId);
        return write(tx);
      });
    } catch (error) {
      if (error instanceof Full) return 'full';
      // Its marketplace was removed this moment: what was approved is not there any more.
      if (error instanceof Changed || failedWith(error, FOREIGN_KEY_VIOLATION)) return 'changed';
      throw quiet(what, error);
    }
  }

  /** Reads as everything was at one moment, so no two parts of it are of two syncs. */
  const atOneMoment = <T>(read: (tx: Transaction) => Promise<T>): Promise<T> =>
    db.transaction(read, { isolationLevel: 'repeatable read', accessMode: 'read only' });

  const installsOf = async (from: Pick<Database, 'select'>, workspaceId: string) => {
    const rows = await from
      .select(installColumns)
      .from(pluginInstalls)
      .where(eq(pluginInstalls.workspaceId, workspaceId))
      .orderBy(asc(pluginInstalls.name), asc(pluginInstalls.installId));
    return rows.map(installOf);
  };

  return {
    everything: (workspaceId) =>
      atOneMoment(async (tx) => {
        const rows = await tx
          .select()
          .from(pluginMarketplaces)
          .where(eq(pluginMarketplaces.workspaceId, workspaceId))
          .orderBy(asc(pluginMarketplaces.addedAt), asc(pluginMarketplaces.sourceId));
        const listings = await listingsOf(
          tx,
          workspaceId,
          rows.filter((row) => row.private).map((row) => row.sourceId),
        );
        const sources = rows.map(
          (row): KeptSource => ({
            ...marketplaceOf(row),
            listing: listings.get(row.sourceId) ?? null,
          }),
        );
        return { sources, installs: await installsOf(tx, workspaceId) };
      }),

    installs: (workspaceId) => installsOf(db, workspaceId),

    async approved(workspaceId, installId) {
      const [row] = await db
        .select()
        .from(pluginInstalls)
        .where(theInstall(workspaceId, installId));
      if (!row) return null;
      return {
        ...installOf(row),
        entry: parsed<MarketplaceEntry>(row.entry, 'entry'),
        plugin: parsed<Plugin>(row.plugin, 'plugin'),
      };
    },

    async installedPlugins(workspaceId) {
      const rows = await db
        .select({ installId: pluginInstalls.installId, plugin: pluginInstalls.plugin })
        .from(pluginInstalls)
        .where(eq(pluginInstalls.workspaceId, workspaceId));
      return new Map(
        rows.map((row) => [row.installId, parsed<Plugin>(row.plugin, 'plugin')] as const),
      );
    },

    async insertSource(added, privateList, most) {
      const { workspaceId, sourceId } = added;
      return quietly('Adding a plugin source', () =>
        db.transaction(async (tx) => {
          await holdWorkspace(tx, workspaceId);
          const held = await tx
            .select()
            .from(pluginMarketplaces)
            .where(
              and(
                eq(pluginMarketplaces.workspaceId, workspaceId),
                eq(pluginMarketplaces.private, added.private),
              ),
            );
          // By its id on GitHub, never by its name: a private one once, a link by what it names.
          const same = held.find(
            (each) =>
              each.repositoryId === added.repositoryId &&
              (added.private || (each.ref === added.ref && each.path === added.path)),
          );
          if (added.private) {
            if (same) return { kind: 'exists' as const, sourceId: same.sourceId };
            if (held.length >= most.private) return { kind: 'full' as const };
          } else {
            const used = await tx
              .selectDistinct({ sourceId: pluginInstalls.sourceId })
              .from(pluginInstalls)
              .where(eq(pluginInstalls.workspaceId, workspaceId));
            const isUsed = new Set(used.map((each) => each.sourceId));
            const since = new Date(most.unusedBefore);
            const others = held.filter(
              (each) =>
                each !== same &&
                sourceKindOf(each) === 'link' &&
                (isUsed.has(each.sourceId) || each.addedAt > since),
            );
            const isNew = !same || (!isUsed.has(same.sourceId) && same.addedAt <= since);
            if (isNew && others.length >= most.links) return { kind: 'full' as const };
          }
          if (same) {
            // Looked up again: it has its two hours from now.
            const { addedAt, checkedAt } = sourceRow(added);
            await tx
              .update(pluginMarketplaces)
              .set({
                repository: added.repository,
                addedAt,
                ...(checkedAt === null ? {} : { checkedAt }),
              })
              .where(theMarketplace({ workspaceId, sourceId: same.sourceId }));
            return { kind: 'exists' as const, sourceId: same.sourceId };
          }
          await tx.insert(pluginMarketplaces).values(sourceRow(added));
          if (added.private && privateList) {
            await tx.insert(pluginListings).values({
              workspaceId,
              sourceId,
              ...listColumns(privateList),
              syncState: 'syncing',
            });
          }
          return { kind: 'inserted' as const, sourceId };
        }),
      );
    },

    async removePrivateSource(workspaceId, sourceId) {
      try {
        // Its listing, entries and files are its own rows, and go with it.
        const removed = await db
          .delete(pluginMarketplaces)
          .where(
            and(theMarketplace({ workspaceId, sourceId }), eq(pluginMarketplaces.private, true)),
          )
          .returning({ sourceId: pluginMarketplaces.sourceId });
        return removed.length > 0 ? 'removed' : 'not_found';
      } catch (error) {
        // An install of it, one made this moment included, holds it.
        if (failedWith(error, FOREIGN_KEY_VIOLATION)) return 'in_use';
        throw error;
      }
    },

    async dropUnusedSources(before) {
      const unused = and(
        eq(pluginMarketplaces.private, false),
        lte(pluginMarketplaces.addedAt, new Date(before)),
        notExists(
          db
            .select({ one: sql`1` })
            .from(pluginInstalls)
            .where(
              and(
                eq(pluginInstalls.workspaceId, pluginMarketplaces.workspaceId),
                eq(pluginInstalls.sourceId, pluginMarketplaces.sourceId),
              ),
            ),
        ),
      );
      const rows = await db
        .select({
          workspaceId: pluginMarketplaces.workspaceId,
          sourceId: pluginMarketplaces.sourceId,
        })
        .from(pluginMarketplaces)
        .where(unused);
      let dropped = 0;
      for (const key of rows) {
        // Asked again with the workspace held: something of it may be installed this moment.
        dropped += await db.transaction(async (tx) => {
          await holdWorkspace(tx, key.workspaceId);
          const gone = await tx
            .delete(pluginMarketplaces)
            .where(and(theMarketplace(key), unused))
            .returning({ sourceId: pluginMarketplaces.sourceId });
          return gone.length;
        });
      }
      return dropped;
    },

    async insertInstalls(installs, { source, privateList, relies, most }) {
      const [first, ...needed] = installs;
      if (!first) return 'inserted';
      return writing('Installing a plugin', first.workspaceId, async (tx) => {
        await holdRelied(tx, first.workspaceId, relies);
        // A list Consola keeps has a row only once something of it is installed.
        if (source) {
          await tx.insert(pluginMarketplaces).values(sourceRow(source)).onConflictDoNothing();
        }
        await holdApproved(tx, privateList, installs);
        if (!(await addInstall(tx, first))) return 'already_installed';
        for (const each of needed) if (!(await addInstall(tx, each))) throw new Changed();
        // Counted with them in: more than it may have, and none of them is written.
        await holdRoom(tx, first.workspaceId, most);
        return 'inserted';
      });
    },

    async replaceInstall(updated, added, { fromCommit, privateList, relies, most }) {
      const { workspaceId, installId, sourceId, name, ...changed } = installRow(updated);
      return writing('Updating a plugin', workspaceId, async (tx) => {
        await holdRelied(tx, workspaceId, relies);
        await holdApproved(tx, privateList, [updated, ...added]);
        const [was] = await tx
          .select({
            workspaceId: pluginInstalls.workspaceId,
            sourceId: pluginInstalls.sourceId,
            home: pluginInstalls.home,
            commit: pluginInstalls.commit,
            path: pluginInstalls.path,
          })
          .from(pluginInstalls)
          .where(
            and(
              theInstall(workspaceId, installId),
              eq(pluginInstalls.sourceId, sourceId),
              eq(pluginInstalls.name, name),
              eq(pluginInstalls.commit, fromCommit),
            ),
          )
          .for('update');
        if (!was) throw new Changed();
        await tx.update(pluginInstalls).set(changed).where(theInstall(workspaceId, installId));
        for (const each of added) if (!(await addInstall(tx, each))) throw new Changed();
        await holdRoom(tx, workspaceId, most);
        await dropFilesOf(tx, was);
        return 'replaced';
      });
    },

    async removeInstall(workspaceId, installId, isNeeded) {
      return db.transaction(async (tx) => {
        // The workspace first, then the marketplace, as every write takes them. Its installs stay
        // as they are read here, so one that needs it cannot come meanwhile.
        await holdWorkspace(tx, workspaceId);
        const installs = await installsOf(tx, workspaceId);
        const columns = {
          workspaceId: pluginInstalls.workspaceId,
          sourceId: pluginInstalls.sourceId,
          home: pluginInstalls.home,
          commit: pluginInstalls.commit,
          path: pluginInstalls.path,
        };
        const [named] = await tx
          .select(columns)
          .from(pluginInstalls)
          .where(theInstall(workspaceId, installId));
        if (!named) return 'not_found';
        if (isNeeded(installs)) return 'needed';
        await hold(tx, named);
        const [removed] = await tx
          .delete(pluginInstalls)
          .where(theInstall(workspaceId, installId))
          .returning(columns);
        if (!removed) return 'not_found';
        await dropFilesOf(tx, removed);
        return 'removed';
      });
    },

    async privateReady(key, names, commit) {
      if (names.length === 0) return new Map();
      // One statement, so each is as one sync left it, and of the list at that very commit.
      const rows = await db
        .select({ ...entryColumns, summary: pluginEntries.summary })
        .from(pluginEntries)
        .innerJoin(
          pluginListings,
          and(
            eq(pluginListings.workspaceId, pluginEntries.workspaceId),
            eq(pluginListings.sourceId, pluginEntries.sourceId),
            eq(pluginListings.commit, commit),
          ),
        )
        .where(and(itsEntries(key), inArray(pluginEntries.name, [...names])));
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

    async privateFiles(key, content) {
      const rows = await db
        .select({
          state: pluginContents.state,
          filePath: pluginContentFiles.filePath,
          content: pluginTexts.content,
        })
        .from(pluginContents)
        .leftJoin(
          pluginContentFiles,
          and(
            eq(pluginContentFiles.workspaceId, pluginContents.workspaceId),
            eq(pluginContentFiles.sourceId, pluginContents.sourceId),
            eq(pluginContentFiles.commit, pluginContents.commit),
            eq(pluginContentFiles.path, pluginContents.path),
          ),
        )
        .leftJoin(
          pluginTexts,
          and(
            eq(pluginTexts.workspaceId, pluginContentFiles.workspaceId),
            eq(pluginTexts.sourceId, pluginContentFiles.sourceId),
            eq(pluginTexts.sha256, pluginContentFiles.sha256),
          ),
        )
        .where(and(theContent(key, content), eq(pluginContents.digest, content.digest)))
        .orderBy(asc(pluginContentFiles.filePath));
      if (rows[0]?.state !== 'read') return null;
      const texts: Array<{ path: string; content: string }> = [];
      const binaries: string[] = [];
      for (const { filePath, content: text } of rows) {
        if (filePath === null) continue;
        if (text === null) binaries.push(filePath);
        else texts.push({ path: filePath, content: text });
      }
      return { texts, binaries };
    },

    privateListing: (key) =>
      atOneMoment(async (tx) => {
        const [row] = await tx.select().from(pluginMarketplaces).where(theMarketplace(key));
        if (!row?.private) return null;
        const listings = await listingsOf(tx, key.workspaceId, [key.sourceId]);
        const listing = listings.get(key.sourceId);
        if (!listing) return null;
        const { repository, repositoryId, ref } = row;
        return { repository, repositoryId, ref, listing };
      }),

    async rows(key) {
      const rows = await db.select(entryColumns).from(pluginEntries).where(itsEntries(key));
      return new Map(
        rows.map((row): [string, RowFacts] => {
          const { repository, commit, path } = row;
          const folder =
            repository !== null && commit !== null && path !== null
              ? { home: homeOf(row.home), key: folderKey({ repository, commit, path }) }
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

    async startSync(key, { now, cutOff, notSince }) {
      const { syncState, syncStartedAt } = pluginListings;
      const startedBefore = (time: string) =>
        or(isNull(syncStartedAt), lte(syncStartedAt, new Date(time)));
      const free = or(sql`${syncState} <> 'syncing'`, startedBefore(cutOff));
      const quietSince = notSince === undefined ? undefined : startedBefore(notSince);
      const [started] = await db
        .update(pluginListings)
        .set({
          syncState: 'syncing',
          syncStartedAt: new Date(now),
          syncWanted: false,
          nextSyncAt: null,
        })
        .where(and(theListing(key), free, quietSince))
        .returning({ roundAt: pluginListings.syncRoundAt });
      if (started) {
        return { kind: 'started', startedAt: now, roundAt: started.roundAt?.toISOString() ?? null };
      }
      const [there] = await db
        .select({ sourceId: pluginListings.sourceId })
        .from(pluginListings)
        .where(theListing(key));
      return { kind: there ? 'busy' : 'missing' };
    },

    async wantSync(key) {
      await db.update(pluginListings).set({ syncWanted: true }).where(theListing(key));
    },

    async saveSync(key, startedAt, synced) {
      const { list } = synced;
      const now = new Date(synced.now);
      return quietly('Saving a marketplace’s sync', () =>
        db.transaction(async (tx) => {
          await holdWorkspace(tx, key.workspaceId);
          if (!(await hold(tx, key))) return 'superseded' as const;
          const saved = await tx
            .update(pluginListings)
            .set({
              ...listColumns(list),
              nextSyncAt: new Date(synced.nextSyncAt),
              syncState: synced.cut?.state ?? 'ok',
              syncProblem: synced.cut?.problem ?? null,
              ...(synced.cut === null ? { syncedAt: now, syncedCommit: list.commit } : {}),
              syncRoundAt: synced.isRoundOver
                ? null
                : sql`coalesce(${pluginListings.syncRoundAt}, ${pluginListings.syncStartedAt})`,
            })
            .where(itsSync(key, startedAt))
            .returning({ sourceId: pluginListings.sourceId });
          if (saved.length === 0) return 'superseded' as const;
          await tx
            .update(pluginMarketplaces)
            .set({ repository: list.repository })
            .where(theMarketplace(key));

          // What has no room is left out, or its row stays as it was.
          const namings = await namingsOf(tx, key.workspaceId);
          const isMine = (each: WorkspaceNaming) => each.sourceId === key.sourceId;
          const held = new Map(
            namings.flatMap((each) =>
              isMine(each) && each.name !== null && each.keeps ? [[each.name, each] as const] : [],
            ),
          );
          const staysNamed = new Set([...synced.unchanged, ...synced.kept]);
          const gone = new Set(synced.dropped);
          const refused = [...synced.written].flatMap(([name, row]): WorkspaceNaming[] => {
            // A private one's files go as this is saved: only the catalog's count until they do.
            if (row.state !== 'refused' || row.folder?.home !== 'public') return [];
            const { sourceId } = key;
            const at = namedKey(sourceId, row.folder);
            return [{ sourceId, name, key: at, bytes: row.bytes ?? 0, keeps: false }];
          });
          const staying = [
            ...refused,
            ...namings.flatMap((each): WorkspaceNaming[] => {
              if (!isMine(each) || each.name === null) return [each];
              if (!staysNamed.has(each.name)) return [];
              return gone.has(each.name) ? [{ ...each, bytes: 0 }] : [each];
            }),
          ];
          const mayStay = new Set(synced.mayStay);
          const oldOf = (name: string) => (mayStay.has(name) ? (held.get(name) ?? null) : null);
          const none = withoutRoom(
            [
              {
                reason: 'marketplace',
                most: synced.most.stored,
                staying: staying.filter(isMine),
              },
              { reason: 'workspace', most: synced.most.workspaceStored, staying },
            ],
            [...synced.written].flatMap(([name, row]) =>
              row.state === 'ready'
                ? [
                    {
                      name,
                      folder: { key: namedKey(key.sourceId, row.folder), bytes: row.bytes },
                      old: oldOf(name),
                    },
                  ]
                : [],
            ),
          );
          const staysFull = [...none.keys()].filter((name) => oldOf(name) !== null);
          const leftOut = leftOutWords([...synced.noRoom, ...none.keys()]);
          if (leftOut !== null) {
            const problems = [...list.problems, { path: '', message: leftOut }];
            await tx
              .update(pluginListings)
              .set({ problems: JSON.stringify(problems) })
              .where(theListing(key));
          }
          const reached = [...synced.unchanged, ...staysFull];
          const stay = [...reached, ...synced.kept];
          await tx
            .delete(pluginEntries)
            .where(
              and(
                itsEntries(key),
                stay.length > 0 ? notInArray(pluginEntries.name, stay) : undefined,
              ),
            );
          if (synced.dropped.length > 0) {
            await tx
              .update(pluginEntries)
              .set({ bytes: 0 })
              .where(and(itsEntries(key), inArray(pluginEntries.name, [...synced.dropped])));
          }
          if (reached.length > 0) {
            await tx
              .update(pluginEntries)
              .set({ checkedAt: now })
              .where(and(itsEntries(key), inArray(pluginEntries.name, reached)));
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
          const own = written.flatMap(([, row]) =>
            row.state === 'ready' && row.folder.home === 'private' ? [row.folder] : [],
          );
          const stored = await storedOf(tx, key, own);
          const rows = written
            // An entry whose folder is not stored is never served: the next sync reads it.
            .filter(
              ([, row]) =>
                row.state !== 'ready' ||
                row.folder.home === 'public' ||
                stored.has(ownKey(row.folder)),
            )
            .map(([name, row]) => entryRow(key, name, row, now));
          await inBatches(rows, ROWS_PER_INSERT, (batch) => tx.insert(pluginEntries).values(batch));
          await dropByRule(tx, key, startedAt);
          return 'saved' as const;
        }),
      );
    },

    async saveSyncStopped(key, startedAt, { state, problem, nextSyncAt, lost }) {
      await db
        .update(pluginListings)
        .set({
          syncState: state,
          syncProblem: problem,
          nextSyncAt: new Date(nextSyncAt),
          ...(lost === undefined ? {} : { accessLost: lost }),
        })
        .where(itsSync(key, startedAt));
    },

    async bytesOfOthers(key) {
      const namings = await namingsOf(db, key.workspaceId);
      return keptOf(namings.filter((each) => each.sourceId !== key.sourceId || each.name === null))
        .bytes;
    },

    async contentsKnown(key, folders, now) {
      const known = new Map<string, FolderState>();
      await inBatches(folders, KEYS_PER_LOOKUP, async (batch) => {
        const rows = await db
          .update(pluginContents)
          .set({ foundAt: new Date(now) })
          .where(anyContentOf(key, batch))
          .returning();
        const states = new Map(rows.map((row) => [ownKey(row), row]));
        for (const folder of batch) {
          const row = states.get(ownKey(folder));
          if (!row) continue;
          known.set(
            folderKey(folder),
            row.state === 'read' && row.digest !== null
              ? { state: 'read', digest: row.digest, bytes: row.bytes }
              : row.state === 'dropped'
                ? { state: 'dropped', digest: row.digest ?? '' }
                : { state: 'refused', problem: row.problem ?? '' },
          );
        }
      });
      return known;
    },

    async keepContent(key, content) {
      const { read, commit, paths } = content;
      const foundAt = new Date(content.readAt);
      return quietly('Keeping private plugins', () =>
        db.transaction(async (tx) => {
          if (!(await hold(tx, key))) return 'gone' as const;
          const states: FolderState[] = [];
          for (const [index, path] of paths.entries()) {
            const folder = read.kind === 'read' ? read.folders[index] : undefined;
            const refusal = folder?.ok === false ? folder.message : 'It was not read.';
            const state: FolderState =
              folder?.ok === true
                ? { state: 'read', digest: folder.digest, bytes: textBytesOf(folder.files) }
                : { state: 'refused', problem: read.kind === 'too-large' ? read.message : refusal };
            states.push(state);
            const inserted = await tx
              .insert(pluginContents)
              .values({
                ...key,
                commit,
                path,
                foundAt,
                state: state.state,
                problem: state.state === 'refused' ? state.problem : null,
                digest: state.state === 'read' ? state.digest : null,
                bytes: state.state === 'read' ? state.bytes : 0,
              })
              .onConflictDoUpdate({
                target: [
                  pluginContents.workspaceId,
                  pluginContents.sourceId,
                  pluginContents.commit,
                  pluginContents.path,
                ],
                set: { state: state.state, foundAt, bytes: sql`excluded.bytes` },
                // Its files were dropped: these are them again.
                setWhere: eq(pluginContents.state, 'dropped'),
              })
              .returning({ path: pluginContents.path });
            if (inserted.length === 0 || folder?.ok !== true) continue;
            const texts = folder.files.texts.map((file) => ({
              filePath: file.path,
              content: file.content,
              sha256: createHash('sha256').update(file.content, 'utf8').digest('hex'),
            }));
            const distinct = new Map(texts.map(({ sha256, content }) => [sha256, content]));
            const rows = [...distinct].map(([sha256, content]) => ({
              ...key,
              sha256,
              content,
              bytes: Buffer.byteLength(content, 'utf8'),
            }));
            // Once, whichever of its commits hold it.
            await inBatches(rows, ROWS_PER_INSERT, (batch) =>
              tx.insert(pluginTexts).values(batch).onConflictDoNothing(),
            );
            const files = [
              ...texts.map(({ filePath, sha256 }) => ({ filePath, sha256 })),
              ...folder.files.binaries.map((filePath) => ({ filePath, sha256: null })),
            ].map((file) => ({ ...key, commit, path, ...file }));
            await inBatches(files, ROWS_PER_INSERT, (batch) =>
              tx.insert(pluginContentFiles).values(batch),
            );
          }
          return states;
        }),
      );
    },

    async dropUnused(before, only) {
      const marketplaces = only
        ? [only]
        : await db
            .selectDistinct({
              workspaceId: pluginContents.workspaceId,
              sourceId: pluginContents.sourceId,
            })
            .from(pluginContents);
      let dropped = 0;
      for (const key of marketplaces) {
        // Asked with the workspace and the marketplace held: an install or a sync may use one now.
        dropped += await db.transaction(async (tx) => {
          await holdWorkspace(tx, key.workspaceId);
          return (await hold(tx, key)) ? dropByRule(tx, key, before) : 0;
        });
      }
      return dropped;
    },

    async due(now, cutOff) {
      const { nextSyncAt, syncState, syncStartedAt, syncWanted } = pluginListings;
      return db
        .select({
          workspaceId: pluginListings.workspaceId,
          sourceId: pluginListings.sourceId,
        })
        .from(pluginListings)
        .where(
          and(
            or(isNull(nextSyncAt), lte(nextSyncAt, new Date(now)), eq(syncWanted, true)),
            or(
              sql`${syncState} <> 'syncing'`,
              isNull(syncStartedAt),
              lte(syncStartedAt, new Date(cutOff)),
            ),
          ),
        )
        .orderBy(sql`${nextSyncAt} asc nulls first`);
    },

    async privateSourcesOf(workspaceId, repositoryId) {
      return db
        .select({ sourceId: pluginMarketplaces.sourceId, ref: pluginMarketplaces.ref })
        .from(pluginMarketplaces)
        .where(
          and(
            eq(pluginMarketplaces.workspaceId, workspaceId),
            repositoryId === undefined
              ? undefined
              : eq(pluginMarketplaces.repositoryId, repositoryId),
            eq(pluginMarketplaces.private, true),
          ),
        );
    },
  };
}

/**
 * What the workspaces use of the public plugin catalog, by its keys alone: the public sources they
 * hold, with the name each had, the plugins installed of them, and the public folders their installs
 * and their private sources' entries are of. The ring hands it to the catalog, which drops what
 * nobody uses; it is the catalog's `CatalogUsers`, structurally, and imports nothing of the catalog.
 */
export function createPluginCatalogUse(db: Database) {
  type PublicKey = { repositoryId: number; ref: string | null; path: string };
  return {
    async listingsInUse(): Promise<
      Array<PublicKey & { repository: string; isInstalled: boolean }>
    > {
      const { repositoryId, ref, path, repository, workspaceId, sourceId } = pluginMarketplaces;
      const rows = await db
        .select({
          ...{ repositoryId, ref, path },
          // Two workspaces may hold one under two names, before and after a rename.
          repository: sql<string>`max(${repository})`,
          isInstalled: sql<boolean>`count(${pluginInstalls.installId}) > 0`,
        })
        .from(pluginMarketplaces)
        .leftJoin(
          pluginInstalls,
          and(eq(pluginInstalls.workspaceId, workspaceId), eq(pluginInstalls.sourceId, sourceId)),
        )
        .where(eq(pluginMarketplaces.private, false))
        .groupBy(repositoryId, ref, path);
      return rows;
    },
    async installedEntries({ repositoryId, ref, path }: PublicKey): Promise<string[]> {
      const rows = await db
        .selectDistinct({ name: pluginInstalls.name })
        .from(pluginInstalls)
        .innerJoin(
          pluginMarketplaces,
          and(
            eq(pluginMarketplaces.workspaceId, pluginInstalls.workspaceId),
            eq(pluginMarketplaces.sourceId, pluginInstalls.sourceId),
          ),
        )
        .where(
          and(
            eq(pluginMarketplaces.private, false),
            eq(pluginMarketplaces.repositoryId, repositoryId),
            ref === null ? isNull(pluginMarketplaces.ref) : eq(pluginMarketplaces.ref, ref),
            eq(pluginMarketplaces.path, path),
          ),
        );
      return rows.map(({ name }) => name);
    },
    async contentsInUse(): Promise<ContentKey[]> {
      const installs = await db
        .selectDistinct({
          repository: pluginInstalls.repositoryKey,
          commit: pluginInstalls.commit,
          path: pluginInstalls.path,
        })
        .from(pluginInstalls)
        .where(eq(pluginInstalls.home, 'public'));
      const entries = await db
        .selectDistinct({
          repository: pluginEntries.repositoryKey,
          commit: pluginEntries.commit,
          path: pluginEntries.path,
        })
        .from(pluginEntries)
        // A refused entry keeps no files.
        .where(and(eq(pluginEntries.home, 'public'), eq(pluginEntries.state, 'ready')));
      return [
        ...installs,
        ...entries.flatMap(({ repository, commit, path }) =>
          repository !== null && commit !== null && path !== null
            ? [{ repository, commit, path }]
            : [],
        ),
      ];
    },
  };
}
