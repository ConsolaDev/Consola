import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { PRIVATE_ELSEWHERE } from '../../shared/pluginPlace.js';
import { PUBLIC_READS } from '../domain/catalog.js';
import type { CatalogKey, ContentKey } from '../domain/catalog.js';
import { createCatalog } from './catalog.js';
import { fakePublicGitHub, marketplaceFile, pluginFiles } from './catalog.test-helpers.js';
import type { CatalogStore, FoldersAnswer, PublicContent, ReadAsAnyone } from './ports.js';

// The use cases on the real store, over a GitHub that holds public repositories.

const REPOSITORY = 'sprocket/claude-code-marketplace';
const SPROCKET = 'sprocket';
const UMBRELLA = 'umbrella';

let database: { db: Database; close(): Promise<void> };
let gitHub: ReturnType<typeof fakePublicGitHub>;
let store: CatalogStore;
let now: number;
let added: Array<CatalogKey & { repository: string }>;
let installed: ContentKey[];
let reported: string[];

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
  reported = [];
});

/** A catalog of a process of its own: what it holds in memory is its own too. */
const catalogOf = (limits: Partial<SyncLimits> = {}) =>
  createCatalog(
    {
      reader: gitHub.reader,
      store,
      users: {
        listingsInUse: async () => added,
        contentsInUse: async () => installed,
      },
      clock: { nowSeconds: () => now },
      run: createLanes(3),
      report: (line) => reported.push(line),
    },
    limits,
  );

type Catalog = ReturnType<typeof catalogOf>;

