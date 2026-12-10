import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLanes } from '../../shared/lanes.js';
import { folderKey, SYNC_CUT_OFF_SECONDS, UNUSED_GRACE_SECONDS } from '../../shared/pluginSync.js';
import type { SyncLimits } from '../../shared/pluginSync.js';
import { createCatalogStore } from '../adapters/persistence/catalogStore.js';
import {
  publicPluginFiles,
  publicPluginListings,
  publicPlugins,
} from '../adapters/persistence/catalogTables.js';
import type { Database } from '../adapters/persistence/database.js';
import { openCatalogDatabase } from '../adapters/persistence/database.test-helpers.js';
import { KEPT_LIST_UNREAD, KEPT_LISTS } from '../../shared/pluginLists.js';
import { PRIVATE_ELSEWHERE } from '../../shared/pluginPlace.js';
import { AUTHENTICATED_PUBLIC_READS, LINKS_PER_ROUND, PUBLIC_READS } from '../domain/catalog.js';
import type { CatalogKey, ContentKey } from '../domain/catalog.js';
import { createCatalog } from './catalog.js';
import { fakePublicGitHub, marketplaceFile, pluginFiles } from './catalog.test-helpers.js';
import type { CatalogStore, FoldersAnswer, PublicContent, ReadAsAnyone } from './ports.js';

// The use cases on the real store, over a GitHub that holds public repositories.

const REPOSITORY = 'sprocket/claude-code-marketplace';
const SPROCKET = { workspace: 'sprocket', person: 'ada' };
const UMBRELLA = { workspace: 'umbrella', person: 'grace' };

let database: { db: Database; close(): Promise<void> };
let gitHub: ReturnType<typeof fakePublicGitHub>;
let store: CatalogStore;
let now: number;
let added: Array<CatalogKey & { repository: string; isInstalled?: boolean }>;
let installed: ContentKey[];
/** The entries some workspace installed: all of every list, unless a test says which. */
let wanted: string[] | null;
let reported: MemoryLog;

beforeAll(async () => {
  database = await openCatalogDatabase();
});
afterAll(() => database.close());

beforeEach(async () => {
  await database.db.execute(
    sql.raw(
      'truncate public_plugin_listing, public_plugin, public_plugin_file, public_plugin_repository cascade',
    ),
  );
  gitHub = fakePublicGitHub();
  store = createCatalogStore(database.db);
  now = Date.UTC(2026, 11, 2, 9) / 1000;
  added = [];
  installed = [];
  wanted = null;
  reported = memoryLog();
});

/** A catalog of a process of its own: what it holds in memory is its own too. */
const catalogOf = (limits: Partial<SyncLimits> = {}) =>
  createCatalog(
    {
      reader: gitHub.reader,
      store,
      users: {
        listingsInUse: async () => added.map((each) => ({ isInstalled: true, ...each })),
        installedEntries: async () => wanted ?? gitHub.everyName(),
        contentsInUse: async () => installed,
      },
      clock: { nowSeconds: () => now },
      run: createLanes(3),
      log: reported.log,
    },
    limits,
  );

type Catalog = ReturnType<typeof catalogOf>;

/** A workspace's link: what it found, kept as used, and then synced. */
async function open(catalog: Catalog, repository = REPOSITORY, asker = SPROCKET) {
  const found = await catalog.lookUp(repository, null, '', asker);
  if (found.kind !== 'found') throw new Error(`lookUp answered ${JSON.stringify(found)}`);
  await found.synced;
  const key = { repositoryId: found.repositoryId, ref: null, path: '' };
  if (!added.some((each) => each.repositoryId === key.repositoryId)) {
    added.push({ ...key, repository: found.repository });
  }
  return { key, synced: await catalog.refresh({ ...key, repository: found.repository }, asker) };
}

const listingOf = async (key: CatalogKey) => {
  const listing = await store.listing(key);
  if (!listing) throw new Error('The catalog holds no such listing.');
  return listing;
};

const statesOf = async (key: CatalogKey) =>
  Object.fromEntries(
    Object.entries((await listingOf(key)).entries).map(([name, entry]) => [name, entry.state]),
  );

const tools = (names: string[], skill?: string) => ({
  ...marketplaceFile(names.map((name) => ({ name }))),
  ...Object.assign({}, ...names.map((name) => pluginFiles(`plugins/${name}`, name, skill))),
});

const filesKept = async () => (await database.db.select().from(publicPluginFiles)).length;

describe('a public marketplace', () => {
  it('is stored once for every workspace that adds it', async () => {
    gitHub.repository(REPOSITORY, tools(['review-kit', 'notes']));
    const catalog = catalogOf();
    const { key, synced } = await open(catalog);
    expect(synced).toEqual({ kind: 'synced', cut: false });
    expect(await statesOf(key)).toEqual({ 'review-kit': 'ready', notes: 'ready' });
    gitHub.askedSince();

    const again = await open(catalog, REPOSITORY, UMBRELLA);
    expect(again).toEqual({ key, synced: { kind: 'busy' } });
    // Only the repository's id was asked, which the workspace keeps.
    expect(gitHub.askedSince()).toEqual([`resolve ${REPOSITORY}`]);
    expect(await database.db.select().from(publicPluginListings)).toHaveLength(1);
  });

  it('syncs at most once in ten minutes, whichever workspace presses Refresh', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    const commit = push(tools(['notes', 'review-kit']));
    const listing = { ...key, repository: REPOSITORY };
    gitHub.askedSince();
    now += 599;
    expect(await catalog.refresh(listing, UMBRELLA)).toEqual({ kind: 'busy' });
    expect(gitHub.askedSince()).toEqual([]);
    now += 1;
    expect(await catalog.refresh(listing, UMBRELLA)).toEqual({ kind: 'synced', cut: false });
    expect(await catalog.refresh(listing, SPROCKET)).toEqual({ kind: 'busy' });
    expect((await listingOf(key)).commit).toBe(commit);
  });

  it('is answered with the commit GitHub has, whether or not its list was read there', async () => {
    const { push, repository } = gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    const first = repository.main;
    const lookUp = () => catalog.lookUp(REPOSITORY, null, '', UMBRELLA);
    expect(await lookUp()).toMatchObject({ kind: 'found', commit: first });
    const commit = push(tools(['notes', 'review-kit']));
    // A sync began within ten minutes, so it is not read again yet.
    expect(await lookUp()).toMatchObject({ kind: 'found', commit });
    expect((await listingOf(key)).commit).toBe(first);
    now += 600;
    const found = await lookUp();
    expect(found).toMatchObject({ kind: 'found', commit });
    if (found.kind === 'found') await found.synced;
    expect((await listingOf(key)).commit).toBe(commit);
  });

  it('downloads only what is not stored, and reads again only what changed', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes', 'review-kit']));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    gitHub.askedSince();
    now += 600;
    await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    expect(gitHub.askedSince()).toEqual([`resolve ${REPOSITORY}`]);
    push(tools(['notes', 'review-kit'], 'Another text.'));
    now += 600;
    await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    const ready = await store.ready(key, ['notes'], (await listingOf(key)).commit);
    expect(ready.get('notes')?.summary.skills[0]?.description).toBe('Another text.');
  });

  it('keeps a text once, however many plugins and commits hold it', async () => {
    const same = {
      ...marketplaceFile([{ name: 'one' }, { name: 'two' }]),
      'plugins/one/skills/a/SKILL.md': '---\nname: a\ndescription: A.\n---\n',
      'plugins/two/skills/a/SKILL.md': '---\nname: a\ndescription: A.\n---\n',
    };
    gitHub.repository(REPOSITORY, same);
    await open(catalogOf());
    expect(await filesKept()).toBe(1);
    expect(await database.db.select().from(publicPlugins)).toHaveLength(2);
  });

  it('that turns private stops syncing, says so, and keeps what it stored', async () => {
    const { repository } = gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    repository.private = true;
    now += 600;
    expect(await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET)).toEqual({
      kind: 'failed',
      failure: { kind: 'not-found' },
    });
    const listing = await listingOf(key);
    expect(listing.sync).toMatchObject({
      state: 'failed',
      problem: expect.stringContaining('it is gone, or private'),
    });
    expect(listing.entries.notes?.state).toBe('ready');
    expect(await catalog.lookUp(REPOSITORY, null, '', UMBRELLA)).toEqual({ kind: 'not-found' });
  });

  it('renamed is the same one, and another of its old name is not', async () => {
    const { repository } = gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    repository.formerNames = [REPOSITORY];
    repository.name = 'sprocket/renamed';
    now += 600;
    await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    expect((await listingOf(key)).repository).toBe('sprocket/renamed');

    // Someone makes another under its old name, and the first is gone.
    const taken = gitHub.repository(REPOSITORY, tools(['impostor']));
    const opened = await open(catalog, REPOSITORY, UMBRELLA);
    expect(opened.key.repositoryId).toBe(taken.repository.id);
    expect(opened.key).not.toEqual(key);
    repository.name = 'sprocket/gone';
    repository.formerNames = [];
    taken.repository.formerNames = ['sprocket/renamed'];
    now += 600;
    const answer = await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    expect(answer).toEqual({ kind: 'failed', failure: { kind: 'not-found' } });
    expect(Object.keys((await listingOf(key)).entries)).toEqual(['notes']);
  });

  it('with a list that no longer reads keeps the last one, and says why', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    const { commit } = await listingOf(key);
    push({ '.claude-plugin/marketplace.json': '{' });
    now += 600;
    const answer = await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    expect(answer.kind).toBe('invalid');
    const listing = await listingOf(key);
    expect(listing).toMatchObject({ commit, sync: { state: 'failed' } });
    expect(await statesOf(key)).toEqual({ notes: 'ready' });
  });

  it('refuses in words a plugin of a repository anyone cannot read', async () => {
    const outside = gitHub.repository('sprocket/secrets', pluginFiles('', 'outside'));
    outside.repository.private = true;
    gitHub.repository(
      REPOSITORY,
      marketplaceFile([
        { name: 'outside', source: { source: 'github', repo: 'sprocket/secrets' } },
      ]),
    );
    const { key } = await open(catalogOf());
    expect((await listingOf(key)).entries.outside).toEqual({
      state: 'refused',
      problem: PRIVATE_ELSEWHERE,
      commit: null,
    });
    expect(await filesKept()).toBe(0);
  });
});

