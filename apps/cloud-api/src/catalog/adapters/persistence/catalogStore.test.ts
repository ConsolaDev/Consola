import type { Plugin } from '@consola/factory-spec';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { keptOf } from '../../../shared/pluginRoom.js';
import { folderKey } from '../../../shared/pluginSync.js';
import type { SyncFolder, WrittenRow } from '../../../shared/pluginSync.js';
import type { CatalogStore, FoldersAnswer, PublicList } from '../../application/ports.js';
import { createPublicQuota, readsAsAnyone } from '../../application/publicReads.js';
import type { ContentKey } from '../../domain/catalog.js';
import { createCatalogStore } from './catalogStore.js';
import { publicPluginEntries, publicPluginFiles, publicPlugins } from './catalogTables.js';
import type { Database } from './database.js';
import { openCatalogDatabase } from './database.test-helpers.js';

let database: { db: Database; close(): Promise<void> };
let store: CatalogStore;

beforeAll(async () => {
  database = await openCatalogDatabase();
});
afterAll(() => database.close());
beforeEach(async () => {
  await database.db.execute(
    sql.raw('truncate public_plugin_listing, public_plugin, public_plugin_file cascade'),
  );
  store = createCatalogStore(database.db);
});

const NOW = Date.UTC(2026, 11, 2, 9) / 1000;
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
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

/** Reads with no credential, of the folders each test says: the only answers the store takes. */
const readerOfAnyone = () =>
  readsAsAnyone(
    {
      reader: {
        resolve: async () => ({ kind: 'not-found' }),
        isPublic: async () => ({ kind: 'not-found' }),
        async readFolders(_repository, commit, folders): Promise<FoldersAnswer> {
          return {
            kind: 'read',
            folders: folders.map(({ path }) => ({
              ok: true,
              digest: `${commit} ${path}`,
              files: {
                texts: [
                  { path: 'a.md', content: path.padEnd(sizeOf(path), path).slice(0, sizeOf(path)) },
                ],
                binaries: [],
              },
              leftOut: [],
            })),
          };
        },
      },
      clock: { nowSeconds: () => NOW },
    },
    createPublicQuota({ nowSeconds: () => NOW }),
    'links',
  );

describe('what a public marketplace makes the catalog keep', () => {
  const LISTINGS = [1, 2];
  const MOST = { stored: 1500, workspaceStored: 1500 };
  let seed: number;
  const random = (below: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % below;
  };

  async function listOf(repositoryId: number, commit: string): Promise<PublicList> {
    const repository = `sprocket/l${repositoryId}`;
    // A new reader each time would count afresh: the proof is what the store checks.
    const fresh = readsAsAnyone(
      {
        reader: {
          resolve: async () => ({ kind: 'not-found' }),
          isPublic: async () => ({ kind: 'not-found' }),
          readFolders: async () => ({ kind: 'read', folders: [] }),
        },
        clock: { nowSeconds: () => NOW },
      },
      createPublicQuota({ nowSeconds: () => NOW }),
      'links',
    );
    const proof = await fresh.readFolders(repository, commit, []);
    if (proof.kind === 'spent') throw new Error('spent');
    const marketplace = { name: repository, description: '', plugins: [] };
    return { repositoryId, repository, commit, readAt: iso(NOW), marketplace, problems: [], proof };
  }

  it.each([1, 2, 3, 4, 5, 6])(
    'stays within its limit after every save and cleanup, which drops exactly what nothing keeps (%s)',
    async (start) => {
      seed = start * 104_729;
      for (const repositoryId of LISTINGS) {
        const list = await listOf(repositoryId, 'c0');
        await store.createListing({ repositoryId, ref: null, path: '' }, list, list.readAt);
      }
      const installed: ContentKey[] = [];
      for (let round = 0; round < 8; round++) {
        const repositoryId = LISTINGS[random(2)] ?? 1;
        const key = { repositoryId, ref: null, path: '' };
        const at = NOW + round * 100;
        const started = await store.startSync(key, { now: iso(at), cutOff: iso(at - 10) });
        if (started.kind !== 'started') throw new Error(started.kind);
        const before = new Map(
          (await database.db.select().from(publicPluginEntries))
            .filter((row) => row.repositoryId === repositoryId)
            .map((row) => [row.name, row.state]),
        );
        const written = new Map<string, WrittenRow<Plugin>>();
        for (let entry = 0; entry < 8; entry++) {
          const path = `f${random(12)}`;
          const folder: SyncFolder =
            random(3) === 0
              ? { home: 'public', repository: 'sprocket/open', commit: 'shared', path }
              : {
                  home: 'public',
                  repository: `sprocket/l${repositoryId}`,
                  commit: `c${round}`,
                  path,
                };
          const { repository, commit } = folder;
          const read = await readerOfAnyone().readFolders(repository, commit, [
            { path, keep: 'files' },
          ]);
          if (read.kind === 'spent') throw new Error('spent');
          await store.keepContent({
            repository,
            commit,
            paths: [path],
            read,
            readAt: iso(at),
            repositoryId: 7,
            arePathsPublic: true,
          });
          const bytes = sizeOf(path);
          if (random(4) === 0) {
            written.set(`e${entry}`, { state: 'refused', problem: 'No.', folder, bytes });
          } else {
            const digest = `${commit} ${path}`;
            written.set(`e${entry}`, { state: 'ready', folder, digest, bytes, summary: PLUGIN });
          }
        }
        await store.saveSync(key, started.startedAt, {
          list: await listOf(repositoryId, `c${round}`),
          written,
          unchanged: [],
          kept: [...before.keys()].filter((name) => !written.has(name)),
          mayStay: [...written.keys()].filter((name) => before.get(name) === 'ready'),
          dropped: [],
          noRoom: [],
          most: MOST,
          now: iso(at),
          nextSyncAt: iso(at + 100),
          cut: null,
          isRoundOver: true,
        });
        const rows = await database.db.select().from(publicPluginEntries);
        const ready = rows.filter((row) => row.state === 'ready');
        const row = ready[random(Math.max(1, ready.length))];
        if (row && random(2) === 0) {
          const { repository, commit, path } = row;
          installed.push({ repository: repository ?? '', commit: commit ?? '', path: path ?? '' });
        }
        // Marked as unused, then dropped once unused that long.
        const used = {
          listings: LISTINGS.map((id) => ({ repositoryId: id, ref: null, path: '' })),
          contents: installed,
        };
        await store.dropUnused(used, { now: iso(at), before: iso(at - 1) });
        await store.dropUnused(used, { now: iso(at + 1), before: iso(at + 1) });

        const entries = (await database.db.select().from(publicPluginEntries)).map((each) => ({
          repositoryId: each.repositoryId,
          key: folderKey({
            repository: each.repository ?? '',
            commit: each.commit ?? '',
            path: each.path ?? '',
          }),
          bytes: each.bytes ?? 0,
          keeps: each.state === 'ready',
        }));
        for (const id of LISTINGS) {
          const its = keptOf(entries.filter((each) => each.repositoryId === id));
          expect(its.bytes).toBeLessThanOrEqual(MOST.stored);
          // Every refused plugin's files are gone, so none counts.
          expect([...its.pending.keys()]).toEqual([]);
        }
        const { kept } = keptOf([
          ...entries,
          ...installed.map((each) => ({ key: folderKey(each), bytes: 0, keeps: true })),
        ]);
        const folders = await database.db.select().from(publicPlugins);
        const held = folders
          .filter((each) => each.state === 'read')
          .map((each) =>
            folderKey({ repository: each.repositoryKey, commit: each.commit, path: each.path }),
          );
        expect(held.sort()).toEqual([...kept.keys()].sort());
        const texts = await database.db.select().from(publicPluginFiles);
        const stored = texts.reduce((total, text) => total + text.bytes, 0);
        const counted = folders.reduce((total, each) => total + each.bytes, 0);
        expect(stored).toBeLessThanOrEqual(counted);
      }
    },
  );
});