/** A workspace's add: what it opened, synced, and kept as used. */
async function open(catalog: Catalog, repository = REPOSITORY, asker = SPROCKET) {
  const answer = await catalog.open(repository, null, asker);
  if (answer.kind !== 'opened') throw new Error(`open answered ${JSON.stringify(answer)}`);
  const key = { repositoryId: answer.repositoryId, ref: null };
  if (!added.some((each) => each.repositoryId === key.repositoryId)) {
    added.push({ ...key, repository: answer.repository });
  }
  return { key, synced: await answer.synced };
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

  it('downloads only what is not stored, and reads again only what changed', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes', 'review-kit']));
    const catalog = catalogOf();
    const { key } = await open(catalog);
    gitHub.askedSince();
    now += 600;
    await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    expect(gitHub.askedSince()).toEqual([
      `resolve ${REPOSITORY}`,
      `read ${REPOSITORY} .claude-plugin`,
    ]);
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
    expect(await catalog.open(REPOSITORY, null, UMBRELLA)).toEqual({ kind: 'not-found' });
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
    gitHub.repository(REPOSITORY, tools(['notes']));
    const { key } = await open(catalogOf());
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

  it('cut off and taken over saves nothing of its own', async () => {
    const { push } = gitHub.repository(REPOSITORY, tools(['notes']));
    const { key } = await open(catalogOf());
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
      users: { listingsInUse: async () => added, contentsInUse: async () => [] },
      clock: { nowSeconds: () => now },
      run: createLanes(1),
      report: (line) => reported.push(line),
    });
    await catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
    const listing = await listingOf(key);
    expect({ ...listing, sync: null }).toEqual({ ...before, sync: null });
    expect(listing.sync.state).toBe('syncing');
    // Its words name what stopped, never what was read.
    expect(reported.join()).not.toContain('Another text.');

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
    expect(sync).toMatchObject({ state: 'waiting', syncedAt: null });
    expect(sync.problem).toContain('3 plugins are still to read: c, d, e.');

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
    expect(listing.problems.at(-1)?.message).toContain('three');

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
    now += 1199;
    expect(await catalog.refresh(listing, UMBRELLA)).toEqual({ kind: 'busy' });
    expect(await catalog.open('sprocket/another', null, UMBRELLA)).toMatchObject({
      kind: 'rate-limited',
    });
    expect(await catalog.syncDue()).toBe(0);
    expect(gitHub.askedSince()).toEqual([]);

    gitHub.state.limitedUntil = null;
    now += 1;
    expect(await catalog.syncDue()).toBe(1);
    expect((await listingOf(key)).sync.state).toBe('ok');
  });

  it('is shared out: one workspace’s adds never use up another’s, nor the round’s', async () => {
    gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key } = await open(catalog, REPOSITORY, UMBRELLA);
    let opened = 0;
    for (let index = 0; index < 60; index++) {
      gitHub.repository(`sprocket/tools-${index}`, tools(['notes']));
      const answer = await catalog.open(`sprocket/tools-${index}`, null, SPROCKET);
      if (answer.kind !== 'opened') continue;
      await answer.synced;
      opened += 1;
    }
    expect(opened).toBe(PUBLIC_READS.asker.calls / 2);
    expect(await catalog.open('sprocket/tools-1', null, UMBRELLA)).toMatchObject({
      kind: 'opened',
    });
    now += 26 * 3600;
    expect(await catalog.syncDue()).toBe(1);
    expect((await listingOf(key)).sync.state).toBe('ok');
  });

  it('is shared out among many workspaces too: the round keeps its part', async () => {
    const { repository } = gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    for (let asker = 0; asker < 50; asker++) {
      for (let each = 0; each < 10; each++) {
        await catalog.open(`sprocket/nowhere-${asker}-${each}`, null, `workspace-${asker}`);
      }
    }
    expect(gitHub.asked.length * 2).toBe(PUBLIC_READS.askers.calls);
    added.push({ repositoryId: repository.id, ref: null, repository: REPOSITORY });
    expect(await catalog.syncDue()).toBe(1);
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
    // The asker's part of the calls: one repository for the list, and the rest for its entries.
    const first = Object.keys(await statesOf(key)).length;
    expect(first).toBe(PUBLIC_READS.asker.calls / 2 - 1);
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
    expect(rounds).toBeLessThan(5);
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
      users: { listingsInUse: async () => added, contentsInUse: async () => [] },
      clock: { nowSeconds: () => now },
      run: createLanes(1),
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
    await expect(store.createListing({ repositoryId: 1, ref: null }, list)).rejects.toThrow(
      /no credential/,
    );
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
      users: { listingsInUse: async () => [], contentsInUse: async () => [] },
      clock: { nowSeconds: () => now },
      run: createLanes(1),
    });
    expect(await catalog.open(REPOSITORY, null, SPROCKET)).toEqual({ kind: 'not-found' });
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

  it('is read again when a workspace still uses a listing it lost', async () => {
    gitHub.repository(REPOSITORY, tools(['notes']));
    const catalog = catalogOf();
    const { key: listing } = await open(catalog);
    await database.db.delete(publicPluginListings);
    expect(await catalog.syncDue()).toBe(1);
    expect(await statesOf(listing)).toEqual({ notes: 'ready' });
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
    const shown = async () => (await catalog.listings([key]))[0]?.entries ?? {};
    const ready = async () => {
      const { commit } = await listingOf(key);
      return [...(await catalog.ready(key, ['kit', 'kit-again'], commit)).keys()];
    };
    return { outside, catalog, key, listing, shown, ready };
  };

  it('is asked of once a sync, however many entries name it, and not again within a day', async () => {
    const { catalog, listing, ready } = await pinned();
    expect(await ready()).toEqual(['kit', 'kit-again']);
    // As it was read, once: whose files these are.
    expect(seen()).toEqual([`see ${OUTSIDE}`]);
    now += HOUR;
    await catalog.refresh(listing, SPROCKET);
    expect(seen()).toEqual([]);
    now += 20 * HOUR;
    await catalog.refresh(listing, SPROCKET);
    expect(seen()).toEqual([`see ${OUTSIDE}`]);
    expect(await ready()).toEqual(['kit', 'kit-again']);
  });

  it('is refused at the next sync, and what is installed of it is untouched', async () => {
    const { outside, catalog, key, listing, ready } = await pinned();
    const entry = (await listingOf(key)).entries.kit;
    if (entry?.state !== 'ready') throw new Error('not ready');
    const { state: _state, ...content } = entry;
    installed.push(content);
    outside.repository.private = true;
    now += 21 * HOUR;
    await catalog.refresh(listing, SPROCKET);
    expect((await listingOf(key)).entries).toMatchObject({
      kit: { state: 'refused', problem: PRIVATE_ELSEWHERE },
      'kit-again': { state: 'refused', problem: PRIVATE_ELSEWHERE },
    });
    expect(await ready()).toEqual([]);
    now += 10 * UNUSED_GRACE_SECONDS;
    await catalog.cleanUp();
    await catalog.cleanUp();
    expect((await catalog.files(content))?.texts).toHaveLength(2);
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
    const { catalog, key, listing, shown, ready } = await pinned();
    const entry = (await listingOf(key)).entries.kit;
    const ask = gitHub.reader.isPublic;
    gitHub.reader.isPublic = async () => ({ kind: 'unavailable' });
    now += 47 * HOUR;
    // Those there was no asking of are left for the next sync, as they were.
    expect(await catalog.refresh(listing, SPROCKET)).toEqual({ kind: 'synced', cut: true });
    expect(Object.keys(await shown())).toEqual(['kit', 'kit-again']);
    now += 2 * HOUR;
    expect([await shown(), await ready()]).toEqual([{}, []]);
    if (entry?.state !== 'ready') throw new Error('not ready');
    expect(await catalog.files(entry)).not.toBeNull();

    gitHub.reader.isPublic = ask;
    await catalog.refresh(listing, SPROCKET);
    expect(await ready()).toEqual(['kit', 'kit-again']);
  });

  it('re-created under its name is another one: what is stored of the old one is offered no more', async () => {
    const { outside, catalog, key, listing, ready } = await pinned();
    const entry = (await listingOf(key)).entries.kit;
    if (entry?.state !== 'ready') throw new Error('not ready');
    outside.remove();
    const again = gitHub.repository(OUTSIDE, pluginFiles('kit', 'outside', 'Another.'));
    expect(again.repository.id).not.toBe(outside.repository.id);
    now += 21 * HOUR;
    await catalog.refresh(listing, SPROCKET);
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

  describe('that GitHub does not answer for', () => {
    const many = async (count: number) => {
      const names = Array.from({ length: count }, (_, index) => `k${index}`);
      const commits = names.map(
        (name) => gitHub.repository(`sprocket/${name}`, pluginFiles('', name)).repository.main,
      );
      gitHub.repository(
        REPOSITORY,
        marketplaceFile(
          names.map((name, index) => ({
            name,
            source: { source: 'github', repo: `sprocket/${name}`, sha: commits[index] },
          })),
        ),
      );
      const catalog = catalogOf();
      const { key } = await open(catalog);
      now += 21 * HOUR;
      seen();
      const refresh = () => catalog.refresh({ ...key, repository: REPOSITORY }, SPROCKET);
      const silent = new Set<string>();
      const ask = gitHub.reader.isPublic;
      gitHub.reader.isPublic = async (repository) => {
        const answer = await ask(repository);
        return silent.has(repository) ? { kind: 'unavailable' } : answer;
      };
      return { refresh, silent, named: (name: string) => `see sprocket/${name}` };
    };

    it('does not stop the others, and goes behind them the next time', async () => {
      const { refresh, silent, named } = await many(5);
      silent.add('sprocket/k0');
      expect(await refresh()).toEqual({ kind: 'synced', cut: true });
      expect(seen()).toEqual(['k0', 'k1', 'k2', 'k3', 'k4'].map(named));
      now += HOUR;
      expect(await refresh()).toEqual({ kind: 'synced', cut: true });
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
  });

  it('is asked of within what the asker may read, the longest unasked first', async () => {
    const names = Array.from({ length: PUBLIC_READS.asker.calls + 5 }, (_, index) => `k${index}`);
    const commits = names.map(
      (name) => gitHub.repository(`sprocket/${name}`, pluginFiles('', name)).repository.main,
    );
    gitHub.repository(
      REPOSITORY,
      marketplaceFile(
        names.map((name, index) => ({
          name,
          source: { source: 'github', repo: `sprocket/${name}`, sha: commits[index] },
        })),
      ),
    );
    const catalog = catalogOf();
    const { key } = await open(catalog);
    const listing = { ...key, repository: REPOSITORY };
    now += 21 * HOUR;
    seen();
    expect(await catalog.refresh(listing, SPROCKET)).toEqual({ kind: 'synced', cut: true });
    const first = seen();
    // The list's own two calls come first.
    expect(first).toHaveLength(PUBLIC_READS.asker.calls - 2);
    now += HOUR;
    expect(await catalog.refresh(listing, SPROCKET)).toEqual({ kind: 'synced', cut: false });
    const second = seen();
    expect(new Set([...first, ...second]).size).toBe(names.length);
    expect(second).toHaveLength(names.length - first.length);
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