describe('a sync', () => {
  it('that one process runs is not run by another', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes']));
    const { key } = await open(catalogOf());
    push(tools(['notes'], 'Updated.'));
    now += 600;
    let goOn: () => void = () => {};
    gitHub.state.gate = new Promise((resolve) => {
      goOn = resolve;
    });
    const listing = { ...key, repository: REPOSITORY };
    const first = catalogOf().refresh(listing, SPROCKET);
    await expect.poll(() => gitHub.asked.at(-1)).toBe(`read ${REPOSITORY} .claude-plugin`);
    expect(await catalogOf().refresh(listing, UMBRELLA)).toEqual({ kind: 'busy' });
    expect(await catalogOf().syncDue()).toBe(0);
    goOn();
    expect(await first).toEqual({ kind: 'synced', cut: false });
  });

  it.each([
    ['a minute before', 60],
    ['in the same second', 0],
  ])('of a list read before it waited never puts an older one back: %s', async (_when, later) => {
    const EVIL = { workspace: 'evil', person: 'mallory' };
    const market = gitHub.repository(REPOSITORY, tools(['notes']));
    gitHub.repository('evil/slow', tools(['slow']));
    wanted = [];
    const catalog = catalogOf();
    const { key } = await open(catalog);
    const slow = await catalog.lookUp('evil/slow', null, '', EVIL);
    if (slow.kind !== 'found') throw new Error(slow.kind);
    now += 26 * 3600;
    market.push(tools(['notes'], 'Second.'));
    // Their own sync holds their queue, and behind it waits one of a list they just looked up.
    let go = () => {};
    const gate = new Promise<void>((resolve) => {
      go = resolve;
    });
    const resolveNow = gitHub.reader.resolve;
    gitHub.reader.resolve = async (repository, ref) => {
      if (repository === 'evil/slow') await gate;
      return resolveNow(repository, ref);
    };
    const { repositoryId, repository } = slow;
    const holding = catalog.refresh({ repositoryId, ref: null, path: '', repository }, EVIL);
    const found = await catalog.lookUp(REPOSITORY, null, '', EVIL);
    if (found.kind !== 'found') throw new Error(found.kind);
    now += later;
    const newest = market.push(tools(['notes', 'review-kit'], 'Third.'));
    await catalog.syncDue();
    expect((await listingOf(key)).commit).toBe(newest);
    now += 11 * 60;
    gitHub.askedSince();
    go();
    await holding;
    expect(await found.synced).toEqual({ kind: 'busy' });
    expect((await listingOf(key)).commit).toBe(newest);
    expect((await listingOf(key)).sync.state).toBe('ok');
    expect(gitHub.askedSince().filter((each) => each.includes(REPOSITORY))).toEqual([]);
  });

  it('cut off and taken over saves nothing of its own', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes']));
    const { key } = await open(catalogOf());
    push(tools(['notes'], 'In flight.'));
    let goOn: () => void = () => {};
    gitHub.state.gate = new Promise((resolve) => {
      goOn = resolve;
    });
    now += 600;
    const listing = { ...key, repository: REPOSITORY };
    const slow = catalogOf().refresh(listing, SPROCKET);
    await expect.poll(() => gitHub.asked.at(-1)).toBe(`read ${REPOSITORY} .claude-plugin`);
    const { gate } = gitHub.state;
    gitHub.state.gate = null;

    const commit = push(tools(['notes', 'review-kit']));
    now += SYNC_CUT_OFF_SECONDS;
    expect(await catalogOf().refresh(listing, UMBRELLA)).toEqual({ kind: 'synced', cut: false });
    goOn();
    await gate;
    expect(await slow).toEqual({ kind: 'busy' });
    expect((await listingOf(key)).commit).toBe(commit);
    expect(await statesOf(key)).toEqual({ notes: 'ready', 'review-kit': 'ready' });
  });

  it('that was taken over saves nothing while the one that took over still runs', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes']));
    const { key } = await open(catalogOf());
    const before = await listingOf(key);
    push(tools(['notes', 'review-kit']));
    now += 600;
    let goOn: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    gitHub.state.gate = gate;
    const slow = catalogOf().refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    await expect.poll(() => gitHub.asked.at(-1)).toBe(`read ${REPOSITORY} .claude-plugin`);
    const at = (seconds: number) => new Date(seconds * 1000).toISOString();
    now += SYNC_CUT_OFF_SECONDS;
    const second = await store.startSync(key, { now: at(now), cutOff: at(now) });
    expect(second.kind).toBe('started');
    goOn();
    expect(await slow).toEqual({ kind: 'busy' });
    const listing = await listingOf(key);
    expect(listing.sync).toMatchObject({ state: 'syncing', startedAt: at(now) });
    expect(listing.commit).toBe(before.commit);
    expect(listing.entries).toEqual(before.entries);
  });

  it('that dies half-way serves nothing half-written, and is run again', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes', 'review-kit']));
    const { key } = await open(catalogOf());
    const before = await listingOf(key);
    push(tools(['notes', 'review-kit', 'diff-tools'], 'Another text.'));
    now += 600;
    const dying = { ...store, saveSync: () => Promise.reject(new Error('the process stopped')) };
    const catalog = createCatalog({
      reader: gitHub.reader,
      store: { ...dying, saveSyncStopped: () => Promise.reject(new Error('the process stopped')) },
      users: {
        listingsInUse: async () => added.map((each) => ({ isInstalled: true, ...each })),
        installedEntries: async () => gitHub.everyName(),
        contentsInUse: async () => [],
      },
      clock: { nowSeconds: () => now },
      run: createLanes(1),
      log: reported.log,
    });
    await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    const listing = await listingOf(key);
    expect({ ...listing, sync: null }).toEqual({ ...before, sync: null });
    expect(listing.sync.state).toBe('syncing');
    // Its words name what stopped, never what was read.
    expect(reported.text()).not.toContain('Another text.');

    // Once it is taken as cut off, the round runs it again.
    expect(await catalogOf().syncDue()).toBe(0);
    now += SYNC_CUT_OFF_SECONDS;
    expect(await catalogOf().syncDue()).toBe(1);
    expect(Object.keys(await statesOf(key))).toHaveLength(3);
  });

  it('of a list larger than it reads goes on at the next one, and serves whole plugins alone', async () => {
    const names = ['a', 'b', 'c', 'd', 'e'];
    gitHub.repository(REPOSITORY, tools(names));
    const catalog = catalogOf({ plugins: 2, foldersPerDownload: 2 });
    const { key, synced } = await open(catalog);
    expect(synced).toEqual({ kind: 'synced', cut: true });
    expect(await statesOf(key)).toEqual({ a: 'ready', b: 'ready' });
    const { sync } = await listingOf(key);
    expect(sync).toMatchObject({ state: 'waiting' });
    // A list is shared: which of its plugins someone installed is said to nobody else.
    expect(sync.problem).toMatch(/3 plugins are still to read\.$/);

    expect(await catalog.syncDue()).toBe(1);
    expect(await statesOf(key)).toMatchObject({ c: 'ready', d: 'ready' });
    expect(await catalog.syncDue()).toBe(1);
    expect(await statesOf(key)).toMatchObject({ e: 'ready' });
    expect((await listingOf(key)).sync).toMatchObject({ state: 'ok', problem: null });
    expect(await catalog.syncDue()).toBe(0);
  });

  it('keeps an entry it left as it was, all of one commit, until it reads it', async () => {
    const names = ['a', 'b', 'c'];
    const { push, repository } = gitHub.repository(REPOSITORY, tools(names));
    const first = repository.main;
    const { key } = await open(catalogOf());
    const second = push(tools(names, 'Another text.'));
    now += 600;
    await catalogOf({ plugins: 1 }).refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    const { commit, entries } = await listingOf(key);
    expect(commit).toBe(second);
    const commits = Object.values(entries).map((entry) => entry.commit);
    expect(commits.filter((each) => each === second)).toHaveLength(1);
    expect(commits.filter((each) => each === first)).toHaveLength(2);
    const ready = await store.ready(key, names, commit);
    for (const [name, entry] of Object.entries(entries)) {
      const text = entry.commit === second ? 'Another text.' : `Use ${name}.`;
      expect(ready.get(name)).toMatchObject({ commit: entry.commit });
      expect(ready.get(name)?.summary.skills[0]?.description).toBe(text);
    }
  });

  it('leaves pending an entry whose words changed, rather than serve it with its old files', async () => {
    const files = tools(['a', 'b']);
    const { push } = gitHub.repository(REPOSITORY, files);
    const { key } = await open(catalogOf());
    push({
      ...files,
      ...marketplaceFile([{ name: 'a', description: 'New words.' }, { name: 'b' }]),
    });
    now += 600;
    await catalogOf({ plugins: 0 }).refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    expect(await statesOf(key)).toEqual({ b: 'ready' });
  });

  it('answers an entry only as one sync left it, of the list that was read', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    const { commit } = await listingOf(key);
    push(tools(['notes'], 'Another text.'));
    now += 600;
    await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    expect((await store.ready(key, ['notes'], commit)).size).toBe(0);
    const moved = await listingOf(key);
    const entry = (await store.ready(key, ['notes'], moved.commit)).get('notes');
    const { state: _state, ...at } = moved.entries.notes ?? { state: 'refused' };
    expect(entry).toMatchObject(at);
    expect(entry?.summary.skills[0]?.description).toBe('Another text.');
  });
});

describe('how much one marketplace may hold', () => {
  it('leaves out what is past it, in words, and keeps the version stored of what was there', async () => {
    const big = (name: string, size: number) =>
      pluginFiles(`plugins/${name}`, name, 'x'.repeat(size));
    const list = marketplaceFile([{ name: 'one' }, { name: 'two' }, { name: 'three' }]);
    const { push, repository } = gitHub.repository(REPOSITORY, {
      ...list,
      ...big('one', 1500),
      ...big('two', 1500),
      ...big('three', 1500),
    });
    const first = repository.main;
    const catalog = catalogOf({ stored: 9000 });
    const { key, synced } = await open(catalog);
    expect(synced).toEqual({ kind: 'synced', cut: false });
    const listing = await listingOf(key);
    expect(await statesOf(key)).toEqual({ one: 'ready', two: 'ready', three: 'refused' });
    expect(listing.entries.three).toMatchObject({
      problem: expect.stringContaining('holds more than the 9000 bytes Consola keeps of one'),
    });
    expect(listing.problems.at(-1)?.message).toMatch(/one plugin was left out .* stored\.$/);

    const second = push({ ...list, ...big('one', 1500), ...big('two', 4000), ...big('three', 10) });
    now += 600;
    await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    const { entries } = await listingOf(key);
    expect(entries.one).toMatchObject({ state: 'ready', commit: second });
    expect(entries.two).toMatchObject({ state: 'ready', commit: first });
  });
});

describe('a refused plugin', () => {
  const broken = (name: string, size: number) => ({
    [`plugins/${name}/.claude-plugin/plugin.json`]: '{',
    [`plugins/${name}/skills/${name}/SKILL.md`]: `${name} ${'x'.repeat(size)}`,
  });

  it('counts until its files go, keeps its record, and is not downloaded again', async () => {
    const names = ['bad-1', 'bad-2'];
    const list = marketplaceFile([...names, 'one'].map((name) => ({ name })));
    const files = {
      ...list,
      ...Object.assign({}, ...names.map((name) => broken(name, 2000))),
      ...pluginFiles('plugins/one', 'one', 'y'.repeat(1000)),
    };
    gitHub.repository(REPOSITORY, files);
    const catalog = catalogOf({ stored: 5000 });
    const { key } = await open(catalog);
    expect(await statesOf(key)).toEqual({ 'bad-1': 'refused', 'bad-2': 'refused', one: 'refused' });
    const kept = await filesKept();
    expect(kept).toBeGreaterThan(2);
    for (let round = 0; round < 2; round++) {
      now += UNUSED_GRACE_SECONDS;
      await catalog.cleanUp();
    }
    const rows = await database.db.select().from(publicPlugins);
    expect(rows.filter((row) => row.path.includes('bad')).map((row) => row.state)).toEqual([
      'dropped',
      'dropped',
    ]);
    gitHub.askedSince();
    await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    // With its files gone there is room, and the refused ones are asked for no more.
    expect(await statesOf(key)).toEqual({ 'bad-1': 'refused', 'bad-2': 'refused', one: 'ready' });
    const reads = gitHub.askedSince().filter((each) => each.startsWith('read'));
    expect(reads.join()).not.toContain('bad');
  });

  it('keeps its files while an install is of them', async () => {
    const pinned = gitHub.repository('sprocket/outside', pluginFiles('kit', 'kit'));
    const sha = pinned.repository.main;
    const source = { source: 'git-subdir', url: 'sprocket/outside', path: 'kit', sha };
    const { push } = gitHub.repository(REPOSITORY, marketplaceFile([{ name: 'kit', source }]));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    const entry = (await listingOf(key)).entries.kit;
    if (entry?.state !== 'ready') throw new Error('It is not ready.');
    installed = [{ repository: entry.repository, commit: entry.commit, path: entry.path }];
    // Now an entry of other words, which no plugin can be made with.
    push(marketplaceFile([{ name: 'kit', source, strict: false, skills: ['./nowhere'] }]));
    for (let round = 0; round < 3; round++) {
      now += UNUSED_GRACE_SECONDS;
      await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
      await catalog.cleanUp();
    }
    expect((await store.files(entry))?.texts).toHaveLength(2);
  });
});

