import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { keptOf } from '../../../shared/pluginRoom.js';
import { folderKey } from '../../../shared/pluginSync.js';
import type { SyncFolder, WrittenRow } from '../../../shared/pluginSync.js';
import type { Plugin } from '@consola/factory-spec';
import type { PluginStore, PrivateKey } from '../../application/pluginPorts.js';
import { installFactsOf } from '../../domain/plugins.js';
import type { ApprovedInstall } from '../../domain/plugins.js';
import type { OpenDatabase } from './database.js';
import { openTestDatabase } from './database.test-helpers.js';
import { createPluginCatalogUse, createPluginStore } from './plugins.js';
import { pluginContents, pluginEntries, pluginInstalls, pluginTexts } from './pluginTables.js';

let database: OpenDatabase;
let store: PluginStore;

beforeAll(async () => {
  database = await openTestDatabase();
});
afterAll(() => database.close());
beforeEach(async () => {
  await database.db.execute(sql.raw('truncate plugin_install, plugin_marketplace cascade'));
  store = createPluginStore(database.db);
});

const NOW = Date.UTC(2026, 11, 2, 9) / 1000;
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const WORKSPACE = 'sprocket';

/** A marketplace's own folder, or the catalog's, each with a size of its own. */
const sizeOf = (path: string) => (Number(path.slice(1)) * 37) % 400;
const PLUGIN: Plugin = {
  name: 'kit',
  description: '',
  keywords: [],
  dependencies: [],
  skills: [],
  commands: [],
  agents: [],
  mcpServers: [],
  hooks: [],
  unused: [],
  problems: [],
};

