import { randomUUID } from 'node:crypto';
import { entryDigest } from '@consola/factory-spec';
import type { MarketplaceEntry, Plugin } from '@consola/factory-spec';
import { memoryLog } from '@consola/logging/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCatalogStore } from './catalog/adapters/persistence/catalogStore.js';
import { readsAsAnyone, createPublicQuota } from './catalog/application/publicReads.js';
import { createPluginStore } from './company/adapters/persistence/plugins.js';
import type { PluginStore } from './company/application/pluginPorts.js';
import { INSTALLED_MAX, installFactsOf, neededBy } from './company/domain/plugins.js';
import type { ApprovedInstall } from './company/domain/plugins.js';
import { withPluginSyncLock } from './compose.js';
import { migrateDatabase, openDatabase } from './persistence/database.js';
import type { OpenDatabase } from './persistence/database.js';

/*
 * What only a real Postgres can show of the plugins' stores: several connections at once, which
 * PGlite has one of. Skipped unless `CLOUD_API_TEST_POSTGRES_URL` names a database made for this, one
 * whose name ends with `_test`: it is migrated, and rows are left in it.
 */

const url = process.env.CLOUD_API_TEST_POSTGRES_URL ?? '';
if (url !== '' && !/_test(?:\?|$)/.test(url)) {
  throw new Error('CLOUD_API_TEST_POSTGRES_URL names no database made for tests (`…_test`).');
}

const NOW = Date.UTC(2026, 11, 2, 9) / 1000;
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const ROUNDS = 40;
const MOST = { private: 30, links: 1000, unusedBefore: iso(0) };
const upTo = (count: number) => Array.from({ length: count }, (_, index) => index);

const PLUGIN: Plugin = {
  ...{ name: 'kit', description: '', keywords: [], dependencies: [], skills: [], commands: [] },
  ...{ agents: [], mcpServers: [], hooks: [], unused: [], problems: [] },
};