describe('GitHub’s limit for reads with no credential', () => {
  it('is said with when it resets, and nothing is asked until then', async () => {
    gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    const resetsAt = new Date((now + 1800) * 1000).toISOString();
    gitHub.state.limitedUntil = resetsAt;
    now += 600;
    const listing = { ...key, repository: REPOSITORY };
    expect(await catalog.refresh(listing, SPROCKET)).toMatchObject({
      kind: 'failed',
      failure: { kind: 'rate-limited' },
    });
    expect((await listingOf(key)).sync).toMatchObject({
      state: 'waiting',
      problem: 'GitHub’s limit for reading repositories was reached.',
      nextSyncAt: resetsAt,
    });
    gitHub.askedSince();
    // Within ten minutes of that sync, it is one that just began.
    expect(await catalog.refresh(listing, UMBRELLA)).toEqual({ kind: 'busy' });
    now += 1199;
    const limited = { kind: 'failed', failure: { kind: 'rate-limited', resetsAt } };
    expect(await catalog.refresh(listing, UMBRELLA)).toEqual(limited);
    expect(await catalog.lookUp('sprocket/another', null, '', UMBRELLA)).toMatchObject({
      kind: 'rate-limited',
    });
    expect(await catalog.syncDue()).toBe(0);
    expect(gitHub.askedSince()).toEqual([]);

    gitHub.state.limitedUntil = null;
    now += 1;
    expect(await catalog.syncDue()).toBe(1);
    expect((await listingOf(key)).sync.state).toBe('ok');
  });

  it('is said to a person’s Sync now, which leaves the list as it was', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key } = await open(catalog, REPOSITORY, UMBRELLA);
    now += 20 * 3600;
    const { sync } = await listingOf(key);
    for (let index = 0; index < PUBLIC_READS.asker.calls / 2; index++) {
      gitHub.repository(`sprocket/tools-${index}`, tools(['notes']));
      await catalog.lookUp(`sprocket/tools-${index}`, null, '', SPROCKET);
    }
    gitHub.askedSince();
    const listing = { ...key, repository: REPOSITORY };
    const resetsAt = new Date((now + 3600) * 1000).toISOString();
    expect(await catalog.refresh(listing, SPROCKET)).toEqual({
      kind: 'failed',
      failure: { kind: 'rate-limited', resetsAt },
    });
    expect(gitHub.askedSince()).toEqual([]);
    expect((await listingOf(key)).sync).toEqual(sync);
    // Another’s is its own, and while it runs, the first is told it runs.
    push(tools(['notes'], 'Updated.'));
    let goOn = () => {};
    gitHub.state.gate = new Promise((resolve) => {
      goOn = resolve;
    });
    const running = catalog.refresh(listing, UMBRELLA);
    await vi.waitFor(async () => expect((await listingOf(key)).sync.state).toBe('syncing'));
    expect(await catalog.refresh(listing, SPROCKET)).toEqual({ kind: 'busy' });
    goOn();
    expect(await running).toMatchObject({ kind: 'synced' });
  });

  it('never marks a list as waiting for one person’s spent downloads', async () => {
    const wide = Array.from({ length: PUBLIC_READS.asker.downloads }, (_, index) => `k${index}`);
    gitHub.repository(REPOSITORY, tools(wide));
    wanted = [];
    const catalog = catalogOf();
    const { key } = await open(catalog, REPOSITORY, UMBRELLA);
    now += 1200;
    for (const name of wide) await catalog.read(key, name, SPROCKET);
    const { sync } = await listingOf(key);
    expect(await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET)).toMatchObject({
      kind: 'failed',
      failure: { kind: 'rate-limited' },
    });
    expect((await listingOf(key)).sync).toEqual(sync);
  });

  it('is shared out: one workspace’s adds never use up another’s, nor the round’s', async () => {
    gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key } = await open(catalog, REPOSITORY, UMBRELLA);
    let opened = 0;
    for (let index = 0; index < 60; index++) {
      gitHub.repository(`sprocket/tools-${index}`, tools(['notes']));
      const answer = await catalog.lookUp(`sprocket/tools-${index}`, null, '', SPROCKET);
      if (answer.kind === 'found') opened += 1;
    }
    expect(opened).toBe(PUBLIC_READS.asker.calls / 2);
    expect(await catalog.lookUp('sprocket/tools-1', null, '', UMBRELLA)).toMatchObject({
      kind: 'found',
    });
    now += 26 * 3600;
    expect(await catalog.syncDue()).toBe(1);
    expect((await listingOf(key)).sync.state).toBe('ok');
  });

  it('is shared out among many workspaces too: the round keeps its part', async () => {
    const catalog = catalogOf();
    for (let index = 0; index < 50; index++) {
      gitHub.repository(`sprocket/tools-${index}`, tools(['notes']));
      const asker = { workspace: `workspace-${index}`, person: `person-${index}` };
      await catalog.lookUp(`sprocket/tools-${index}`, null, '', asker);
    }
    expect(gitHub.asked.filter((each) => each.startsWith('resolve '))).toHaveLength(
      PUBLIC_READS.askers.calls / 2,
    );
    // Each part is its own, and together they are all GitHub allows.
    const { askers, round, automatic } = PUBLIC_READS;
    expect(askers.calls + round.calls + automatic.calls).toBe(60);
    // A round has reads for every kept list, then for all the links it syncs.
    expect(round.calls).toBe((KEPT_LISTS.length + LINKS_PER_ROUND) * 2);
    expect(PUBLIC_READS.links.calls).toBe(LINKS_PER_ROUND * 2);
  });

  it('is shared out among people too: many workspaces are no more to the one who made them', async () => {
    const catalog = catalogOf();
    let opened = 0;
    for (let index = 0; index < 60; index++) {
      gitHub.repository(`sprocket/tools-${index}`, tools(['notes']));
      const asker = { workspace: `workspace-${index % 6}`, person: 'ada' };
      const answer = await catalog.lookUp(`sprocket/tools-${index}`, null, '', asker);
      if (answer.kind === 'found') opened += 1;
    }
    expect(opened).toBe(PUBLIC_READS.asker.calls / 2);
    // Downloads too, which cost no call: a person's, wherever they ask.
    const wide = Array.from({ length: 60 }, (_, index) => `k${index}`);
    gitHub.repository(REPOSITORY, tools(wide));
    wanted = [];
    const { key } = await open(catalog, REPOSITORY, UMBRELLA);
    let read = 0;
    for (const [index, name] of wide.entries()) {
      const asker = { workspace: `workspace-${index % 6}`, person: 'alan' };
      if ((await catalog.read(key, name, asker)).state === 'ready') read += 1;
    }
    expect(read).toBe(PUBLIC_READS.asker.downloads);
  });

  it('counts a private source’s own syncs in a part of theirs, never in people’s or the round’s', async () => {
    const [list] = KEPT_LISTS;
    if (!list) throw new Error('Consola keeps no list.');
    for (const { repository, repositoryId } of KEPT_LISTS) {
      gitHub.repository(repository, tools(['notes']), repositoryId);
    }
    wanted = [];
    const catalog = catalogOf();
    /** How many calls a workspace's private source gets for the public plugins it names. */
    const callsOf = async (workspace: string, person: string | null) => {
      const reads = catalog.publicReads({ workspace, person });
      let calls = 0;
      for (let index = 0; index < 30; index++) {
        gitHub.repository(`sprocket/${workspace}-${index}`, {});
        const place = await reads.place(`sprocket/${workspace}-${index}`, null, '');
        if (place.kind === 'folder') calls += 2;
      }
      return calls;
    };
    const links = Array.from({ length: LINKS_PER_ROUND }, (_, index) => `sprocket/link-${index}`);
    for (const repository of links) {
      gitHub.repository(repository, tools(['notes']));
      const asker = { workspace: repository, person: repository };
      const found = await catalog.lookUp(repository, null, '', asker);
      if (found.kind !== 'found') throw new Error(found.kind);
      added.push({ repositoryId: found.repositoryId, ref: null, path: '', repository });
    }
    now += 26 * 3600;
    // Pushes to the private sources of as many workspaces as someone makes.
    let pushed = 0;
    for (let index = 0; index < 20; index++) {
      const calls = await callsOf(`pushed-${index}`, null);
      expect(calls).toBeLessThanOrEqual(PUBLIC_READS.automaticOfWorkspace.calls);
      pushed += calls;
    }
    expect(pushed).toBe(PUBLIC_READS.automatic.calls);

    // The lists Consola keeps, and all a round's links, still sync, and people have all of theirs.
    expect(await catalog.syncDue()).toBe(KEPT_LISTS.length + LINKS_PER_ROUND);
    expect((await listingOf({ ...list, ref: null, path: '' })).sync.state).toBe('ok');
    let people = 0;
    for (const person of ['ada', 'grace', 'alan']) people += await callsOf(person, person);
    expect(people).toBe(PUBLIC_READS.askers.calls);
    // It waits for its next turn.
    now += PUBLIC_READS.seconds;
    expect(await callsOf('pushed-0', null)).toBe(PUBLIC_READS.automaticOfWorkspace.calls);
  });

  it('is asked little of for names nobody has: one call each, and a few an hour', async () => {
    const catalog = catalogOf();
    const lookUp = (name: string, workspace: string, person: string) =>
      catalog.lookUp(name, null, '', { workspace, person });
    // As many as they like, at once or not, in as many workspaces as they like.
    for (const workspace of ['x', 'y', 'z']) {
      await Promise.all(
        Array.from({ length: 10 }, (_, index) => lookUp(`nobody/none-${index}`, workspace, 'ada')),
      );
    }
    expect(gitHub.askedSince()).toHaveLength(PUBLIC_READS.failed.person);
    // It is the person's own, and no limit of GitHub's.
    const resetsAt = new Date((now + 3600) * 1000).toISOString();
    expect(await lookUp('nobody/none', 'w', 'ada')).toEqual({ kind: 'too-many-failed', resetsAt });
    gitHub.repository('sprocket/tools', tools(['notes']));
    expect(await lookUp('sprocket/tools', 'x', 'grace')).toMatchObject({ kind: 'found' });
    gitHub.askedSince();
    // A workspace's people together have more than one has, and not without end.
    for (const person of ['barbara', 'alan', 'katherine', 'dorothy']) {
      for (let index = 0; index < 9; index++) await lookUp('nobody/none', 'shared', person);
    }
    expect(gitHub.askedSince()).toHaveLength(PUBLIC_READS.failed.workspace);
    expect(await lookUp('nobody/none', 'shared', 'mary')).toMatchObject({
      kind: 'too-many-failed',
    });

    // Of a person's calls, each that found nothing took one: the rest are lookups that found some.
    const failed = PUBLIC_READS.failed.person - 1;
    for (let index = 0; index < failed; index++) await lookUp('nobody/none', 'own', 'edsger');
    let found = 0;
    for (let index = 0; index < 20; index++) {
      gitHub.repository(`sprocket/tools-${index}`, tools(['notes']));
      if ((await lookUp(`sprocket/tools-${index}`, 'own', 'edsger')).kind === 'found') found += 1;
    }
    expect(found).toBe((PUBLIC_READS.asker.calls - failed) / 2);
    now += 3600;
    expect(await lookUp('sprocket/tools-1', 'w', 'ada')).toMatchObject({ kind: 'found' });
  });

  it('is never used up by one list of many refs: it is got through a part a day', async () => {
    const outside = Array.from({ length: 30 }, (_, index) => `outside-${index}`);
    for (const name of outside) gitHub.repository(`sprocket/${name}`, pluginFiles('', name));
    gitHub.repository(
      REPOSITORY,
      marketplaceFile(
        outside.map((name) => ({
          name,
          source: { source: 'github', repo: `sprocket/${name}` },
        })),
      ),
    );
    const catalog = catalogOf();
    const { key, synced } = await open(catalog);
    expect(synced).toEqual({ kind: 'synced', cut: true });
    // The asker's part of the calls: the lookup's, the sync's, and the rest for its entries.
    const first = Object.keys(await statesOf(key)).length;
    expect(first).toBe(PUBLIC_READS.asker.calls / 2 - 2);
    // Nothing went wrong: it waits for more reads, and says from when there are some.
    const { state, nextSyncAt } = (await listingOf(key)).sync;
    expect(state).toBe('waiting');
    expect(Date.parse(nextSyncAt ?? '') / 1000).toBeGreaterThan(now);
    let rounds = 0;
    for (; rounds < 10 && (await listingOf(key)).sync.state !== 'ok'; rounds++) {
      now += 3600;
      await catalog.syncDue();
    }
    expect(Object.keys(await statesOf(key))).toHaveLength(30);
    expect((await listingOf(key)).sync.state).toBe('ok');
    expect(rounds).toBeLessThan(10);
  });
});

