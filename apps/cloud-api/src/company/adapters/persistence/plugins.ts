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
  eq,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { leftOutWords, noRoomWords, withoutRoom } from '../../../shared/pluginRoom.js';
import { folderKey } from '../../../shared/pluginSync.js';
import type {
  FolderHome,
  FolderState,
  RowFacts,
  SyncState,
  WrittenRow,
} from '../../../shared/pluginSync.js';
import type {
  KeptMarketplace,
  PluginStore,
  PrivateKey,
  PrivateList,
} from '../../application/pluginPorts.js';
import type {
  ContentKey,
  EntryState,
  Listing,
  OwnContentKey,
  PluginInstall,
  ReadyEntry,
} from '../../domain/plugins.js';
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
  marketplaceId: pluginEntries.marketplaceId,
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

function entryOf(row: EntryRow): EntryState {
  if (row.state === 'ready' && row.repository && row.commit && row.path !== null && row.digest) {
    return {
      state: 'ready',
      home: homeOf(row.home),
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
    access: { installationId: row.installationId, lost: row.accessLost },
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
  home: homeOf(row.home),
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
    bytes: row.state === 'ready' ? row.bytes : null,
    problem: row.state === 'refused' ? row.problem : null,
    summary: row.state === 'ready' ? JSON.stringify(row.summary) : null,
    checkedAt,
  };
}

const theMarketplace = (key: PrivateKey) =>
  and(
    eq(pluginMarketplaces.workspaceId, key.workspaceId),
    eq(pluginMarketplaces.marketplaceId, key.marketplaceId),
  );

const theListing = (key: PrivateKey) =>
  and(
    eq(pluginListings.workspaceId, key.workspaceId),
    eq(pluginListings.marketplaceId, key.marketplaceId),
  );

const itsEntries = (key: PrivateKey) =>
  and(
    eq(pluginEntries.workspaceId, key.workspaceId),
    eq(pluginEntries.marketplaceId, key.marketplaceId),
  );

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
    eq(pluginContents.marketplaceId, key.marketplaceId),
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
    .select({ marketplaceId: pluginMarketplaces.marketplaceId })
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

/** Throws, and so writes nothing, once the workspace, held, has more plugins than it may. */
async function holdRoom(tx: Transaction, workspaceId: string, most: number): Promise<void> {
  const [held] = await tx
    .select({ installs: count() })
    .from(pluginInstalls)
    .where(eq(pluginInstalls.workspaceId, workspaceId));
  if ((held?.installs ?? 0) > most) throw new Full();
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

/** An entry that a private folder is of: one that is ready, or any. */
const entriesOf = (db: Pick<Database, 'select'>, only?: 'ready') =>
  db
    .select({ one: sql`1` })
    .from(pluginEntries)
    .where(
      and(
        eq(pluginEntries.workspaceId, pluginContents.workspaceId),
        eq(pluginEntries.marketplaceId, pluginContents.marketplaceId),
        eq(pluginEntries.home, 'private'),
        only ? eq(pluginEntries.state, only) : undefined,
        eq(pluginEntries.commit, pluginContents.commit),
        eq(pluginEntries.path, pluginContents.path),
      ),
    );

const installsOfFolder = (db: Pick<Database, 'select'>) =>
  db
    .select({ one: sql`1` })
    .from(pluginInstalls)
    .where(
      and(
        eq(pluginInstalls.workspaceId, pluginContents.workspaceId),
        eq(pluginInstalls.marketplaceId, pluginContents.marketplaceId),
        eq(pluginInstalls.home, 'private'),
        eq(pluginInstalls.commit, pluginContents.commit),
        eq(pluginInstalls.path, pluginContents.path),
      ),
    );

/** Private folders whose files nothing uses: no ready entry and no install is of them. */
const isUnused = (db: Pick<Database, 'select'>) =>
  and(notExists(entriesOf(db, 'ready')), notExists(installsOfFolder(db)));

/** Private folders nothing names at all, a refusal included. */
const isUnnamed = (db: Pick<Database, 'select'>) =>
  and(notExists(entriesOf(db)), notExists(installsOfFolder(db)));

/** Drops an install's private files, its marketplace held, unless an entry or an install uses them. */
async function dropFilesOf(
  tx: Transaction,
  install: { workspaceId: string; marketplaceId: string; home: string } & OwnContentKey,
): Promise<void> {
  if (install.home !== 'private') return;
  await tx.delete(pluginContents).where(and(theContent(install, install), isUnused(tx)));
  await dropTextsOf(tx, install);
}

/**
 * Drops the files of folders no plugin could be made of, the marketplace held, unless an entry that
 * is ready or an install is of them. Their digest stays, so they are not downloaded again.
 */
async function dropRefused(
  tx: Transaction,
  key: PrivateKey,
  folders: readonly OwnContentKey[],
): Promise<void> {
  const dropped: OwnContentKey[] = [];
  await inBatches(folders, KEYS_PER_LOOKUP, async (batch) => {
    const rows = await tx
      .update(pluginContents)
      .set({ state: 'dropped', bytes: 0 })
      .where(and(anyContentOf(key, batch), eq(pluginContents.state, 'read'), isUnused(tx)))
      .returning({ commit: pluginContents.commit, path: pluginContents.path });
    dropped.push(...rows);
  });
  if (dropped.length === 0) return;
  await inBatches(dropped, KEYS_PER_LOOKUP, (batch) =>
    tx
      .delete(pluginContentFiles)
      .where(
        and(
          eq(pluginContentFiles.workspaceId, key.workspaceId),
          eq(pluginContentFiles.marketplaceId, key.marketplaceId),
          or(
            ...batch.map(({ commit, path }) =>
              and(eq(pluginContentFiles.commit, commit), eq(pluginContentFiles.path, path)),
            ),
          ),
        ),
      ),
  );
  await dropTextsOf(tx, key);
}

/** Drops a marketplace's texts that no folder of its holds any more, the marketplace held. */
async function dropTextsOf(tx: Transaction, key: PrivateKey): Promise<void> {
  const isHeld = tx
    .select({ one: sql`1` })
    .from(pluginContentFiles)
    .where(
      and(
        eq(pluginContentFiles.workspaceId, pluginTexts.workspaceId),
        eq(pluginContentFiles.marketplaceId, pluginTexts.marketplaceId),
        eq(pluginContentFiles.sha256, pluginTexts.sha256),
      ),
    );
  await tx
    .delete(pluginTexts)
    .where(
      and(
        eq(pluginTexts.workspaceId, key.workspaceId),
        eq(pluginTexts.marketplaceId, key.marketplaceId),
        notExists(isHeld),
      ),
    );
}

/** A stored folder of a marketplace, its own or the catalog's, as its room is counted. */
type HeldFolder = {
  home: FolderHome;
  repository: string;
  commit: string;
  path: string;
  bytes: number;
};

/** The bytes of texts the workspace's private marketplaces hold, but this one's. */
async function bytesOfOthers(db: Pick<Database, 'select'>, key: PrivateKey): Promise<number> {
  const [held] = await db
    .select({ bytes: sql<string>`coalesce(sum(${pluginTexts.bytes}), 0)` })
    .from(pluginTexts)
    .where(
      and(
        eq(pluginTexts.workspaceId, key.workspaceId),
        ne(pluginTexts.marketplaceId, key.marketplaceId),
      ),
    );
  return Number(held?.bytes ?? 0);
}

/**
 * What these folders of a marketplace hold together, each text once by its digest: the bytes of
 * `base`, and what each of `added` holds beyond it and the ones before. The catalog's folders, whose
 * texts are not here, count whole, each once.
 */
async function bytesOfFolders(
  tx: Transaction,
  key: PrivateKey,
  base: readonly HeldFolder[],
  added: readonly HeldFolder[],
): Promise<{ base: number; added: number[] }> {
  const bytes = { base: 0, added: added.map(() => 0) };
  const add = (order: number, more: number) => {
    if (order === 0) bytes.base += more;
    else bytes.added[order - 1] = (bytes.added[order - 1] ?? 0) + more;
  };
  const all = [
    ...base.map((folder) => ({ folder, order: 0 })),
    ...added.map((folder, index) => ({ folder, order: index + 1 })),
  ];
  const seen = new Set<string>();
  for (const { folder, order } of all) {
    if (folder.home !== 'public' || seen.has(folderKey(folder))) continue;
    seen.add(folderKey(folder));
    add(order, folder.bytes);
  }
  const own = all.filter(({ folder }) => folder.home === 'private');
  if (own.length === 0) return bytes;
  const wanted = sql.join(
    own.map(({ folder, order }) => sql`(${folder.commit}, ${folder.path}, ${order}::int)`),
    sql`, `,
  );
  const counted = await tx.execute(sql`
    select held.first_order as first_order, sum(held.bytes) as bytes from (
      select file.sha256, min(wanted.sort_order) as first_order, max(body.bytes) as bytes
      from (values ${wanted}) as wanted(commit, path, sort_order)
      join ${pluginContentFiles} as file
        on file.workspace_id = ${key.workspaceId} and file.marketplace_id = ${key.marketplaceId}
        and file.commit = wanted.commit and file.path = wanted.path
      join ${pluginTexts} as body
        on body.workspace_id = file.workspace_id and body.marketplace_id = file.marketplace_id
        and body.sha256 = file.sha256
      group by file.sha256
    ) as held group by held.first_order`);
  for (const row of rowsOf(counted)) add(Number(row.first_order), Number(row.bytes));
  return bytes;
}

/** A raw query's rows, as either driver answers them. */
const rowsOf = (answer: unknown): Array<Record<string, unknown>> =>
  (answer as { rows: Array<Record<string, unknown>> }).rows;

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

/** Private marketplaces' listings, each with its entries. */
async function listingsOf(
  tx: Transaction,
  workspaceId: string,
  marketplaceIds: readonly string[],
): Promise<Map<string, Listing>> {
  if (marketplaceIds.length === 0) return new Map();
  const ids = [...marketplaceIds];
  const rows = await tx
    .select()
    .from(pluginListings)
    .where(
      and(eq(pluginListings.workspaceId, workspaceId), inArray(pluginListings.marketplaceId, ids)),
    );
  const entries = await tx
    .select(entryColumns)
    .from(pluginEntries)
    .where(
      and(eq(pluginEntries.workspaceId, workspaceId), inArray(pluginEntries.marketplaceId, ids)),
    );
  const of = new Map<string, EntryRow[]>();
  for (const entry of entries) {
    const same = of.get(entry.marketplaceId);
    if (same) same.push(entry);
    else of.set(entry.marketplaceId, [entry]);
  }
  return new Map(
    rows.map((row) => [row.marketplaceId, listingOf(row, of.get(row.marketplaceId) ?? [])]),
  );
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
      .select()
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
          .orderBy(asc(pluginMarketplaces.addedAt), asc(pluginMarketplaces.marketplaceId));
        const listings = await listingsOf(
          tx,
          workspaceId,
          rows.filter((row) => row.private).map((row) => row.marketplaceId),
        );
        const marketplaces = rows.map(
          (row): KeptMarketplace => ({
            ...marketplaceOf(row),
            listing: listings.get(row.marketplaceId) ?? null,
          }),
        );
        return { marketplaces, installs: await installsOf(tx, workspaceId) };
      }),

    installs: (workspaceId) => installsOf(db, workspaceId),

    async insertMarketplace(added, privateList, most) {
      const { workspaceId, marketplaceId } = added;
      return quietly('Adding a marketplace', () =>
        db.transaction(async (tx) => {
          await holdWorkspace(tx, workspaceId);
          const held = await tx
            .select({ repositoryId: pluginMarketplaces.repositoryId })
            .from(pluginMarketplaces)
            .where(eq(pluginMarketplaces.workspaceId, workspaceId));
          if (held.some((each) => each.repositoryId === added.repositoryId)) {
            return 'exists' as const;
          }
          if (held.length >= most) return 'full' as const;
          await tx
            .insert(pluginMarketplaces)
            .values({ ...added, addedAt: new Date(added.addedAt) });
          if (added.private && privateList) {
            await tx.insert(pluginListings).values({
              workspaceId,
              marketplaceId,
              ...listColumns(privateList),
              syncState: 'syncing',
            });
          }
          return 'inserted' as const;
        }),
      );
    },

    async removeMarketplace(workspaceId, marketplaceId) {
      try {
        // A private one's listing, entries and files are its own rows, and go with it.
        const removed = await db
          .delete(pluginMarketplaces)
          .where(theMarketplace({ workspaceId, marketplaceId }))
          .returning({ marketplaceId: pluginMarketplaces.marketplaceId });
        return removed.length > 0 ? 'removed' : 'not_found';
      } catch (error) {
        // An install of it, one made this moment included, holds it.
        if (failedWith(error, FOREIGN_KEY_VIOLATION)) return 'in_use';
        throw error;
      }
    },

    async insertInstalls(installs, { privateList, most }) {
      const [first, ...needed] = installs;
      if (!first) return 'inserted';
      return writing('Installing a plugin', first.workspaceId, async (tx) => {
        await holdApproved(tx, privateList, installs);
        if (!(await addInstall(tx, first))) return 'already_installed';
        for (const each of needed) if (!(await addInstall(tx, each))) throw new Changed();
        // Counted with them in: more than it may have, and none of them is written.
        await holdRoom(tx, first.workspaceId, most);
        return 'inserted';
      });
    },

    async replaceInstall(updated, added, { fromCommit, privateList, most }) {
      const { workspaceId, installId, marketplaceId, name, ...changed } = installRow(updated);
      return writing('Updating a plugin', workspaceId, async (tx) => {
        await holdApproved(tx, privateList, [updated, ...added]);
        const [was] = await tx
          .select({
            workspaceId: pluginInstalls.workspaceId,
            marketplaceId: pluginInstalls.marketplaceId,
            home: pluginInstalls.home,
            commit: pluginInstalls.commit,
            path: pluginInstalls.path,
          })
          .from(pluginInstalls)
          .where(
            and(
              theInstall(workspaceId, installId),
              eq(pluginInstalls.marketplaceId, marketplaceId),
              eq(pluginInstalls.name, name),
              eq(pluginInstalls.commit, fromCommit),
            ),
          )
          .for('update');
        if (!was) throw new Changed();
        await tx.update(pluginInstalls).set(changed).where(theInstall(workspaceId, installId));
        for (const each of added) if (!(await addInstall(tx, each))) throw new Changed();
        if (added.length > 0) await holdRoom(tx, workspaceId, most);
        await dropFilesOf(tx, was);
        return 'replaced';
      });
    },

    async removeInstall(workspaceId, installId) {
      return db.transaction(async (tx) => {
        const columns = {
          workspaceId: pluginInstalls.workspaceId,
          marketplaceId: pluginInstalls.marketplaceId,
          home: pluginInstalls.home,
          commit: pluginInstalls.commit,
          path: pluginInstalls.path,
        };
        const [named] = await tx
          .select(columns)
          .from(pluginInstalls)
          .where(theInstall(workspaceId, installId));
        if (!named) return 'not_found';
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
            eq(pluginListings.marketplaceId, pluginEntries.marketplaceId),
            eq(pluginListings.commit, commit),
          ),
        )
        .where(and(itsEntries(key), inArray(pluginEntries.name, [...names])));
      const found = new Map<string, ReadyEntry>();
      for (const row of rows) {
        const entry = entryOf(row);
        if (entry.state !== 'ready' || row.summary === null) continue;
        const { state: _state, ...at } = entry;
        found.set(row.name, { ...at, summary: parsed<Plugin>(row.summary, 'plugin') });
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
            eq(pluginContentFiles.marketplaceId, pluginContents.marketplaceId),
            eq(pluginContentFiles.commit, pluginContents.commit),
            eq(pluginContentFiles.path, pluginContents.path),
          ),
        )
        .leftJoin(
          pluginTexts,
          and(
            eq(pluginTexts.workspaceId, pluginContentFiles.workspaceId),
            eq(pluginTexts.marketplaceId, pluginContentFiles.marketplaceId),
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
        const listings = await listingsOf(tx, key.workspaceId, [key.marketplaceId]);
        const listing = listings.get(key.marketplaceId);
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
              state: entryOf(row).state,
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
        .select({ marketplaceId: pluginListings.marketplaceId })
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
                    syncRoundAt: sql`coalesce(${pluginListings.syncRoundAt}, ${pluginListings.syncStartedAt})`,
                  }),
            })
            .where(itsSync(key, startedAt))
            .returning({ marketplaceId: pluginListings.marketplaceId });
          if (saved.length === 0) return 'superseded' as const;
          await tx
            .update(pluginMarketplaces)
            .set({ repository: list.repository })
            .where(theMarketplace(key));

          // What has no room is left out, or its row stays as it was.
          const held = new Map<string, HeldFolder>();
          const before = await tx.select(entryColumns).from(pluginEntries).where(itsEntries(key));
          for (const row of before) {
            const entry = entryOf(row);
            if (entry.state !== 'ready') continue;
            const { home, repository, commit, path } = entry;
            held.set(row.name, { home, repository, commit, path, bytes: row.bytes ?? 0 });
          }
          const pinned = await tx
            .selectDistinct({ commit: pluginInstalls.commit, path: pluginInstalls.path })
            .from(pluginInstalls)
            .where(
              and(
                eq(pluginInstalls.workspaceId, key.workspaceId),
                eq(pluginInstalls.marketplaceId, key.marketplaceId),
                eq(pluginInstalls.home, 'private'),
              ),
            );
          const mayStay = new Set(synced.mayStay);
          const oldOf = (name: string) => (mayStay.has(name) ? (held.get(name) ?? null) : null);
          const none = await withoutRoom<HeldFolder>({
            room: {
              most: synced.most.stored,
              workspace: {
                others: await bytesOfOthers(tx, key),
                most: synced.most.workspaceStored,
              },
            },
            staying: [
              ...[...synced.unchanged, ...synced.kept].flatMap((name) => held.get(name) ?? []),
              ...pinned.map((each) => ({
                ...each,
                home: 'private' as const,
                repository: list.repository,
                bytes: 0,
              })),
            ],
            read: [...synced.written].flatMap(([name, row]) =>
              row.state === 'ready'
                ? [{ name, folder: { ...row.folder, bytes: row.bytes }, old: oldOf(name) }]
                : [],
            ),
            bytesOf: (base, added) => bytesOfFolders(tx, key, base, added),
          });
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
                row.state === 'refused' ||
                row.folder.home === 'public' ||
                stored.has(ownKey(row.folder)),
            )
            .map(([name, row]) => entryRow(key, name, row, now));
          await inBatches(rows, ROWS_PER_INSERT, (batch) => tx.insert(pluginEntries).values(batch));
          await dropRefused(
            tx,
            key,
            written.flatMap(([, row]) =>
              row.state === 'refused' && row.folder?.home === 'private' ? [row.folder] : [],
            ),
          );
          return 'saved' as const;
        }),
      );
    },

    async saveSyncFailed(key, startedAt, { problem, nextSyncAt, lost }) {
      await db
        .update(pluginListings)
        .set({
          syncState: 'failed',
          syncProblem: problem,
          nextSyncAt: new Date(nextSyncAt),
          ...(lost === undefined ? {} : { accessLost: lost }),
        })
        .where(itsSync(key, startedAt));
    },

    bytesOfOthers: (key) => bytesOfOthers(db, key),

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
                  pluginContents.marketplaceId,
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
      const isOld = lt(pluginContents.foundAt, new Date(before));
      const marketplaces = only
        ? [only]
        : await db
            .selectDistinct({
              workspaceId: pluginContents.workspaceId,
              marketplaceId: pluginContents.marketplaceId,
            })
            .from(pluginContents)
            .where(and(isOld, isUnnamed(db)));
      let dropped = 0;
      for (const key of marketplaces) {
        const isIts = and(
          eq(pluginContents.workspaceId, key.workspaceId),
          eq(pluginContents.marketplaceId, key.marketplaceId),
        );
        for (;;) {
          // Asked with the marketplace held: an install or a sync may use one by now.
          const gone = await db.transaction(async (tx) => {
            if (!(await hold(tx, key))) return 0;
            const batch = await tx
              .select({ commit: pluginContents.commit, path: pluginContents.path })
              .from(pluginContents)
              .where(and(isIts, isOld, isUnnamed(tx)))
              .limit(DROP_BATCH);
            if (batch.length > 0) {
              await tx.delete(pluginContents).where(anyContentOf(key, batch));
              await dropTextsOf(tx, key);
            }
            return batch.length;
          });
          dropped += gone;
          if (gone < DROP_BATCH) break;
        }
      }
      return dropped;
    },

    async due(now, cutOff) {
      const { nextSyncAt, syncState, syncStartedAt, syncWanted } = pluginListings;
      return db
        .select({
          workspaceId: pluginListings.workspaceId,
          marketplaceId: pluginListings.marketplaceId,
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

    async privateMarketplacesOf(workspaceId, repositoryId) {
      return db
        .select({ marketplaceId: pluginMarketplaces.marketplaceId, ref: pluginMarketplaces.ref })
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
 * What the workspaces use of the public plugin catalog, by its keys alone: the public
 * marketplaces they added, with the name each had, and the public folders their installs and their
 * private marketplaces' entries are of. The ring hands it to the catalog, which drops what nobody
 * uses; it is the catalog's `CatalogUsers`, structurally, and imports nothing of the catalog.
 */
export function createPluginCatalogUse(db: Database) {
  return {
    async listingsInUse(): Promise<
      Array<{ repositoryId: number; ref: string | null; repository: string }>
    > {
      const rows = await db
        .selectDistinct({
          repositoryId: pluginMarketplaces.repositoryId,
          ref: pluginMarketplaces.ref,
          repository: pluginMarketplaces.repository,
        })
        .from(pluginMarketplaces)
        .where(eq(pluginMarketplaces.private, false));
      // Two workspaces may have added one under two names, before and after a rename.
      return [
        ...new Map(rows.map((row) => [`${row.repositoryId} ${row.ref ?? ''}`, row])).values(),
      ];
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
        .where(eq(pluginEntries.home, 'public'));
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