describe('a list', () => {
  const key = { repositoryId: 5, ref: null, path: '' };
  const listWith = async (commit: string, names: readonly string[]): Promise<PublicList> => {
    const repository = 'sprocket/list';
    const proof = await readerOfAnyone().readFolders(repository, commit, []);
    if (proof.kind === 'spent') throw new Error('spent');
    const plugins = names.map((name) => ({
      ...{ name, description: `The ${name} plugin.`, keywords: [], manifest: { name } },
      source: { kind: 'path' as const, path: name },
    }));
    const marketplace = { name: 'tools', description: 'Tools', plugins };
    return {
      ...{
        repositoryId: 5,
        repository,
        commit,
        readAt: iso(NOW),
        marketplace,
        problems: [],
        proof,
      },
    };
  };
  const shown = async (names?: readonly string[]) => {
    const listing = await store.listing(key, names);
    return {
      name: listing?.marketplace.name,
      count: listing?.pluginCount,
      plugins: listing?.marketplace.plugins.map((each) => each.name),
    };
  };

  it('is read whole in its own order, or only the plugins named, or none of them', async () => {
    const many = Array.from({ length: 1200 }, (_, index) => `p${1200 - index}`);
    const list = await listWith('c1', many);
    await store.createListing(key, list, iso(NOW));
    expect((await store.listing(key))?.marketplace).toEqual(list.marketplace);
    expect(await shown()).toMatchObject({ count: 1200, plugins: many });
    expect(await shown(['p7', 'p900', 'nowhere'])).toEqual({
      ...{ name: 'tools', count: 1200, plugins: ['p900', 'p7'] },
    });
    expect(await shown([])).toEqual({ name: 'tools', count: 1200, plugins: [] });

    // Several at once, each as much as is asked for.
    const other = { ...key, path: 'folder' };
    await store.createListing(other, await listWith('c1', ['p7']), iso(NOW));
    const parts = await store.listings([
      { ...key, names: ['p1'] },
      { ...other, names: null },
      { ...key, repositoryId: 6, names: null },
    ]);
    expect(
      parts
        .map(({ path, marketplace }) => [path, marketplace.plugins.map((each) => each.name)])
        .sort(([a = ''], [b = '']) => (a < b ? -1 : 1)),
    ).toEqual([
      ['', ['p1']],
      ['folder', ['p7']],
    ]);
  });

  it('is kept as it is when it is looked up again, and whole as a sync reads it again', async () => {
    await store.createListing(key, await listWith('c1', ['a', 'b']), iso(NOW));
    await store.createListing(key, await listWith('c2', ['c']), iso(NOW));
    expect(await shown()).toMatchObject({ count: 2, plugins: ['a', 'b'] });
    const started = await store.startSync(key, { now: iso(NOW), cutOff: iso(NOW - 10) });
    if (started.kind !== 'started') throw new Error(started.kind);
    await store.saveSync(key, started.startedAt, {
      list: await listWith('c3', ['b', 'd', 'a']),
      ...{ written: new Map(), unchanged: [], kept: [], mayStay: [], dropped: [], noRoom: [] },
      most: { stored: 1, workspaceStored: 1 },
      ...{ now: iso(NOW), nextSyncAt: iso(NOW), cut: null, isRoundOver: true },
    });
    expect(await shown()).toMatchObject({ count: 3, plugins: ['b', 'd', 'a'] });
  });
});