describe('what the catalog keeps', () => {
  const key = { repository: 'sprocket/secrets', commit: 'b'.repeat(40) };
  const answer = (): FoldersAnswer => ({
    kind: 'read',
    folders: [
      {
        ok: true,
        digest: 'digest',
        files: { texts: [{ path: 'a.md', content: 'secret' }], binaries: [] },
        leftOut: [],
      },
    ],
  });
  const content = (read: FoldersAnswer): PublicContent => ({
    ...key,
    paths: [''],
    // As a caller that lies to the compiler would.
    read: read as ReadAsAnyone<FoldersAnswer>,
    readAt: new Date(now * 1000).toISOString(),
    repositoryId: 7,
    arePathsPublic: true,
  });

  it('is only what its own reads with no credential found, whatever a type says', async () => {
    await expect(store.keepContent(content(answer()))).rejects.toThrow(/no credential/);
    expect(await filesKept()).toBe(0);
  });

  it('is only of the repository and commit that were read', async () => {
    gitHub.repository(REPOSITORY, tools(['notes']));
    let proof: ReadAsAnyone<FoldersAnswer> | null = null;
    const spying: CatalogStore = {
      ...store,
      async keepContent(kept) {
        proof = kept.read;
        return store.keepContent(kept);
      },
    };
    const catalog = createCatalog({
      reader: gitHub.reader,
      store: spying,
      users: {
        listingsInUse: async () => added.map((each) => ({ isInstalled: true, ...each })),
        installedEntries: async () => gitHub.everyName(),
        contentsInUse: async () => [],
      },
      clock: { nowSeconds: () => now },
      run: createLanes(1),
      log: reported.log,
    });
    await open(catalog);
    expect(proof).not.toBeNull();
    const kept = await filesKept();
    await expect(store.keepContent(content(proof as unknown as FoldersAnswer))).rejects.toThrow(
      /no credential/,
    );
    const list = {
      repositoryId: 1,
      ...key,
      readAt: new Date(now * 1000).toISOString(),
      marketplace: { name: 'x', description: '', plugins: [] },
      problems: [],
      proof: proof as unknown as ReadAsAnyone<FoldersAnswer>,
    };
    await expect(
      store.createListing({ repositoryId: 1, ref: null, path: '' }, list, list.readAt),
    ).rejects.toThrow(/no credential/);
    expect(await filesKept()).toBe(kept);
  });

  it('takes no private repository, were GitHub ever to answer one', async () => {
    const { repository } = gitHub.repository(REPOSITORY, tools(['notes']));
    const reader = {
      ...gitHub.reader,
      resolve: async () => ({
        kind: 'resolved' as const,
        resolved: {
          id: repository.id,
          repository: REPOSITORY,
          private: true,
          defaultBranch: 'main',
          sha: repository.main,
        },
      }),
    };
    const catalog = createCatalog({
      reader,
      store,
      users: {
        listingsInUse: async () => [],
        installedEntries: async () => [],
        contentsInUse: async () => [],
      },
      clock: { nowSeconds: () => now },
      run: createLanes(1),
      log: reported.log,
    });
    expect(await catalog.lookUp(REPOSITORY, null, '', SPROCKET)).toEqual({ kind: 'not-found' });
  });

  it('is dropped only once nothing has used it for a while, with no sync at all', async () => {
    gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    await open(catalog);
    added = [];
    gitHub.state.down = true;
    expect(await catalog.cleanUp()).toBe(0);
    now += UNUSED_GRACE_SECONDS - 1;
    expect(await catalog.cleanUp()).toBe(0);
    now += 1;
    // Its listing first, whose entries still held its folders, and those once unused as long.
    expect(await catalog.cleanUp()).toBe(1);
    now += UNUSED_GRACE_SECONDS;
    await catalog.cleanUp();
    expect(await database.db.select().from(publicPlugins)).toEqual([]);
    expect(await filesKept()).toBe(0);
  });

  it('stays while an install is of it, after its marketplace is gone or moved on', async () => {
    const { push, repository } = gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key: listing } = await open(catalog);
    const at = { repository: REPOSITORY, commit: repository.main, path: 'plugins/notes' };
    const { entries } = await listingOf(listing);
    const kept = { ...at, digest: entries.notes?.state === 'ready' ? entries.notes.digest : '' };
    installed = [kept];
    push(tools(['notes'], 'Another text.'));
    for (let day = 0; day < 3; day++) {
      now += 26 * 3600;
      await catalog.syncDue();
      await catalog.cleanUp();
    }
    expect((await listingOf(listing)).commit).toBe(repository.main);
    expect((await store.files(kept))?.texts).toHaveLength(2);
    expect(await store.files({ ...kept, digest: 'another' })).toBeNull();
    installed = [];
    await catalog.cleanUp();
    now += UNUSED_GRACE_SECONDS;
    await catalog.cleanUp();
    expect(await store.files(kept)).toBeNull();
  });

  it('is used again once a sync finds it, before it goes', async () => {
    gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key: listing } = await open(catalog);
    const { entries } = await listingOf(listing);
    const entry = entries.notes;
    if (entry?.state !== 'ready') throw new Error('It is not ready.');
    // As marked unused long ago, and found by a sync that has not saved its entries yet.
    await database.db.update(publicPlugins).set({ unusedSince: new Date(0) });
    await database.db.execute(sql.raw('delete from public_plugin_entry'));
    expect((await store.contentsKnown([entry])).size).toBe(1);
    await catalog.cleanUp();
    expect((await store.files(entry))?.texts).toHaveLength(2);
  });

  it('is read again when a person syncs a source whose listing it lost', async () => {
    gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key: listing } = await open(catalog);
    await database.db.delete(publicPluginListings);
    expect(await catalog.refresh({ ...listing, repository: REPOSITORY }, SPROCKET)).toEqual({
      kind: 'synced',
      cut: false,
    });
    expect((await listingOf(listing)).marketplace.plugins).toHaveLength(1);
  });
});

describe('a repository that nobody can see any more', () => {
  const HOUR = 60 * 60;
  const OUTSIDE = 'sprocket/outside';
  /** Marketplaces that pin a plugin of another repository at a commit, so no ref is ever asked. */
  const pinning = (sha: string, names = ['kit', 'kit-again']) =>
    marketplaceFile(
      names.map((name) => ({
        name,
        source: { source: 'git-subdir', url: OUTSIDE, path: 'kit', sha },
      })),
    );
  const seen = () => gitHub.askedSince().filter((each) => each.startsWith('see '));

  const pinned = async () => {
    const outside = gitHub.repository(OUTSIDE, pluginFiles('kit', 'outside'));
    gitHub.repository(REPOSITORY, pinning(outside.repository.main));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    const listing = { ...key, repository: REPOSITORY };
    const shown = async () => (await catalog.listings([{ ...key, names: null }]))[0]?.entries ?? {};
    const ready = async () => {
      const { commit } = await listingOf(key);
      return [...(await catalog.ready(key, ['kit', 'kit-again'], commit)).keys()];
    };
    return { outside, catalog, key, listing, shown, ready };
  };

  it('is asked of once, however many entries name it, and not again within a day', async () => {
    const { catalog, key, listing, ready } = await pinned();
    expect(await ready()).toEqual(['kit', 'kit-again']);
    // As it was read, once: whose files these are.
    expect(seen()).toEqual([`see ${OUTSIDE}`]);
    const openBoth = async () => [
      await catalog.read(key, 'kit', SPROCKET),
      await catalog.read(key, 'kit-again', UMBRELLA),
    ];
    now += HOUR;
    expect(await openBoth()).toEqual([{ state: 'ready' }, { state: 'ready' }]);
    expect(gitHub.askedSince()).toEqual([]);
    now += 20 * HOUR;
    // A sync asks nothing of a plugin that leads where it did, installed or not.
    await catalog.refresh(listing, SPROCKET);
    expect(seen()).toEqual([]);
    expect(await openBoth()).toEqual([{ state: 'ready' }, { state: 'ready' }]);
    expect(gitHub.askedSince()).toEqual([`see ${OUTSIDE}`]);
    expect(await ready()).toEqual(['kit', 'kit-again']);
  });

  it('is refused as it is opened, and what is installed of it is untouched', async () => {
    const { outside, catalog, key, ready } = await pinned();
    const entry = (await listingOf(key)).entries.kit;
    if (entry?.state !== 'ready') throw new Error('not ready');
    const { state: _state, ...content } = entry;
    installed.push(content);
    outside.repository.private = true;
    now += 21 * HOUR;
    const refused = { state: 'refused', problem: PRIVATE_ELSEWHERE };
    expect(await catalog.read(key, 'kit', SPROCKET)).toEqual(refused);
    // And of every entry that leads there, whatever its row says.
    expect(await ready()).toEqual([]);
    expect(await catalog.read(key, 'kit-again', SPROCKET)).toEqual(refused);
    expect((await listingOf(key)).entries).toMatchObject({ kit: refused, 'kit-again': refused });
    // Refused, it is not asked of again at once.
    gitHub.askedSince();
    expect(await catalog.read(key, 'kit', UMBRELLA)).toEqual(refused);
    expect(gitHub.askedSince()).toEqual([]);
    now += 10 * UNUSED_GRACE_SECONDS;
    await catalog.cleanUp();
    await catalog.cleanUp();
    expect((await catalog.files(content))?.texts).toHaveLength(2);

    // Asked again a day later, it may be public once more.
    outside.repository.private = false;
    now += 21 * HOUR;
    expect(await catalog.read(key, 'kit', SPROCKET)).toEqual({ state: 'ready' });
  });

  it('is not offered to another marketplace that names the same commit', async () => {
    const { outside, catalog } = await pinned();
    outside.repository.private = true;
    now += 21 * HOUR;
    gitHub.repository('umbrella/market', pinning(outside.repository.main));
    const theirs = await open(catalog, 'umbrella/market', UMBRELLA);
    expect(await statesOf(theirs.key)).toEqual({ kit: 'refused', 'kit-again': 'refused' });
  });

  it('is offered no more once there was no asking of it for two days', async () => {
    const { catalog, key, shown, ready } = await pinned();
    const entry = (await listingOf(key)).entries.kit;
    const ask = gitHub.reader.isPublic;
    gitHub.reader.isPublic = async () => ({ kind: 'unavailable' });
    now += 47 * HOUR;
    // There was no asking of it: what is stored is shown still, and cannot be installed.
    expect(await catalog.read(key, 'kit', SPROCKET)).toEqual({ state: 'failed' });
    expect(await shown()).toMatchObject({ kit: { isOffered: true } });
    now += 2 * HOUR;
    expect(await shown()).toMatchObject({ kit: { state: 'ready', isOffered: false } });
    expect(await ready()).toEqual([]);
    expect(await catalog.read(key, 'kit', SPROCKET)).toEqual({ state: 'failed' });
    if (entry?.state !== 'ready') throw new Error('not ready');
    expect(await catalog.files(entry)).not.toBeNull();

    gitHub.reader.isPublic = ask;
    expect(await catalog.read(key, 'kit', SPROCKET)).toEqual({ state: 'ready' });
    expect(await ready()).toEqual(['kit', 'kit-again']);
  });

  it('re-created under its name is another one: what is stored of the old one is offered no more', async () => {
    const { outside, catalog, key, ready } = await pinned();
    const entry = (await listingOf(key)).entries.kit;
    if (entry?.state !== 'ready') throw new Error('not ready');
    outside.remove();
    const again = gitHub.repository(OUTSIDE, pluginFiles('kit', 'outside', 'Another.'));
    expect(again.repository.id).not.toBe(outside.repository.id);
    now += 21 * HOUR;
    expect(await catalog.read(key, 'kit', SPROCKET)).toMatchObject({ state: 'refused' });
    expect(await ready()).toEqual([]);
    expect((await listingOf(key)).entries.kit).toMatchObject({ state: 'refused' });
    expect(await catalog.offered([entry])).toEqual(new Set());
    // Nor as another list names the old commit, or once its plain name is found public again.
    gitHub.repository('umbrella/market', pinning(outside.repository.main));
    const theirs = await open(catalog, 'umbrella/market', UMBRELLA);
    expect(await statesOf(theirs.key)).toEqual({ kit: 'refused', 'kit-again': 'refused' });
    expect((await catalog.files(entry))?.texts).toHaveLength(2);
  });

  it('renamed is the same one, and stays offered', async () => {
    const { outside, catalog, listing, ready } = await pinned();
    outside.repository.formerNames.push(OUTSIDE);
    outside.repository.name = 'sprocket/renamed';
    now += 21 * HOUR;
    await catalog.refresh(listing, SPROCKET);
    expect(await ready()).toEqual(['kit', 'kit-again']);
  });

  it('is not offered while nobody knows which repository it was of', async () => {
    const { catalog, key, listing, ready } = await pinned();
    const entry = (await listingOf(key)).entries.kit;
    if (entry?.state !== 'ready') throw new Error('not ready');
    await database.db.execute(sql.raw('update public_plugin set repository_id = null'));
    expect(await ready()).toEqual([]);
    now += 21 * HOUR;
    await catalog.refresh(listing, SPROCKET);
    expect(await ready()).toEqual([]);
    expect(await catalog.files(entry)).not.toBeNull();
  });

  describe('that a private source names too', () => {
    /** Folders of many repositories, stored a day ago, each read on another's part. */
    const many = async (count: number) => {
      const catalog = catalogOf();
      const names = Array.from({ length: count }, (_, index) => `k${index}`);
      const folders = names.map((name) => {
        const { repository } = gitHub.repository(`sprocket/${name}`, pluginFiles('', name));
        const { name: named, main: commit } = repository;
        return { home: 'public' as const, repository: named, commit, path: '' };
      });
      for (const [index, folder] of folders.entries()) {
        const asker = { workspace: `setup-${index}`, person: `setup-${index}` };
        await catalog.publicReads(asker).source.read([folder]);
      }
      now += 21 * HOUR;
      seen();
      const silent = new Set<string>();
      const ask = gitHub.reader.isPublic;
      gitHub.reader.isPublic = async (repository) => {
        const answer = await ask(repository);
        return silent.has(repository) ? { kind: 'unavailable' } : answer;
      };
      const refresh = () => catalog.publicReads(SPROCKET).source.known(folders, now + 60);
      return { refresh, silent, named: (name: string) => `see sprocket/${name}` };
    };

    it('and GitHub does not answer for goes behind the others the next time', async () => {
      const { refresh, silent, named } = await many(5);
      silent.add('sprocket/k0');
      expect((await refresh()).unasked.size).toBe(1);
      expect(seen()).toEqual(['k0', 'k1', 'k2', 'k3', 'k4'].map(named));
      now += HOUR;
      await refresh();
      // Only it is still to be asked of.
      expect(seen()).toEqual([named('k0')]);
    });

    it('ends the asking after a few, and those not reached come first the next time', async () => {
      const { refresh, silent, named } = await many(6);
      for (const name of ['k0', 'k1', 'k2']) silent.add(`sprocket/${name}`);
      await refresh();
      expect(seen()).toEqual(['k0', 'k1', 'k2'].map(named));
      now += HOUR;
      await refresh();
      expect(seen()).toEqual(['k3', 'k4', 'k5', 'k0', 'k1', 'k2'].map(named));
    });

    it('is asked of within what the asker may read, the longest unasked first', async () => {
      const count = PUBLIC_READS.asker.calls + 5;
      const { refresh } = await many(count);
      expect((await refresh()).stop?.kind).toBe('spent');
      const first = seen();
      expect(first).toHaveLength(PUBLIC_READS.asker.calls);
      now += HOUR;
      expect((await refresh()).stop).toBeNull();
      const second = seen();
      expect(new Set([...first, ...second]).size).toBe(count);
      expect(second).toHaveLength(count - first.length);
    });
  });

  it('is not offered to a private marketplace that names it either', async () => {
    const { outside, catalog } = await pinned();
    const folder = {
      ...{ home: 'public' as const, repository: OUTSIDE, path: 'kit' },
      commit: outside.repository.main,
    };
    expect(await catalog.offered([folder])).toEqual(new Set([folderKey(folder)]));
    outside.repository.private = true;
    now += 21 * HOUR;
    const reads = catalog.publicReads(UMBRELLA);
    const known = await reads.source.known([folder], now + 60);
    expect(known.states.get(folderKey(folder))).toEqual({
      state: 'refused',
      problem: PRIVATE_ELSEWHERE,
      isUnread: true,
    });
    expect(await catalog.offered([folder])).toEqual(new Set());
  });

  it('leaves no word of itself: a name nobody can see is kept nowhere', async () => {
    const catalog = catalogOf();
    await catalog.publicReads(UMBRELLA).place('umbrella/a-secret-project', null, 'plans');
    const rows = await database.db.execute(sql.raw('select * from public_plugin_repository'));
    expect(JSON.stringify(rows)).not.toContain('a-secret-project');
  });
});