describe.skipIf(url === '')('the plugins’ stores, on Postgres', () => {
  let database: OpenDatabase;
  beforeAll(async () => {
    database = openDatabase(url, memoryLog().log);
    await migrateDatabase(database);
  });
  afterAll(() => database.close());

  describe('the catalog', () => {
    /** A folder's answer, whose files every repository shares, so syncs meet on the same rows. */
    const anyone = () =>
      readsAsAnyone(
        {
          clock: { nowSeconds: () => NOW },
          reader: {
            resolve: async () => ({ kind: 'not-found' }),
            isPublic: async () => ({ kind: 'not-found' }),
            readFolders: async (_repository, _commit, folders) => ({
              kind: 'read',
              folders: folders.map(({ path }) => ({
                ...{ ok: true, digest: path, leftOut: [] },
                files: {
                  texts: upTo(12).map((file) => ({ path: `f${file}`, content: `text ${file}` })),
                  binaries: [],
                },
              })),
            }),
          },
        },
        createPublicQuota({ nowSeconds: () => NOW }),
        'links',
      );

    it('keeps the same folders from many syncs at once, in any order, and cleans up meanwhile', async () => {
      const stores = upTo(4).map(() => createCatalogStore(database.catalog));
      const repository = `sprocket/${randomUUID()}`;
      const commit = 'c'.repeat(40);
      const paths = upTo(10).map((index) => `p${index}`);
      const keep = async (store: (typeof stores)[number], order: string[]) => {
        const wanted = order.map((path) => ({ path, keep: 'files' as const }));
        const read = await anyone().readFolders(repository, commit, wanted);
        if (read.kind === 'spent') throw new Error('spent');
        const readAt = iso(NOW);
        const content = {
          repository,
          commit,
          paths: order,
          read,
          readAt,
          repositoryId: 7,
          arePathsPublic: true,
        };
        await store.keepContent(content);
        await store.contentsKnown(order.map((path) => ({ repository, commit, path })));
      };
      const reversed = [...paths].reverse();
      for (const round of upTo(ROUNDS)) {
        await Promise.all([
          ...stores.map((store, at) => keep(store, at % 2 === 0 ? paths : reversed)),
          ...stores.map((store) =>
            store.dropUnused(
              { listings: [], contents: [] },
              { now: iso(NOW + round), before: iso(NOW + round) },
            ),
          ),
        ]);
      }
      await keep(stores[0] ?? createCatalogStore(database.catalog), paths);
      const digest = 'p0';
      const files = await stores[0]?.files({ repository, commit, path: 'p0', digest });
      expect(files?.texts).toHaveLength(12);
    });

    it('runs only one periodic sync round across concurrent connections via advisory lock', async () => {
      let entered!: () => void;
      const firstEntered = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let finish!: () => void;
      const firstDone = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const ran: string[] = [];

      const first = withPluginSyncLock(database.catalog, async () => {
        ran.push('first');
        entered();
        await firstDone;
      });
      await firstEntered;

      const second = await withPluginSyncLock(database.catalog, async () => {
        ran.push('second');
      });
      expect(second).toBe(false);
      expect(ran).toEqual(['first']);

      finish();
      expect(await first).toBe(true);

      const third = await withPluginSyncLock(database.catalog, async () => {
        ran.push('third');
      });
      expect(third).toBe(true);
      expect(ran).toEqual(['first', 'third']);
    });
  });

  describe('a workspace', () => {
    const HELD = { carried: 0, bytes: 0, digest: '' };

    async function workspace() {
      const workspaceId = randomUUID();
      const sourceId = randomUUID();
      const stores = upTo(4).map((): PluginStore => createPluginStore(database.company));
      const [store = createPluginStore(database.company)] = stores;
      const marketplace = { workspaceId, sourceId, ref: null, path: '', private: false };
      await store.insertSource(
        {
          ...marketplace,
          ...{
            repository: 'sprocket/market',
            repositoryId: 7,
            addedBy: 'ana',
            addedAt: iso(NOW),
            checkedAt: null,
          },
        },
        null,
        MOST,
      );
      const install = (name: string, over: Partial<ApprovedInstall> = {}): ApprovedInstall => {
        const entry: MarketplaceEntry = {
          ...{ name, description: '', keywords: [], manifest: {} },
          source: { kind: 'path', path: name },
        };
        return {
          ...{ workspaceId, sourceId, name, installId: randomUUID(), home: 'public' },
          ...{ repository: 'sprocket/market', commit: 'c'.repeat(40), path: name, ...HELD },
          ...{ marketplaceRepository: 'sprocket/market', forRunDigest: '', entry, plugin: PLUGIN },
          ...{ entryDigest: entryDigest(entry), facts: installFactsOf(PLUGIN) },
          ...{ installedBy: 'ana', installedAt: iso(NOW) },
          ...over,
        };
      };
      const at = (most: Partial<typeof INSTALLED_MAX> = {}, relies: string[] = []) => ({
        ...{ source: null, privateList: null, relies },
        most: { ...INSTALLED_MAX, ...most },
      });
      const held = () => store.installs(workspaceId);
      return { workspaceId, sourceId, stores, store, install, at, held };
    }

    it.each([
      ['how many', { installs: 5 }, {}],
      ['what they hold for agents', { carried: 500 }, { carried: 100 }],
    ])('never has more than it may from installs at once: %s', async (_what, most, over) => {
      const { stores, install, at, held } = await workspace();
      const answers = await Promise.all(
        upTo(20).map((index) =>
          stores[index % stores.length]?.insertInstalls([install(`k${index}`, over)], at(most)),
        ),
      );
      expect(answers.filter((answer) => answer === 'inserted')).toHaveLength(5);
      expect(answers.filter((answer) => answer === 'full')).toHaveLength(15);
      expect(await held()).toHaveLength(5);
    });

    it('never loses a plugin one installed at the same moment needs', async () => {
      const { workspaceId, sourceId, stores, store, install, at, held } = await workspace();
      for (const round of upTo(ROUNDS)) {
        const needed = install(`needed-${round}`);
        const needing = install(`needing-${round}`, {
          facts: { ...installFactsOf(PLUGIN), dependencies: [{ name: needed.name }] },
        });
        await store.insertInstalls([needed], at({ installs: 1000 }));
        const market = {
          ...{ workspaceId, sourceId, repository: 'sprocket/market', repositoryId: 7 },
          ...{
            ref: null,
            path: '',
            private: false,
            addedBy: 'ana',
            addedAt: iso(NOW),
            checkedAt: null,
            isLost: false,
          },
          listing: {
            ...{ commit: '', readAt: iso(NOW), pluginCount: 0, problems: [], entries: {} },
            marketplace: { name: 'market', description: '', plugins: [] },
            sync: {
              ...{ state: 'ok' as const, problem: null, syncedAt: null, syncedCommit: null },
              ...{ nextSyncAt: null, startedAt: null },
            },
          },
        };
        const [inserted, removed] = await Promise.all([
          stores[1]?.insertInstalls([needing], at({ installs: 1000 }, [needed.installId])),
          stores[2]?.removeInstall(
            workspaceId,
            needed.installId,
            (installs) => neededBy(needed, { sources: [market], installs }).length > 0,
          ),
        ]);
        // One of the two, whichever came first.
        expect([
          ['inserted', 'needed'],
          ['changed', 'removed'],
        ]).toContainEqual([inserted, removed]);
        const names = new Set((await held()).map((each) => each.name));
        expect(names.has(needing.name)).toBe(names.has(needed.name));
      }
    });

    it('never has more links than it may from lookups at once', async () => {
      const { workspaceId, stores, store } = await workspace();
      const most = { ...MOST, links: 5 };
      const answers = await Promise.all(
        upTo(20).map((index) =>
          stores[index % stores.length]?.insertSource(
            {
              ...{ workspaceId, sourceId: randomUUID(), repository: `sprocket/link-${index}` },
              ...{ repositoryId: 2000 + index, ref: null, path: '', private: false },
              ...{ addedBy: 'ana', addedAt: iso(NOW), checkedAt: null },
            },
            null,
            most,
          ),
        ),
      );
      // It has one already.
      expect(answers.filter((answer) => answer?.kind === 'inserted')).toHaveLength(4);
      expect(answers.filter((answer) => answer?.kind === 'full')).toHaveLength(16);
      expect((await store.everything(workspaceId)).sources).toHaveLength(5);
    });

    it('never loses a source that is installed from as it is cleaned up', async () => {
      const { workspaceId, stores, store, install, at, held } = await workspace();
      for (const round of upTo(ROUNDS)) {
        const source = {
          ...{ workspaceId, sourceId: randomUUID(), repository: 'sprocket/linked' },
          ...{ repositoryId: 1000 + round, ref: null, path: '', private: false },
          ...{ addedBy: 'ana', addedAt: iso(NOW), checkedAt: null },
        };
        await store.insertSource(source, null, MOST);
        const one = { ...install(`linked-${round}`), sourceId: source.sourceId };
        const [inserted] = await Promise.all([
          stores[1]?.insertInstalls([one], at({ installs: 1000 })),
          stores[2]?.dropUnusedSources(iso(NOW + 1)),
          stores[3]?.dropUnusedSources(iso(NOW + 1)),
        ]);
        // Whichever came first: the install has its source, or there is neither.
        const { sources } = await store.everything(workspaceId);
        const isThere = sources.some((each) => each.sourceId === source.sourceId);
        const isInstalled = (await held()).some((each) => each.installId === one.installId);
        expect([inserted, isInstalled]).toEqual(isThere ? ['inserted', true] : ['changed', false]);
      }
    });

    it('installs, updates and removes at once, and nothing waits in a circle', async () => {
      const { workspaceId, stores, store, install, at } = await workspace();
      for (const round of upTo(ROUNDS)) {
        const one = install(`a-${round}`);
        const two = install(`b-${round}`);
        await store.insertInstalls([one, two], at({ installs: 1000 }));
        const answers = await Promise.all([
          stores[0]?.replaceInstall({ ...one, commit: 'd'.repeat(40) }, [install(`c-${round}`)], {
            ...at({ installs: 1000 }),
            fromCommit: one.commit,
          }),
          stores[1]?.removeInstall(workspaceId, two.installId, () => false),
          stores[2]?.insertInstalls([install(`d-${round}`)], at({ installs: 1000 })),
          stores[3]?.removeInstall(workspaceId, one.installId, () => false),
        ]);
        expect(['replaced', 'changed']).toContain(answers[0]);
        expect(answers.slice(1)).toEqual(['removed', 'inserted', 'removed']);
      }
    });
  });
});
