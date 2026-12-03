// The plugin tables in the company part (CON-268), each with its workspace's id: which marketplaces
// a workspace added and which plugins it installed, and what a private marketplace (one read with
// the workspace's own credential) listed and held. A public marketplace's listing and its plugins'
// files are the public plugin catalog's (`src/catalog/`), which these tables name by its keys alone
// (a repository's id, a commit, a folder), with no foreign key into it. A person is their id and no
// more, with no foreign key. What was read is JSON text: `json` and `jsonb` both refuse a `\u0000`
// escape, which someone else's file can hold.

import {
  bigint,
  boolean,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const at = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

/**
 * A source of the workspace's plugins: a GitHub repository, by its id there, which a rename keeps and
 * no other repository of its name has, its name as last read, the ref it is read at (null for the
 * default branch) and the folder a link names (`` for the whole repository). A public one's listing
 * is the catalog's of that repository, ref and folder; a private one's is its own
 * (`plugin_listing`). A list Consola keeps has a row only once something of it is installed, under an
 * id of its own (`shared/pluginLists.ts`), and a link's row goes when nothing of it is installed: two
 * hours after it was last looked up (`added_at`). `checked_at` is when such a lookup last found the
 * stored list to be the one GitHub had.
 */
export const pluginMarketplaces = pgTable(
  'plugin_marketplace',
  {
    workspaceId: text('workspace_id').notNull(),
    sourceId: text('marketplace_id').notNull(),
    repository: text('repository').notNull(),
    repositoryId: bigint('repository_id', { mode: 'number' }).notNull(),
    ref: text('ref'),
    path: text('path').notNull().default(''),
    private: boolean('private').notNull(),
    addedBy: text('added_by').notNull(),
    addedAt: at('added_at').notNull(),
    checkedAt: at('checked_at'),
  },
  (table) => [
    primaryKey({
      name: 'plugin_marketplace_pk',
      columns: [table.workspaceId, table.sourceId],
    }),
    uniqueIndex('plugin_marketplace_repository').on(
      table.workspaceId,
      table.private,
      table.repositoryId,
      sql`coalesce(${table.ref}, '')`,
      table.path,
    ),
  ],
);

/**
 * A private marketplace's listing, as its last sync read it with the workspace's credential: its
 * list's commit, when, factory-spec's `Marketplace` and its problems as JSON, and how its syncs
 * stand: `sync_started_at` names the sync that runs, `sync_round_at` is when the round of syncs that
 * goes on began, once one left some of its entries for the next, and `sync_wanted` says a push came
 * that none has read. `installation_id` is the GitHub installation whose token last read it, and
 * `access_lost` says the last sync that could tell found it can no longer be read.
 */
export const pluginListings = pgTable(
  'plugin_listing',
  {
    workspaceId: text('workspace_id').notNull(),
    sourceId: text('marketplace_id').notNull(),
    commit: text('commit').notNull(),
    readAt: at('read_at').notNull(),
    marketplace: text('marketplace').notNull(),
    problems: text('problems').notNull(),
    syncState: text('sync_state').notNull(),
    syncProblem: text('sync_problem'),
    syncedAt: at('synced_at'),
    syncedCommit: text('synced_commit'),
    nextSyncAt: at('next_sync_at'),
    syncStartedAt: at('sync_started_at'),
    syncRoundAt: at('sync_round_at'),
    syncWanted: boolean('sync_wanted').notNull().default(false),
    installationId: bigint('installation_id', { mode: 'number' }).notNull(),
    accessLost: boolean('access_lost').notNull().default(false),
  },
  (table) => [
    primaryKey({ name: 'plugin_listing_pk', columns: [table.workspaceId, table.sourceId] }),
    foreignKey({
      name: 'plugin_listing_marketplace_fk',
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [pluginMarketplaces.workspaceId, pluginMarketplaces.sourceId],
    }).onDelete('cascade'),
  ],
);

/**
 * Each entry of a private listing a sync has reached, and when (`checked_at`): where it led (a
 * repository, its name in lowercase, a commit and a folder), what that folder held (`digest`) and
 * what was read of it with the entry (`summary`, factory-spec's `Plugin` as JSON), or why it cannot
 * be installed (`problem`), and the `bytes` of its folder's texts. Its files are the workspace's own, or, for an entry in another, public
 * repository, the catalog's (`home`).
 */
export const pluginEntries = pgTable(
  'plugin_entry',
  {
    workspaceId: text('workspace_id').notNull(),
    sourceId: text('marketplace_id').notNull(),
    name: text('name').notNull(),
    state: text('state').notNull(),
    home: text('home'),
    repository: text('repository'),
    repositoryKey: text('repository_key'),
    commit: text('commit'),
    path: text('path'),
    digest: text('digest'),
    bytes: integer('bytes'),
    problem: text('problem'),
    summary: text('summary'),
    checkedAt: at('checked_at').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'plugin_entry_pk',
      columns: [table.workspaceId, table.sourceId, table.name],
    }),
    foreignKey({
      name: 'plugin_entry_listing_fk',
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [pluginListings.workspaceId, pluginListings.sourceId],
    }).onDelete('cascade'),
  ],
);