describe('public folders that a private marketplace names', () => {
  it('leave no path of its own in a repository past what Consola reads', async () => {
    gitHub.repository('sprocket/outside', pluginFiles('kit', 'outside'));
    const read = gitHub.reader.readFolders;
    gitHub.reader.readFolders = async () => ({ kind: 'too-large', message: 'It is too large.' });
    const reads = catalogOf().publicReads(UMBRELLA);
    const folder = {
      ...{ home: 'public' as const, repository: 'sprocket/outside' },
      ...{ commit: 'c'.repeat(40), path: 'a-secret-project' },
    };
    const answer = await reads.source.read([folder]);
    expect(answer.kind === 'stored' && answer.states.get(folderKey(folder))).toEqual({
      state: 'refused',
      problem: 'It is too large.',
    });
    expect(await database.db.select().from(publicPlugins)).toEqual([]);
    gitHub.reader.readFolders = read;
  });

  it('are read on the asker’s part, and kept with no word of that marketplace’s own', async () => {
    const { repository } = gitHub.repository('sprocket/outside', pluginFiles('kit', 'outside'));
    const reads = catalogOf().publicReads(UMBRELLA);
    const place = await reads.place('sprocket/outside', null, 'kit');
    if (place.kind !== 'folder') throw new Error(place.kind);
    const secret = { ...place.folder, path: 'a-secret-project' };
    const read = await reads.source.read([place.folder, secret]);
    expect(read).toMatchObject({ kind: 'stored' });
    // The folder that is not there is kept nowhere: its path is the private marketplace's word.
    const kept = await database.db.select({ path: publicPlugins.path }).from(publicPlugins);
    expect(kept).toEqual([{ path: 'kit' }]);
    const digestOf = (folder: typeof secret) => {
      const state = read.kind === 'stored' ? read.states.get(folderKey(folder)) : undefined;
      return state?.state === 'read' ? state.digest : '';
    };
    expect(await reads.source.files(secret, digestOf(secret))).toBeNull();
    const files = await reads.source.files(place.folder, digestOf(place.folder));
    expect(files?.texts).toHaveLength(2);
    expect(place.folder.commit).toBe(repository.main);
  });

  it('are refused in words when anyone cannot read them', async () => {
    const reads = catalogOf().publicReads(UMBRELLA);
    expect(await reads.place('sprocket/nowhere', null, '')).toEqual({
      kind: 'refused',
      problem: PRIVATE_ELSEWHERE,
    });
    const pinned = {
      home: 'public' as const,
      repository: 'sprocket/nowhere',
      commit: 'c'.repeat(40),
      path: '',
    };
    expect(await reads.source.read([pinned])).toEqual({
      kind: 'refused',
      problem: PRIVATE_ELSEWHERE,
    });
  });
});