describe('what a workspace makes Consola keep', () => {
  const MARKETPLACES = ['m1', 'm2'];
  const MOST = { stored: 1500, workspaceStored: 2400 };
  let seed: number;
  const random = (below: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % below;
  };

  async function addMarketplaces() {
    for (const [index, marketplaceId] of MARKETPLACES.entries()) {
      const added = {
        workspaceId: WORKSPACE,
        marketplaceId,
        repository: `sprocket/${marketplaceId}`,
        repositoryId: index + 1,
        ref: null,
        private: true,
        addedBy: 'ana',
        addedAt: iso(NOW),
      };
      const list = listOf(marketplaceId, 0);
      await store.insertMarketplace(added, list, 10);
    }
  }

  const listOf = (marketplaceId: string, commit: number) => ({
    repository: `sprocket/${marketplaceId}`,
    repositoryId: MARKETPLACES.indexOf(marketplaceId) + 1,
    installationId: 41,
    commit: `c${commit}`,
    readAt: iso(NOW),
    marketplace: { name: marketplaceId, description: '', plugins: [] },
    problems: [],
  });

  const folderOf = (marketplaceId: string, commit: number): SyncFolder => {
    const path = `f${random(12)}`;
    return random(3) === 0
      ? { home: 'public', repository: 'sprocket/open', commit: 'shared', path }
      : { home: 'private', repository: `sprocket/${marketplaceId}`, commit: `c${commit}`, path };
  };

  /** Stores the marketplace's own folders as a sync downloads them, before it saves. */
  async function download(key: PrivateKey, folders: readonly SyncFolder[], at: number) {
    for (const folder of folders) {
      if (folder.home === 'public') continue;
      const { commit, path } = folder;
      const content = path.padEnd(sizeOf(path), path) || '';
      const files = {
        texts: [{ path: 'a.md', content: content.slice(0, sizeOf(path)) }],
        binaries: [],
      };
      const read = { ok: true as const, files, digest: `${commit} ${path}`, leftOut: [] };
      await store.keepContent(key, {
        commit,
        paths: [path],
        read: { kind: 'read', folders: [read] },
        readAt: iso(at),
      });
    }
  }

  /** What each entry and install names now, read straight from the tables, for the rule. */
  async function ruleOf() {
    const entries = await database.db.select().from(pluginEntries);
    const installs = await database.db.select().from(pluginInstalls);
    const keyOf = (row: {
      marketplaceId: string;
      home: string | null;
      repository: string | null;
      commit: string | null;
      path: string | null;
    }) =>
      row.home === 'private'
        ? `own ${row.marketplaceId} ${row.commit} ${row.path}`
        : `public ${folderKey({ repository: row.repository ?? '', commit: row.commit ?? '', path: row.path ?? '' })}`;
    const namings = [
      ...entries
        .filter((row) => row.path !== null)
        .map((row) => ({
          marketplaceId: row.marketplaceId,
          key: keyOf(row),
          bytes: row.bytes ?? 0,
          keeps: row.state === 'ready',
        })),
      ...installs.map((row) => ({
        marketplaceId: row.marketplaceId,
        key: keyOf(row),
        bytes: row.bytes,
        keeps: true,
      })),
    ];
    return { all: keptOf(namings), namings };
  }

  const install = (marketplaceId: string, folder: SyncFolder, at: number): ApprovedInstall => ({
    workspaceId: WORKSPACE,
    installId: `i${at}`,
    marketplaceId,
    name: `n${at}`,
    ...folder,
    digest: `${folder.commit} ${folder.path}`,
    bytes: sizeOf(folder.path),
    marketplaceRepository: 'sprocket/claude-code-marketplace',
    forRunDigest: '0'.repeat(64),
    carried: 0,
    entryDigest: '0'.repeat(64),
    facts: installFactsOf(PLUGIN),
    entry: {
      name: `n${at}`,
      description: '',
      keywords: [],
      source: { kind: 'path', path: '' },
      manifest: {},
    },
    plugin: PLUGIN,
    installedBy: 'ana',
    installedAt: iso(NOW),
  });

  it.each([1, 2, 3, 4, 5, 6])(
    'stays within its limits after every save and cleanup, which drops exactly what nothing keeps (%s)',
    async (start) => {
      seed = start * 7919;
      await addMarketplaces();
      for (let round = 0; round < 8; round++) {
        const marketplaceId = MARKETPLACES[random(2)] ?? 'm1';
        const key = { workspaceId: WORKSPACE, marketplaceId };
        const at = NOW + round * 100;
        const started = await store.startSync(key, { now: iso(at), cutOff: iso(at - 10) });
        if (started.kind !== 'started') throw new Error(started.kind);
        const before = new Map(
          (await database.db.select().from(pluginEntries))
            .filter((row) => row.marketplaceId === marketplaceId)
            .map((row) => [row.name, row.state]),
        );
        const written = new Map<string, WrittenRow<Plugin>>();
        for (let entry = 0; entry < 8; entry++) {
          const folder = folderOf(marketplaceId, round);
          const bytes = sizeOf(folder.path);
          if (random(4) === 0) {
            written.set(`e${entry}`, { state: 'refused', problem: 'No.', folder, bytes });
          } else {
            const digest = `${folder.commit} ${folder.path}`;
            written.set(`e${entry}`, { state: 'ready', folder, digest, bytes, summary: PLUGIN });
          }
        }
        const kept = [...before.keys()].filter((name) => !written.has(name));
        await download(
          key,
          [...written.values()].flatMap((row) => row.folder ?? []),
          at,
        );
        await store.saveSync(key, started.startedAt, {
          list: listOf(marketplaceId, round),
          written,
          unchanged: [],
          kept,
          mayStay: [...written.keys()].filter((name) => before.get(name) === 'ready'),
          dropped: [],
          noRoom: [],
          most: MOST,
          now: iso(at),
          nextSyncAt: iso(at + 100),
          cut: null,
        });
        if (random(2) === 0) {
          const rows = await database.db.select().from(pluginEntries);
          const ready = rows.filter((row) => row.state === 'ready' && row.home === 'private');
          const row = ready[random(Math.max(1, ready.length))];
          if (row) {
            const folder: SyncFolder = {
              home: 'private',
              repository: row.repository ?? '',
              commit: row.commit ?? '',
              path: row.path ?? '',
            };
            await database.db
              .insert(pluginInstalls)
              .values(installRowOf(install(row.marketplaceId, folder, at)));
          }
        }
        await store.dropUnused(iso(at + 1));

        const { all, namings } = await ruleOf();
        expect(all.bytes).toBeLessThanOrEqual(MOST.workspaceStored);
        for (const each of MARKETPLACES) {
          const its = keptOf(namings.filter((naming) => naming.marketplaceId === each));
          expect(its.bytes).toBeLessThanOrEqual(MOST.stored);
        }
        const contents = await database.db.select().from(pluginContents);
        const readKeys = contents
          .filter((row) => row.state === 'read')
          .map((row) => `own ${row.marketplaceId} ${row.commit} ${row.path}`);
        const own = [...all.kept.keys()].filter((each) => each.startsWith('own '));
        expect(readKeys.sort()).toEqual(own.sort());
        // The catalog is told exactly the public folders that are kept.
        const inUse = await createPluginCatalogUse(database.db).contentsInUse();
        const open = [...all.kept.keys()].filter((each) => each.startsWith('public '));
        expect([...new Set(inUse.map((each) => `public ${folderKey(each)}`))].sort()).toEqual(
          open.sort(),
        );
        const stored = (await database.db.select().from(pluginTexts)).reduce(
          (total, row) => total + row.bytes,
          0,
        );
        expect(stored).toBeLessThanOrEqual(all.bytes);
      }
    },
  );
});

/** An install's row, as the store writes one. */
function installRowOf(install: ApprovedInstall): typeof pluginInstalls.$inferInsert {
  return {
    ...install,
    repositoryKey: install.repository.toLowerCase(),
    facts: JSON.stringify(install.facts),
    entry: JSON.stringify(install.entry),
    plugin: JSON.stringify(install.plugin),
    installedAt: new Date(install.installedAt),
  };
}