/**
 * A private plugin's folder at a commit of its marketplace's repository, read with the workspace's
 * credential: what it held (`digest`), or why it was not kept (`problem`), and when a sync last
 * found it (`found_at`). One whose files no plugin could be made of is `dropped`: they are gone, and
 * its digest stays, so it is not downloaded again. It is its marketplace's, and goes with it.
 */
export const pluginContents = pgTable(
  'plugin_content',
  {
    workspaceId: text('workspace_id').notNull(),
    sourceId: text('marketplace_id').notNull(),
    commit: text('commit').notNull(),
    path: text('path').notNull(),
    state: text('state').notNull(),
    problem: text('problem'),
    digest: text('digest'),
    bytes: integer('bytes').notNull(),
    foundAt: at('found_at').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'plugin_content_pk',
      columns: [table.workspaceId, table.sourceId, table.commit, table.path],
    }),
    foreignKey({
      name: 'plugin_content_marketplace_fk',
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [pluginMarketplaces.workspaceId, pluginMarketplaces.sourceId],
    }).onDelete('cascade'),
  ],
);

/** A private file's text, once per marketplace, by the SHA-256 of its bytes, whatever holds it. */
export const pluginTexts = pgTable(
  'plugin_text',
  {
    workspaceId: text('workspace_id').notNull(),
    sourceId: text('marketplace_id').notNull(),
    sha256: text('sha256').notNull(),
    content: text('content').notNull(),
    bytes: integer('bytes').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'plugin_text_pk',
      columns: [table.workspaceId, table.sourceId, table.sha256],
    }),
    foreignKey({
      name: 'plugin_text_marketplace_fk',
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [pluginMarketplaces.workspaceId, pluginMarketplaces.sourceId],
    }).onDelete('cascade'),
  ],
);

/** A private plugin's file, by its path in its folder: `sha256` null for one not text. */
export const pluginContentFiles = pgTable(
  'plugin_content_file',
  {
    workspaceId: text('workspace_id').notNull(),
    sourceId: text('marketplace_id').notNull(),
    commit: text('commit').notNull(),
    path: text('path').notNull(),
    filePath: text('file_path').notNull(),
    sha256: text('sha256'),
  },
  (table) => [
    primaryKey({
      name: 'plugin_content_file_pk',
      columns: [table.workspaceId, table.sourceId, table.commit, table.path, table.filePath],
    }),
    foreignKey({
      name: 'plugin_content_file_content_fk',
      columns: [table.workspaceId, table.sourceId, table.commit, table.path],
      foreignColumns: [
        pluginContents.workspaceId,
        pluginContents.sourceId,
        pluginContents.commit,
        pluginContents.path,
      ],
    }).onDelete('cascade'),
    foreignKey({
      name: 'plugin_content_file_text_fk',
      columns: [table.workspaceId, table.sourceId, table.sha256],
      foreignColumns: [pluginTexts.workspaceId, pluginTexts.sourceId, pluginTexts.sha256],
    }),
    index('plugin_content_file_text').on(table.workspaceId, table.sourceId, table.sha256),
  ],
);

/**
 * A plugin installed for the workspace, by the name its marketplace lists it under, once per
 * marketplace: the stored files it is pinned to (`home`, the repository, its name in lowercase,
 * the commit and the folder, and their digest), the repository of its marketplace as it was then,
 * the digest of everything a run is given of it as it was approved and how many characters that is,
 * its entry's digest, what a list shows of it (`facts`, JSON), and what only one install's page and a
 * run read: the marketplace's entry it was approved with and what was read of it then, both JSON and
 * internal. Its marketplace stays while it is installed.
 */
export const pluginInstalls = pgTable(
  'plugin_install',
  {
    workspaceId: text('workspace_id').notNull(),
    installId: text('install_id').notNull(),
    sourceId: text('marketplace_id').notNull(),
    name: text('name').notNull(),
    home: text('home').notNull(),
    repository: text('repository').notNull(),
    repositoryKey: text('repository_key').notNull(),
    commit: text('commit').notNull(),
    path: text('path').notNull(),
    digest: text('digest').notNull(),
    bytes: integer('bytes').notNull(),
    marketplaceRepository: text('marketplace_repository').notNull(),
    forRunDigest: text('for_run_digest').notNull(),
    carried: integer('carried').notNull(),
    entryDigest: text('entry_digest').notNull(),
    facts: text('facts').notNull(),
    entry: text('entry').notNull(),
    plugin: text('plugin').notNull(),
    installedBy: text('installed_by').notNull(),
    installedAt: at('installed_at').notNull(),
  },
  (table) => [
    primaryKey({ name: 'plugin_install_pk', columns: [table.workspaceId, table.installId] }),
    foreignKey({
      name: 'plugin_install_marketplace_fk',
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [pluginMarketplaces.workspaceId, pluginMarketplaces.sourceId],
    }),
    uniqueIndex('plugin_install_name').on(table.workspaceId, table.sourceId, table.name),
  ],
);