describe('a list Consola keeps', () => {
  const LIST = KEPT_LISTS[1];
  if (!LIST) throw new Error('No kept list.');
  const key: CatalogKey = { repositoryId: LIST.repositoryId, ref: null, path: '' };
  const other = KEPT_LISTS[0]?.repository ?? '';
  const HOUR = 60 * 60;
  /** Its list: two plugins of its own, one pinned elsewhere, one on a branch elsewhere. */
  const kept = (sha: string, skill?: string) => ({
    ...marketplaceFile([
      { name: 'notes' },
      { name: 'review-kit' },
      { name: 'pinned', source: { source: 'github', repo: 'sprocket/pinned', sha } },
      { name: 'moving', source: { source: 'github', repo: 'sprocket/moving' } },
      { name: 'program', source: { source: 'npm', package: 'sprocket' } },
    ]),
    ...pluginFiles('plugins/notes', 'notes', skill),
    ...pluginFiles('plugins/review-kit', 'review-kit', skill),
  });
  const asked = () => gitHub.askedSince().filter((each) => !each.includes(other));
  const setUp = () => {
    const pinned = gitHub.repository('sprocket/pinned', pluginFiles('', 'pinned'));
    const moving = gitHub.repository('sprocket/moving', pluginFiles('', 'moving'));
    const list = gitHub.repository(LIST.repository, kept(pinned.repository.main), key.repositoryId);
    wanted = [];
    return { pinned, moving, list, catalog: catalogOf() };
  };

  it('loads by itself at first, with every plugin of its own repository', async () => {
    const { catalog } = setUp();
    expect((await catalog.listings([{ ...key, names: null }])).length).toBe(0);
    expect(await catalog.syncDue()).toBe(1);
    expect(await statesOf(key)).toEqual({ notes: 'ready', 'review-kit': 'ready' });
    // Its list, then its own folders: no call for them, and none to another repository.
    expect(asked()).toEqual([
      `resolve ${LIST.repository}`,
      `read ${LIST.repository} .claude-plugin`,
      `read ${LIST.repository} plugins/notes plugins/review-kit`,
    ]);
    expect((await listingOf(key)).sync.state).toBe('ok');
    // It is used by nobody, and stays.
    now += 10 * UNUSED_GRACE_SECONDS;
    await catalog.cleanUp();
    now += UNUSED_GRACE_SECONDS;
    await catalog.cleanUp();
    expect((await listingOf(key)).marketplace.plugins).toHaveLength(5);
  });

  it('says why its first load failed, and when it is tried again', async () => {
    const { catalog } = setUp();
    gitHub.state.down = true;
    expect(await catalog.syncDue()).toBe(0);
    expect(await listingOf(key)).toMatchObject({
      commit: '',
      sync: {
        state: 'failed',
        problem: 'GitHub did not answer.',
        nextSyncAt: new Date((now + HOUR) * 1000).toISOString(),
      },
    });
    gitHub.state.down = false;
    now += HOUR;
    expect(await catalog.syncDue()).toBe(1);
    expect((await listingOf(key)).commit).not.toBe('');
  });

  it('is said to be being read, to a link to a folder of it, until it was read', async () => {
    gitHub.repository(LIST.repository, tools(['notes']), LIST.repositoryId);
    const catalog = catalogOf();
    const folder = () => catalog.lookUp(LIST.repository, 'main', 'plugins/notes', SPROCKET);
    const unread = { kind: 'invalid', problems: [{ path: 'link', message: KEPT_LIST_UNREAD }] };
    // Before there is a row of it, and while that row is empty.
    expect(await folder()).toEqual(unread);
    await store.ensureListings(KEPT_LISTS, new Date(now * 1000).toISOString());
    expect(await folder()).toEqual(unread);
    expect(await database.db.select().from(publicPluginListings)).toHaveLength(KEPT_LISTS.length);
    await catalog.syncDue();
    expect(await folder()).toMatchObject({ kind: 'found', ...key, name: 'notes' });
    // The list itself is answered as it is.
    expect(await catalog.lookUp(LIST.repository, 'main', '', SPROCKET)).toMatchObject(key);
  });

  it('counts no failed lookup for a list it has not read yet', async () => {
    gitHub.repository(LIST.repository, tools(['notes']), LIST.repositoryId);
    const catalog = catalogOf();
    for (let index = 0; index < PUBLIC_READS.failed.person + 2; index++) {
      expect(
        await catalog.lookUp(LIST.repository, 'main', 'plugins/notes', SPROCKET),
      ).toMatchObject({ kind: 'invalid' });
    }
  });

  it('leaves unread, never refused, what one missed download was of', async () => {
    gitHub.repository(LIST.repository, tools(['notes', 'review-kit']), LIST.repositoryId);
    const read = gitHub.reader.readFolders;
    let missed = 0;
    gitHub.reader.readFolders = async (repository, sha, folders) => {
      if (folders[0]?.path.startsWith('plugins/') && missed++ === 0) return { kind: 'unavailable' };
      return read(repository, sha, folders);
    };
    const catalog = catalogOf();
    await catalog.syncDue();
    const { entries, sync } = await listingOf(key);
    expect(entries).toEqual({});
    expect(sync).toMatchObject({
      state: 'failed',
      problem: 'GitHub did not answer. 2 plugins are still to read.',
      nextSyncAt: new Date((now + 3600) * 1000).toISOString(),
    });
    expect(await catalog.read(key, 'notes', SPROCKET)).toEqual({ state: 'ready' });
    now += 3600;
    await catalog.syncDue();
    expect(await statesOf(key)).toEqual({ notes: 'ready', 'review-kit': 'ready' });
  });

  describe('with an installed plugin elsewhere that GitHub never answers for', () => {
    /** One round each ten minutes, as the process runs them, and how many of them synced the list. */
    const syncsIn = async (catalog: Catalog, hours: number) => {
      let syncs = 0;
      for (let round = 0; round < hours * 6; round++) {
        now += 600;
        await catalog.syncDue();
        syncs += asked().filter((each) => each === `resolve ${LIST.repository}`).length;
      }
      return syncs;
    };

    it('is no failed list, and names it to nobody', async () => {
      const { catalog, pinned, list } = setUp();
      wanted = ['pinned'];
      gitHub.state.unanswered.add('sprocket/pinned');
      await catalog.syncDue();
      const { sync, problems, entries } = await listingOf(key);
      expect(sync).toMatchObject({ state: 'ok', problem: null, syncedCommit: expect.any(String) });
      expect(entries.pinned).toBeUndefined();
      expect(JSON.stringify([sync, problems])).not.toContain('pinned');
      // Nor one whose version changed since.
      gitHub.state.unanswered.clear();
      await catalog.read(key, 'pinned', SPROCKET);
      expect(await statesOf(key)).toMatchObject({ pinned: 'ready' });
      list.push(kept(pinned.push(pluginFiles('', 'pinned', 'Newer.'))));
      gitHub.state.unanswered.add('sprocket/pinned');
      now += 26 * HOUR;
      await catalog.syncDue();
      expect((await listingOf(key)).sync).toMatchObject({ state: 'ok', problem: null });
    });

    it('is asked of it every hour three times, then daily', async () => {
      const { catalog } = setUp();
      wanted = ['pinned'];
      gitHub.state.unanswered.add('sprocket/pinned');
      await catalog.syncDue();
      gitHub.askedSince();
      expect(await syncsIn(catalog, 12)).toBe(3);
      expect(await syncsIn(catalog, 48)).toBeLessThanOrEqual(3 * 4);
      // It is read as soon as GitHub answers for it.
      gitHub.state.unanswered.clear();
      await syncsIn(catalog, 26);
      expect(await statesOf(key)).toMatchObject({ pinned: 'ready' });
    });

    it('is read daily of everything else', async () => {
      const { catalog, moving } = setUp();
      await catalog.syncDue();
      await catalog.read(key, 'moving', SPROCKET);
      wanted = ['pinned', 'moving'];
      gitHub.state.unanswered.add('sprocket/pinned');
      await syncsIn(catalog, 26);
      const moved = moving.push(pluginFiles('', 'moving', 'Newer.'));
      await syncsIn(catalog, 30);
      expect((await listingOf(key)).entries.moving).toMatchObject({ commit: moved });
    });
  });

  it('is never read of another repository that has its name', async () => {
    const { list, catalog } = setUp();
    await catalog.syncDue();
    const before = await listingOf(key);
    list.remove();
    gitHub.repository(LIST.repository, tools(['bad']));
    now += 26 * HOUR;
    await catalog.syncDue();
    const after = await listingOf(key);
    expect(after.marketplace).toEqual(before.marketplace);
    expect(after.sync.state).toBe('failed');
    expect(await catalog.lookUp(LIST.repository, null, '', SPROCKET)).not.toMatchObject(key);
  });

  it('reads, daily, its own plugins and what is installed, and only where there is something new', async () => {
    const { list, pinned, catalog } = setUp();
    await catalog.syncDue();
    for (const name of ['pinned', 'moving']) await catalog.read(key, name, SPROCKET);
    wanted = ['pinned', 'moving'];
    gitHub.askedSince();
    now += 26 * HOUR;
    await catalog.syncDue();
    // A commit that did not move asks nothing; a branch is asked.
    expect(asked()).toEqual([`resolve ${LIST.repository}`, 'resolve sprocket/moving']);

    const moved = pinned.push(pluginFiles('', 'pinned', 'Another.'));
    list.push(kept(moved, 'Newer.'));
    now += 26 * HOUR;
    await catalog.syncDue();
    const { entries } = await listingOf(key);
    expect(entries.pinned).toMatchObject({ state: 'ready', commit: moved });
    expect(entries.notes).toMatchObject({ state: 'ready', commit: list.repository.main });

    // With nothing installed, a row whose entry changed is not read again: it goes.
    wanted = [];
    list.push(kept(pinned.push(pluginFiles('', 'pinned', 'Newest.'))));
    now += 26 * HOUR;
    await catalog.syncDue();
    const states = await statesOf(key);
    expect(states.pinned).toBeUndefined();
    // One whose entry is word for word the same stays.
    expect(states.moving).toBe('ready');
  });

  it('is synced every 18 hours, so its own plugins are installed with no call at any time', async () => {
    const { catalog } = setUp();
    await catalog.syncDue();
    const { commit, sync } = await listingOf(key);
    expect(Date.parse(sync.nextSyncAt ?? '') / 1000).toBe(now + 18 * HOUR);
    const offered: string[] = [];
    for (let round = 0; round < 3 * 24 * 6; round++) {
      now += 600;
      await catalog.syncDue();
      offered.push(...(await catalog.installable(key, ['notes'], commit, [])).keys());
    }
    expect(offered).toHaveLength(3 * 24 * 6);
    // Its own calls alone, within the round's part: the list, every 18 hours.
    const resolves = asked().filter((each) => each === `resolve ${LIST.repository}`);
    expect(resolves).toHaveLength(1 + Math.floor((3 * 24) / 18));
  });

  it('answers a link to it, or to a plugin’s own folder in it, from what is stored', async () => {
    const { catalog } = setUp();
    await catalog.syncDue();
    for (const ref of [null, 'main']) {
      expect(await catalog.lookUp(LIST.repository, ref, '', SPROCKET)).toMatchObject({
        ...key,
        name: null,
      });
      expect(await catalog.lookUp(LIST.repository, ref, 'plugins/notes', SPROCKET)).toMatchObject({
        ...key,
        name: 'notes',
      });
    }
    expect(await database.db.select().from(publicPluginListings)).toHaveLength(2);
  });
});

describe('the daily round', () => {
  it('syncs the kept lists first, then only so many links, and only those installed from', async () => {
    for (const { repository, repositoryId } of KEPT_LISTS) {
      gitHub.repository(repository, tools(['notes']), repositoryId);
    }
    wanted = [];
    const catalog = catalogOf();
    for (let index = 0; index < LINKS_PER_ROUND + 3; index++) {
      const name = `sprocket/link-${index}`;
      gitHub.repository(name, tools(['notes']));
      const asker = { workspace: name, person: name };
      const found = await catalog.lookUp(name, null, '', asker);
      if (found.kind !== 'found') throw new Error(found.kind);
      const { repositoryId, repository } = found;
      const isInstalled = index !== 1;
      added.push({ ...{ repositoryId, ref: null, path: '', repository }, isInstalled });
    }
    now += 26 * 3600;
    gitHub.askedSince();
    const resolved = () =>
      gitHub.askedSince().flatMap((each) => (each.startsWith('resolve ') ? [each.slice(8)] : []));
    await catalog.syncDue();
    const first = resolved();
    expect(first.slice(0, KEPT_LISTS.length).sort()).toEqual(
      KEPT_LISTS.map(({ repository }) => repository).sort(),
    );
    expect(first).toHaveLength(KEPT_LISTS.length + LINKS_PER_ROUND);
    now += 3600;
    await catalog.syncDue();
    const second = resolved();
    // The rest have their turn the next time, and the one nothing is installed from has none.
    expect([...first, ...second].filter((each) => each.startsWith('sprocket/')).sort()).toEqual(
      added.flatMap((each) => (each.isInstalled ? [each.repository] : [])).sort(),
    );
  });
});

