// The public plugin catalog's tables (CON-268): platform data, public plugin content read from
// GitHub without any credential, which belongs to no workspace, so none carries a workspace's id
// (`src/rules.test.ts`, `CATALOG_TABLES`). What a workspace added or installed of it is in that
// workspace's own tables, by these tables' keys alone, with no foreign key into them. What was read
// is JSON text: `json` and `jsonb` both refuse a `\u0000` escape, which someone else's file can hold.

import {
  bigint,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

/**
 * A public list of plugins as its last sync read it, by its repository's id on GitHub, the ref it is
 * read at (`ref_key`, `` for the default branch) and the folder a link names, which is a list of that
 * one plugin (`list_path`, `` for the whole repository): its list (`marketplace`, factory-spec's
 * `Marketplace` as JSON, without its plugins, which are rows of `public_plugin_listed`: `plugin_count`
 * of them), its problems, and how its syncs stand: `commit` is empty before
 * the first read of a list Consola keeps, `sync_started_at` names the
 * sync that runs, and `sync_round_at` is when the round of syncs that goes on began, once one left
 * some of its entries for the next. `unused_since` is when the workspaces stopped using it, or null
 * while one does.
 */
export const publicPluginListings = pgTable(
  'public_plugin_listing',
  {
    repositoryId: bigint('repository_id', { mode: 'number' }).notNull(),
    refKey: text('ref_key').notNull(),
    listPath: text('list_path').notNull().default(''),
    ref: text('ref'),
    repository: text('repository').notNull(),
    commit: text('commit').notNull(),
    readAt: at('read_at').notNull(),
    marketplace: text('marketplace').notNull(),
    pluginCount: integer('plugin_count').notNull().default(0),
    problems: text('problems').notNull(),
    syncState: text('sync_state').notNull(),
    syncProblem: text('sync_problem'),
    syncedAt: at('synced_at'),
    syncedCommit: text('synced_commit'),
    nextSyncAt: at('next_sync_at'),
    syncStartedAt: at('sync_started_at'),
    syncRoundAt: at('sync_round_at'),
    unusedSince: at('unused_since'),
  },
  (table) => [
    primaryKey({
      name: 'public_plugin_listing_pk',
      columns: [table.repositoryId, table.refKey, table.listPath],
    }),
  ],
);

/**
 * Each plugin a public list names, in the list's own order: its entry (factory-spec's
 * `MarketplaceEntry`, with the fields its author wrote, as JSON). Apart from its list, so that one of
 * them is read without the rest, which may be more than a megabyte.
 */
export const publicPluginListed = pgTable(
  'public_plugin_listed',
  {
    repositoryId: bigint('repository_id', { mode: 'number' }).notNull(),
    refKey: text('ref_key').notNull(),
    listPath: text('list_path').notNull().default(''),
    name: text('name').notNull(),
    position: integer('position').notNull(),
    entry: text('entry').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'public_plugin_listed_pk',
      columns: [table.repositoryId, table.refKey, table.listPath, table.name],
    }),
    foreignKey({
      name: 'public_plugin_listed_listing_fk',
      columns: [table.repositoryId, table.refKey, table.listPath],
      foreignColumns: [
        publicPluginListings.repositoryId,
        publicPluginListings.refKey,
        publicPluginListings.listPath,
      ],
    }).onDelete('cascade'),
  ],
);

/**
 * Each entry of a public listing that was read, and when (`checked_at`): where it led (a
 * repository, its name in lowercase, a commit and a folder), what that folder held (`digest`) and
 * what was read of it with the entry (`summary`, factory-spec's `Plugin` as JSON), or why it cannot
 * be installed (`problem`).
 */
export const publicPluginEntries = pgTable(
  'public_plugin_entry',
  {
    repositoryId: bigint('repository_id', { mode: 'number' }).notNull(),
    refKey: text('ref_key').notNull(),
    listPath: text('list_path').notNull().default(''),
    name: text('name').notNull(),
    state: text('state').notNull(),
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
      name: 'public_plugin_entry_pk',
      columns: [table.repositoryId, table.refKey, table.listPath, table.name],
    }),
    foreignKey({
      name: 'public_plugin_entry_listing_fk',
      columns: [table.repositoryId, table.refKey, table.listPath],
      foreignColumns: [
        publicPluginListings.repositoryId,
        publicPluginListings.refKey,
        publicPluginListings.listPath,
      ],
    }).onDelete('cascade'),
  ],
);

/**
 * A public plugin's folder at a commit, and the id on GitHub of the repository it was read from: by
 * its repository's name in lowercase, the commit and the
 * folder (`` for the root), what it held (`digest`), or why it was refused (`problem`).
 */
export const publicPlugins = pgTable(
  'public_plugin',
  {
    repositoryKey: text('repository_key').notNull(),
    commit: text('commit').notNull(),
    path: text('path').notNull(),
    repository: text('repository').notNull(),
    repositoryId: bigint('repository_id', { mode: 'number' }),
    state: text('state').notNull(),
    problem: text('problem'),
    digest: text('digest'),
    bytes: integer('bytes').notNull(),
    readAt: at('read_at').notNull(),
    unusedSince: at('unused_since'),
  },
  (table) => [
    primaryKey({
      name: 'public_plugin_pk',
      columns: [table.repositoryKey, table.commit, table.path],
    }),
  ],
);

/**
 * Repositories folders are stored of, by the name they were read under, in lowercase: the id on
 * GitHub that name last led to, when that was found public (null: nobody could see it), and when it
 * was last asked. What is stored of another id under the name is offered to no workspace that does
 * not have it.
 */
export const publicPluginRepositories = pgTable('public_plugin_repository', {
  repositoryKey: text('repository_key').primaryKey(),
  repositoryId: bigint('repository_id', { mode: 'number' }),
  publicAt: at('public_at'),
  askedAt: at('asked_at').notNull(),
});

/** A file's text, once, by the SHA-256 of its bytes, whichever public plugins hold it. */
export const publicPluginFiles = pgTable('public_plugin_file', {
  sha256: text('sha256').primaryKey(),
  content: text('content').notNull(),
  bytes: integer('bytes').notNull(),
});

/** Which files a public plugin's folder held, by their paths in it: `sha256` null for one not text. */
export const publicPluginFilePaths = pgTable(
  'public_plugin_file_path',
  {
    repositoryKey: text('repository_key').notNull(),
    commit: text('commit').notNull(),
    path: text('path').notNull(),
    filePath: text('file_path').notNull(),
    sha256: text('sha256'),
  },
  (table) => [
    primaryKey({
      name: 'public_plugin_file_path_pk',
      columns: [table.repositoryKey, table.commit, table.path, table.filePath],
    }),
    foreignKey({
      name: 'public_plugin_file_path_plugin_fk',
      columns: [table.repositoryKey, table.commit, table.path],
      foreignColumns: [publicPlugins.repositoryKey, publicPlugins.commit, publicPlugins.path],
    }).onDelete('cascade'),
    foreignKey({
      name: 'public_plugin_file_path_file_fk',
      columns: [table.sha256],
      foreignColumns: [publicPluginFiles.sha256],
    }),
    index('public_plugin_file_path_sha256').on(table.sha256),
  ],
);
