// The plugin tables in the company part (CON-268): the plugin marketplaces a workspace added, the
// plugins installed from them, and the files kept of each. Each carries its workspace's id. A
// person is their id and no more, with no foreign key. What a marketplace or a plugin was read as
// is JSON text: `json` and `jsonb` both refuse a `\u0000` escape, which someone else's file can hold.

import {
  bigint,
  boolean,
  foreignKey,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

/**
 * A marketplace: a GitHub repository and what its last read held. `repository_key` is its name in
 * lowercase, since GitHub's names are the same in any case, and one workspace adds it once;
 * `repository_id` is its id there, which a rename keeps. `ref` is null for its default branch.
 */
export const pluginMarketplaces = pgTable(
  'plugin_marketplace',
  {
    workspaceId: text('workspace_id').notNull(),
    marketplaceId: text('marketplace_id').notNull(),
    repository: text('repository').notNull(),
    repositoryKey: text('repository_key').notNull(),
    repositoryId: bigint('repository_id', { mode: 'number' }).notNull(),
    ref: text('ref'),
    private: boolean('private').notNull(),
    commit: text('commit').notNull(),
    readAt: at('read_at').notNull(),
    /** factory-spec's `Marketplace`, the problems of the read, and the installs' latest, as JSON. */
    marketplace: text('marketplace').notNull(),
    problems: text('problems').notNull(),
    latest: text('latest').notNull(),
    addedBy: text('added_by').notNull(),
    addedAt: at('added_at').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'plugin_marketplace_pk',
      columns: [table.workspaceId, table.marketplaceId],
    }),
    uniqueIndex('plugin_marketplace_repository').on(table.workspaceId, table.repositoryKey),
  ],
);

/**
 * A plugin installed for the workspace: where its files came from (a repository, a commit and a
 * folder), what that folder held (`digest`) and what it was read as, as JSON. `name` is the one its
 * marketplace lists it under, once per marketplace. Its marketplace stays while it is installed.
 */
export const pluginInstalls = pgTable(
  'plugin_install',
  {
    workspaceId: text('workspace_id').notNull(),
    installId: text('install_id').notNull(),
    marketplaceId: text('marketplace_id').notNull(),
    name: text('name').notNull(),
    repository: text('repository').notNull(),
    commit: text('commit').notNull(),
    path: text('path').notNull(),
    digest: text('digest').notNull(),
    plugin: text('plugin').notNull(),
    installedBy: text('installed_by').notNull(),
    installedAt: at('installed_at').notNull(),
  },
  (table) => [
    primaryKey({ name: 'plugin_install_pk', columns: [table.workspaceId, table.installId] }),
    foreignKey({
      name: 'plugin_install_marketplace_fk',
      columns: [table.workspaceId, table.marketplaceId],
      foreignColumns: [pluginMarketplaces.workspaceId, pluginMarketplaces.marketplaceId],
    }),
    uniqueIndex('plugin_install_name').on(table.workspaceId, table.marketplaceId, table.name),
  ],
);

/** A file kept of an installed plugin, by its path in the plugin. `content` is null for one that is not text. */
export const pluginFiles = pgTable(
  'plugin_file',
  {
    workspaceId: text('workspace_id').notNull(),
    installId: text('install_id').notNull(),
    path: text('path').notNull(),
    content: text('content'),
  },
  (table) => [
    primaryKey({
      name: 'plugin_file_pk',
      columns: [table.workspaceId, table.installId, table.path],
    }),
    foreignKey({
      name: 'plugin_file_install_fk',
      columns: [table.workspaceId, table.installId],
      foreignColumns: [pluginInstalls.workspaceId, pluginInstalls.installId],
    }).onDelete('cascade'),
  ],
);