describe('opening a plugin', () => {
  const HOUR = 60 * 60;
  const calls = () =>
    gitHub.askedSince().reduce(
      (spent, each) => ({
        calls: spent.calls + (each.startsWith('resolve ') ? 2 : each.startsWith('see ') ? 1 : 0),
        downloads: spent.downloads + (each.startsWith('read ') ? 1 : 0),
      }),
      { calls: 0, downloads: 0 },
    );
  const setUp = async (limits: Partial<SyncLimits> = {}) => {
    const outside = gitHub.repository('sprocket/outside', {
      ...pluginFiles('one', 'one'),
      ...pluginFiles('two', 'two'),
    });
    const branch = gitHub.repository('sprocket/branch', pluginFiles('', 'branch'));
    const at = (path: string) => ({
      source: 'git-subdir',
      url: 'sprocket/outside',
      path,
      sha: outside.repository.main,
    });
    const list = {
      ...marketplaceFile([
        { name: 'own' },
        { name: 'one', source: at('one') },
        { name: 'two', source: at('two') },
        { name: 'branch', source: { source: 'github', repo: 'sprocket/branch' } },
        { name: 'program', source: { source: 'npm', package: 'sprocket' } },
      ]),
      ...pluginFiles('plugins/own', 'own'),
    };
    const market = gitHub.repository(REPOSITORY, list);
    wanted = [];
    const catalog = catalogOf(limits);
    const { key } = await open(catalog);
    gitHub.askedSince();
    return {
      outside,
      branch,
      market,
      list,
      catalog,
      key,
      listing: { ...key, repository: REPOSITORY },
    };
  };
  const READY = { state: 'ready' };

  it('reads it alone, at what the plan says it costs, and once', async () => {
    const { catalog, key } = await setUp();
    expect(await statesOf(key)).toEqual({});
    const costOf = async (name: string, asker = SPROCKET) => {
      expect(await catalog.read(key, name, asker)).toEqual(READY);
      return calls();
    };
    // In the list's own repository, whose list was just read.
    expect(await costOf('own')).toEqual({ calls: 0, downloads: 1 });
    // Pinned in another repository, then another of a repository found public lately.
    expect(await costOf('one')).toEqual({ calls: 1, downloads: 1 });
    expect(await costOf('two')).toEqual({ calls: 0, downloads: 1 });
    expect(await costOf('branch')).toEqual({ calls: 2, downloads: 1 });
    for (const name of ['own', 'one', 'two', 'branch']) {
      expect(await costOf(name, UMBRELLA)).toEqual({ calls: 0, downloads: 0 });
    }
    now += 21 * HOUR;
    expect(await costOf('one')).toEqual({ calls: 1, downloads: 0 });
    // One Consola never reads is refused from the list alone.
    expect(await catalog.read(key, 'program', SPROCKET)).toMatchObject({ state: 'refused' });
    expect(calls()).toEqual({ calls: 0, downloads: 0 });
  });

  it('is one reading for two workspaces that ask at once, and the first pays', async () => {
    const { catalog, key } = await setUp();
    let go = () => {};
    gitHub.state.gate = new Promise((resolve) => {
      go = resolve;
    });
    const both = [catalog.read(key, 'one', SPROCKET), catalog.read(key, 'one', UMBRELLA)];
    go();
    expect(await Promise.all(both)).toEqual([READY, READY]);
    expect(calls()).toEqual({ calls: 1, downloads: 1 });
  });

  describe('that another workspace opened too', () => {
    const EVIL = { workspace: 'evil', person: 'mallory' };
    /** A workspace whose own plugins download only once `go` is called, and one of `setUp`'s catalog. */
    const slowly = async () => {
      const { catalog, key } = await setUp();
      const names = Array.from({ length: 6 }, (_, index) => `slow-${index}`);
      gitHub.repository('evil/slow', tools(names));
      const found = await catalog.lookUp('evil/slow', null, '', EVIL);
      if (found.kind !== 'found') throw new Error(found.kind);
      const theirs = { repositoryId: found.repositoryId, ref: null, path: '' };
      let go = () => {};
      const gate = new Promise<void>((resolve) => {
        go = resolve;
      });
      const read = gitHub.reader.readFolders;
      gitHub.reader.readFolders = async (repository, ...asked) => {
        if (repository === 'evil/slow') await gate;
        return read(repository, ...asked);
      };
      gitHub.askedSince();
      const slow = names.map((name) => catalog.read(theirs, name, EVIL));
      return { catalog, key, slow, go };
    };
    const soon = () => new Promise((resolve) => setTimeout(resolve, 30));

    it('waits behind none of that workspace’s own', async () => {
      const { catalog, key, slow, go } = await slowly();
      await soon();
      const queued = catalog.read(key, 'one', EVIL);
      // A page that asks again while it waits is one reading.
      const again = catalog.read(key, 'one', EVIL);
      await soon();
      expect(await Promise.race([catalog.read(key, 'one', SPROCKET), soon()])).toEqual(READY);
      go();
      expect(await Promise.all([queued, again])).toEqual([READY, READY]);
      await Promise.all(slow);
      const asked = gitHub.askedSince().filter((each) => each.includes('sprocket/outside'));
      expect(asked).toEqual(['see sprocket/outside', 'read sprocket/outside one']);
    });

    it('is read on its own when that one ends for want of its own share', async () => {
      const { catalog, key } = await setUp();
      // Eighteen of their twenty calls.
      for (let index = 0; index < 9; index++) {
        gitHub.repository(`evil/link-${index}`, tools(['notes']));
        await catalog.lookUp(`evil/link-${index}`, null, '', EVIL);
      }
      expect(await catalog.read(key, 'one', EVIL)).toEqual(READY);
      // It asks which commit the branch names, for which they have one call left of two.
      const both = [catalog.read(key, 'branch', EVIL), catalog.read(key, 'branch', SPROCKET)];
      expect(await Promise.all(both)).toEqual([
        { state: 'waiting', resumesAt: new Date((now + 3600) * 1000).toISOString() },
        READY,
      ]);
    });

    it('is the newer one for whoever has reads left, when an older one is all they can have', async () => {
      const { catalog, key, branch } = await setUp();
      expect(await catalog.read(key, 'branch', SPROCKET)).toEqual(READY);
      branch.push(pluginFiles('', 'branch', 'Newer.'));
      now += 20 * HOUR + 1;
      await catalog.lookUp('sprocket/branch', null, '', { workspace: 'x', person: 'x' });
      for (let index = 0; index < 10; index++) {
        gitHub.repository(`evil/link-${index}`, tools(['notes']));
        await catalog.lookUp(`evil/link-${index}`, null, '', EVIL);
      }
      const both = [catalog.read(key, 'branch', EVIL), catalog.read(key, 'branch', SPROCKET)];
      expect(await Promise.all(both)).toEqual([READY, READY]);
      expect((await listingOf(key)).entries.branch).toMatchObject({
        commit: branch.repository.main,
      });
    });
  });

  it('waits for a limit, and says until when', async () => {
    const { catalog, key } = await setUp();
    const resetsAt = new Date((now + 1800) * 1000).toISOString();
    gitHub.state.limitedUntil = resetsAt;
    expect(await catalog.read(key, 'one', SPROCKET)).toEqual({
      state: 'waiting',
      resumesAt: resetsAt,
    });
    expect(await statesOf(key)).toEqual({});
    gitHub.state.limitedUntil = null;
    now += 1800;
    expect(await catalog.read(key, 'one', SPROCKET)).toEqual(READY);

    // Its own part of an hour.
    const catalogToo = catalogOf();
    for (let index = 0; index < 60; index++) {
      gitHub.repository(`sprocket/tools-${index}`, tools(['notes']));
      await catalogToo.lookUp(`sprocket/tools-${index}`, null, '', SPROCKET);
    }
    expect(await catalogToo.read(key, 'branch', SPROCKET)).toEqual({
      state: 'waiting',
      resumesAt: new Date((now + 3600) * 1000).toISOString(),
    });
    expect(await catalogToo.read(key, 'branch', UMBRELLA)).toEqual(READY);
  });

  it('answers a version stored earlier while a newer one cannot be read', async () => {
    const { catalog, key, listing, market, list } = await setUp();
    expect(await catalog.read(key, 'own', SPROCKET)).toEqual(READY);
    const commit = market.repository.main;
    market.push({ ...list, ...pluginFiles('plugins/own', 'own', 'Newer.') });
    now += 601;
    await catalog.refresh(listing, SPROCKET);
    gitHub.state.unanswered.add(REPOSITORY);
    expect(await catalog.read(key, 'own', SPROCKET)).toEqual(READY);
    expect((await listingOf(key)).entries.own).toMatchObject({ commit });
    gitHub.state.unanswered.clear();
    expect(await catalog.read(key, 'own', SPROCKET)).toEqual(READY);
    expect((await listingOf(key)).entries.own).toMatchObject({ commit: market.repository.main });
  });

  it('answers none whose repository there is no asking of now, unless it was found public lately', async () => {
    const { catalog, key } = await setUp();
    expect(await catalog.read(key, 'branch', SPROCKET)).toEqual(READY);
    now += 21 * HOUR;
    const resetsAt = new Date((now + 1800) * 1000).toISOString();
    gitHub.state.limitedUntil = resetsAt;
    const waiting = { state: 'waiting', resumesAt: resetsAt };
    expect(await catalog.read(key, 'branch', SPROCKET)).toEqual(waiting);
    gitHub.state.limitedUntil = null;
    now += 1801;
    expect(await catalog.read(key, 'branch', SPROCKET)).toEqual(READY);
  });

  it('is what an install may be of, only while its repository was found public lately, or is held', async () => {
    const { outside, catalog, key } = await setUp();
    expect(await catalog.read(key, 'one', SPROCKET)).toEqual(READY);
    const { commit, entries } = await listingOf(key);
    const held = entries.one?.state === 'ready' ? [entries.one] : [];
    const installable = async (having: ContentKey[] = []) => [
      ...(await catalog.installable(key, ['one', 'own'], commit, having)).keys(),
    ];
    expect(await installable()).toEqual(['one']);
    outside.repository.private = true;
    now += 20 * HOUR + 1;
    // A page still shows it, and nobody installs it without asking again.
    expect([...(await catalog.ready(key, ['one'], commit)).keys()]).toEqual(['one']);
    expect(await installable()).toEqual([]);
    expect(await installable(held)).toEqual(['one']);
    expect(await catalog.installable(key, ['one'], 'another', held)).toEqual(new Map());
  });

  it('keeps no word of a GitHub that did not answer', async () => {
    const { catalog, key } = await setUp();
    gitHub.state.unanswered.add('sprocket/outside');
    expect(await catalog.read(key, 'one', SPROCKET)).toEqual({ state: 'failed' });
    gitHub.state.down = true;
    expect(await catalog.read(key, 'branch', SPROCKET)).toEqual({ state: 'failed' });
    expect(await statesOf(key)).toEqual({});
    gitHub.state.down = false;
    gitHub.state.unanswered.clear();
    expect(await catalog.read(key, 'one', SPROCKET)).toEqual(READY);
  });

  it('has at most so many of one workspace’s wait at once', async () => {
    const names = Array.from({ length: 14 }, (_, index) => `k${index}`);
    gitHub.repository(REPOSITORY, tools(names));
    wanted = [];
    const catalog = catalogOf();
    const { key } = await open(catalog);
    let go = () => {};
    gitHub.state.gate = new Promise((resolve) => {
      go = resolve;
    });
    const all = Promise.all(names.map((name) => catalog.read(key, name, SPROCKET)));
    // Another workspace's does not wait behind them.
    await new Promise((resolve) => setTimeout(resolve, 20));
    go();
    const states = (await all).map(({ state }) => state);
    expect(states.filter((state) => state === 'ready')).toHaveLength(10);
    expect((await all).filter(({ state }) => state === 'waiting')).toEqual(
      Array.from({ length: 4 }, () => ({ state: 'waiting', resumesAt: null })),
    );
  });

  it('is not lost to a sync that runs meanwhile, nor saved over a list that moved', async () => {
    const { catalog, key, listing, market, list } = await setUp();
    now += 601;
    let go = () => {};
    const held = new Promise<void>((resolve) => {
      go = resolve;
    });
    // A sync that reads its list, and waits before it saves.
    const slow: CatalogStore = {
      ...store,
      async saveSync(...saved) {
        await held;
        return store.saveSync(...saved);
      },
    };
    const syncing = createCatalog({
      reader: gitHub.reader,
      store: slow,
      users: {
        listingsInUse: async () => added.map((each) => ({ isInstalled: true, ...each })),
        installedEntries: async () => [],
        contentsInUse: async () => [],
      },
      clock: { nowSeconds: () => now },
      run: createLanes(1),
      log: reported.log,
    }).refresh(listing, SPROCKET);
    expect(await catalog.read(key, 'one', UMBRELLA)).toEqual(READY);
    go();
    expect(await syncing).toEqual({ kind: 'synced', cut: false });
    expect(await statesOf(key)).toEqual({ one: 'ready' });

    // The list moves while a plugin of the old one is read.
    now += 601;
    let open = () => {};
    gitHub.state.gate = new Promise((resolve) => {
      open = resolve;
    });
    const reading = catalog.read(key, 'own', UMBRELLA);
    await new Promise((resolve) => setTimeout(resolve, 20));
    gitHub.state.gate = null;
    market.push({ ...list, 'README.md': 'x' });
    await catalog.refresh(listing, SPROCKET);
    open();
    expect(await reading).toEqual({ state: 'reading' });
    expect((await statesOf(key)).own).toBeUndefined();
    expect(await catalog.read(key, 'own', UMBRELLA)).toEqual(READY);
  });

  describe('of a repository that was hidden for a while', () => {
    const REFUSED = { state: 'refused', problem: PRIVATE_ELSEWHERE };
    const cleanedUp = async (catalog: Catalog) => {
      for (const wait of [1, UNUSED_GRACE_SECONDS + 1]) {
        now += wait;
        await catalog.cleanUp();
      }
    };

    it.each([
      ['with its files stored', true],
      ['never read before', false],
    ])('is refused, and asked again when it is opened a day later: %s', async (_what, isStored) => {
      const { outside, catalog, key } = await setUp();
      if (isStored) expect(await catalog.read(key, 'one', SPROCKET)).toEqual(READY);
      outside.repository.private = true;
      now += 21 * HOUR;
      expect(await catalog.read(key, 'one', SPROCKET)).toEqual(REFUSED);
      // It says nothing of any files, and what is stored of them goes.
      expect((await listingOf(key)).entries.one).toMatchObject({ commit: null });
      await cleanedUp(catalog);
      outside.repository.private = false;
      gitHub.askedSince();
      expect(await catalog.read(key, 'one', SPROCKET)).toEqual(REFUSED);
      expect(calls()).toEqual({ calls: 0, downloads: 0 });
      now += 21 * HOUR;
      expect(await catalog.read(key, 'one', SPROCKET)).toEqual(READY);
    });

    it('is asked again as it is opened after a Sync now', async () => {
      const { outside, catalog, key, listing } = await setUp();
      outside.repository.private = true;
      expect(await catalog.read(key, 'one', SPROCKET)).toEqual(REFUSED);
      outside.repository.private = false;
      expect(await catalog.read(key, 'one', SPROCKET)).toEqual(REFUSED);
      now += 601;
      expect(await catalog.refresh(listing, SPROCKET)).toEqual({ kind: 'synced', cut: false });
      expect(await catalog.read(key, 'one', SPROCKET)).toEqual(READY);
    });

    it('is found again by the daily sync once it is installed, and so is its update', async () => {
      const { outside, catalog, key, market } = await setUp();
      wanted = ['one'];
      expect(await catalog.read(key, 'one', SPROCKET)).toEqual(READY);
      const { state: _state, ...content } = ((await listingOf(key)).entries.one ?? {}) as Extract<
        Awaited<ReturnType<typeof listingOf>>['entries'][string],
        { state: 'ready' }
      >;
      installed.push(content);
      const newer = outside.push(pluginFiles('one', 'one', 'Newer.'));
      market.push(
        marketplaceFile([
          {
            name: 'one',
            source: { source: 'git-subdir', url: 'sprocket/outside', path: 'one', sha: newer },
          },
        ]),
      );
      outside.repository.private = true;
      now += 26 * HOUR;
      await catalog.syncDue();
      expect((await listingOf(key)).entries.one).toEqual({ ...REFUSED, commit: null });
      outside.repository.private = false;
      now += 26 * HOUR;
      await catalog.syncDue();
      expect((await listingOf(key)).entries.one).toMatchObject({ state: 'ready', commit: newer });
    });

    it('keeps the words of files that cannot be installed, with no download a day', async () => {
      const { catalog, key, market, list } = await setUp();
      market.push({ ...list, 'plugins/own/.claude-plugin/plugin.json': '{' });
      wanted = ['own'];
      now += 601;
      const listing = { ...key, repository: REPOSITORY };
      await catalog.refresh(listing, SPROCKET);
      expect(await statesOf(key)).toEqual({ own: 'refused' });
      await cleanedUp(catalog);
      gitHub.askedSince();
      now += 26 * HOUR;
      await catalog.syncDue();
      // Commit unchanged and refused plugin already dropped: no archive download at all.
      expect(calls()).toMatchObject({ downloads: 0 });
      expect(await statesOf(key)).toEqual({ own: 'refused' });
    });
  });

  it('keeps little of what was opened from a link and nobody installed, the last opened first', async () => {
    const names = ['a', 'b', 'c', 'd'];
    gitHub.repository(REPOSITORY, tools(names, 'x'.repeat(200)));
    wanted = ['b'];
    // Room for two of them.
    const catalog = catalogOf({ opened: 1200 });
    const { key } = await open(catalog);
    const openedOf = async () => Object.keys(await statesOf(key)).sort();
    for (const name of ['a', 'b', 'c']) {
      now += 1;
      expect(await catalog.read(key, name, SPROCKET)).toEqual(READY);
    }
    // One somebody installed counts for nothing here.
    expect(await openedOf()).toEqual(['a', 'b', 'c']);
    now += 1;
    expect(await catalog.read(key, 'd', SPROCKET)).toEqual(READY);
    expect(await openedOf()).toEqual(['b', 'c', 'd']);
    // Opened again, it is read again, and takes the place of the one opened longest ago.
    now += 1;
    expect(await catalog.read(key, 'a', SPROCKET)).toEqual(READY);
    expect(await openedOf()).toEqual(['a', 'b', 'd']);
    // However large, the one just opened stays.
    const tiny = catalogOf({ opened: 1 });
    expect(await tiny.read(key, 'c', SPROCKET)).toEqual(READY);
    expect(await openedOf()).toEqual(['b', 'c']);
    // What is dropped goes after the grace, and what is installed stays.
    for (const wait of [1, UNUSED_GRACE_SECONDS + 1]) {
      now += wait;
      await catalog.cleanUp();
    }
    expect((await database.db.select().from(publicPlugins)).map(({ path }) => path).sort()).toEqual(
      ['plugins/b', 'plugins/c'],
    );
  });

  it('is refused in words when its list is full', async () => {
    const { catalog, key } = await setUp({ stored: 100 });
    expect(await catalog.read(key, 'one', SPROCKET)).toEqual(READY);
    expect(await catalog.read(key, 'two', SPROCKET)).toMatchObject({
      state: 'refused',
      problem: expect.stringContaining('Its list holds more than'),
    });
    expect(await statesOf(key)).toEqual({ one: 'ready', two: 'refused' });
  });
});

describe('a link to a folder', () => {
  it('is a list of the one plugin there, named by the repository and the folder', async () => {
    gitHub.repository('sprocket/agent-plugins', {
      ...tools(['notes', 'review-kit']),
      'plugins/empty/README.md': 'x',
    });
    const catalog = catalogOf();
    const found = await catalog.lookUp('sprocket/agent-plugins', 'main', 'plugins/notes', SPROCKET);
    expect(found).toMatchObject({ kind: 'found', ref: null, path: 'plugins/notes', name: null });
    if (found.kind !== 'found') return;
    const key = { repositoryId: found.repositoryId, ref: found.ref, path: found.path };
    const listing = await listingOf(key);
    expect(listing.marketplace).toMatchObject({
      name: 'sprocket/agent-plugins/plugins/notes',
      plugins: [{ name: 'notes', source: { kind: 'path', path: 'plugins/notes' } }],
    });
    gitHub.askedSince();
    expect(await catalog.read(key, 'notes', SPROCKET)).toEqual({ state: 'ready' });
    expect(gitHub.askedSince()).toEqual(['read sprocket/agent-plugins plugins/notes']);

    // The whole repository is another list, and a folder with no plugin is none.
    const whole = await catalog.lookUp('sprocket/agent-plugins', null, '', SPROCKET);
    expect(whole).toMatchObject({ kind: 'found', path: '' });
    expect(
      await catalog.lookUp('sprocket/agent-plugins', null, 'plugins/empty', SPROCKET),
    ).toMatchObject({ kind: 'invalid', problems: [{ path: 'plugins/empty' }] });
    expect(await database.db.select().from(publicPluginListings)).toHaveLength(2);
  });

  it('at a commit stays there, and one at a ref that is not there is refused', async () => {
    const { repository, push } = gitHub.repository('sprocket/agent-plugins', tools(['notes']));
    const first = repository.main;
    push(tools(['notes', 'review-kit']));
    const catalog = catalogOf();
    const found = await catalog.lookUp('sprocket/agent-plugins', first, '', SPROCKET);
    expect(found).toMatchObject({ kind: 'found', ref: first });
    if (found.kind !== 'found') return;
    const listing = await listingOf({ ...found, ref: first });
    expect(listing.marketplace.plugins).toHaveLength(1);
    expect(await catalog.lookUp('sprocket/agent-plugins', 'nope', '', SPROCKET)).toMatchObject({
      kind: 'invalid',
    });
  });
});

describe('sync transport and performance optimizations', () => {
  it('reuses the stored listing and skips rewriting public_plugin_listed when commit is unchanged', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes', 'review-kit']));
    const catalog = catalogOf();
    const { key } = await open(catalog);

    const listedXmins = async () => {
      const result = (await database.db.execute(
        sql.raw('select name, xmin::text as xmin from public_plugin_listed order by name'),
      )) as { rows: Array<{ name: string; xmin: string }> };
      return result.rows;
    };
    const beforeRows = await listedXmins();
    expect(beforeRows.map((row) => row.name)).toEqual(['notes', 'review-kit']);

    gitHub.askedSince();
    now += 600;
    expect(await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET)).toEqual({
      kind: 'synced',
      cut: false,
    });
    // Only metadata resolution ran — zero archive downloads.
    expect(gitHub.askedSince()).toEqual([`resolve ${REPOSITORY}`]);
    // public_plugin_listed rows were not deleted/reinserted.
    expect(await listedXmins()).toEqual(beforeRows);

    // When a new commit is pushed, the listing IS re-read and public_plugin_listed updates.
    push(tools(['notes', 'review-kit', 'extra']));
    now += 600;
    expect(await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET)).toEqual({
      kind: 'synced',
      cut: false,
    });
    const afterRows = await listedXmins();
    expect(afterRows.map((row) => row.name)).toEqual(['extra', 'notes', 'review-kit']);
    expect(afterRows[0]?.xmin).not.toBe(beforeRows[0]?.xmin);
  });

  it('downloads 15 plugins in a single readFolders call, flushes in batches, and parses from memory', async () => {
    const pluginNames = Array.from({ length: 15 }, (_, index) => `p${index}`);
    gitHub.repository(REPOSITORY, tools(pluginNames));
    const filesSpy = vi.spyOn(store, 'files');
    const keepContentSpy = vi.spyOn(store, 'keepContent');
    const catalog = catalogOf();

    const { key } = await open(catalog);
    const readCalls = gitHub.asked.filter((each) => each.startsWith(`read ${REPOSITORY}`));
    // One download for `.claude-plugin` manifest during lookUp, then ONE single-pass download for all 15 plugins.
    expect(readCalls).toHaveLength(2);
    expect(readCalls[0]).toBe(`read ${REPOSITORY} .claude-plugin`);
    expect(readCalls[1]?.split(' ').slice(2)).toHaveLength(15);
    // Flushed to Postgres in two batches (10 + 5) without re-downloading.
    expect(keepContentSpy).toHaveBeenCalledTimes(2);
    // Newly downloaded folders were parsed in memory without re-reading from Postgres.
    expect(filesSpy).not.toHaveBeenCalled();
    expect(Object.keys(await statesOf(key))).toHaveLength(15);
  });

  it('refunds public quota calls when resolve or isPublic returns 304 Not Modified', async () => {
    gitHub.repository(REPOSITORY, tools(['notes']));
    let resolveCalls = 0;
    const cachedReader = {
      ...gitHub.reader,
      async resolve(repository: string, ref: string | null) {
        resolveCalls += 1;
        const answer = await gitHub.reader.resolve(repository, ref);
        if (answer.kind === 'resolved' && resolveCalls > 1) {
          return { ...answer, notModifiedCalls: 2 };
        }
        return answer;
      },
      async isPublic(repository: string) {
        const answer = await gitHub.reader.isPublic(repository);
        if (answer.kind === 'public') return { ...answer, notModified: true as const };
        return answer;
      },
    };
    const catalog = createCatalog({
      reader: cachedReader,
      store,
      users: {
        listingsInUse: async () => added.map((each) => ({ isInstalled: true, ...each })),
        installedEntries: async () => wanted ?? gitHub.everyName(),
        contentsInUse: async () => installed,
      },
      clock: { nowSeconds: () => now },
      run: createLanes(3),
      log: reported.log,
    });

    // Without 304 refunds, 20/hr asker budget would be exhausted after 10 resolves (2 calls each).
    for (let index = 0; index < 15; index += 1) {
      const found = await catalog.lookUp(REPOSITORY, null, '', SPROCKET);
      expect(found.kind).toBe('found');
      if (found.kind === 'found') await found.synced;
    }
    expect(resolveCalls).toBe(15);
  });

  it('scales public metadata quota when AUTHENTICATED_PUBLIC_READS is configured', async () => {
    for (let index = 0; index < 25; index += 1) {
      gitHub.repository(`sprocket/repo-${index}`, tools(['notes']));
    }
    const catalog = createCatalog({
      reader: gitHub.reader,
      store,
      users: {
        listingsInUse: async () => added.map((each) => ({ isInstalled: true, ...each })),
        installedEntries: async () => wanted ?? gitHub.everyName(),
        contentsInUse: async () => installed,
      },
      clock: { nowSeconds: () => now },
      run: createLanes(3),
      log: reported.log,
      reads: AUTHENTICATED_PUBLIC_READS,
    });

    // Default unauthenticated limit is 20 calls/hr per asker (10 resolves); authenticated allows 25+ resolves easily.
    expect(AUTHENTICATED_PUBLIC_READS.asker.calls).toBeGreaterThan(PUBLIC_READS.asker.calls);
    for (let index = 0; index < 25; index += 1) {
      const found = await catalog.lookUp(`sprocket/repo-${index}`, null, '', SPROCKET);
      expect(found.kind).toBe('found');
      if (found.kind === 'found') await found.synced;
    }
  });
});
