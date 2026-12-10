import { memoryLog } from '@consola/logging/testing';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGitHubStores } from '../adapters/persistence/gitHubStores.js';
import * as gitHubTables from '../adapters/persistence/gitHubTables.js';
import type { OpenDatabase } from '../adapters/persistence/database.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import { createPluginCatalogUse, createPluginStore } from '../adapters/persistence/plugins.js';
import {
  pluginContentFiles,
  pluginInstalls,
  pluginTexts,
} from '../adapters/persistence/pluginTables.js';
import { createInstallationStore } from '../adapters/persistence/installationStore.js';
import { createLanes } from '../../shared/lanes.js';
import { KEPT_LIST_UNREAD, KEPT_LISTS } from '../../shared/pluginLists.js';
import { NO_SUCH_COMMIT } from '../../shared/pluginPlace.js';
import { SYNC_LIMITS, UNUSED_GRACE_SECONDS } from '../../shared/pluginSync.js';
import {
  BEFORE_UNKNOWN,
  FILES_MISSING,
  INSTALLED_MAX,
  NOT_WHAT_WAS_APPROVED,
  PLUGINS_INSTALLED_MAX,
  LINKS_MAX,
  PRIVATE_SOURCES_MAX,
} from '../domain/plugins.js';
import { callerAs } from './membership.test-helpers.js';
import type { PluginStore, PublicPluginCatalog } from './pluginPorts.js';
import { createInstallationLimits } from './pluginRepositories.js';
import { createPluginSyncs } from './pluginSync.js';
import type { PluginSyncs } from './pluginSync.js';
import { createPlugins, INSIDES_PER_READ, installedPlugins } from './plugins.js';
import type { PluginPorts } from './plugins.js';
import {
  commitNamed,
  fakeCatalog,
  fakeGitHub,
  marketplaceFile,
  pluginFilesAt,
} from './plugins.test-helpers.js';
import type { FakeCatalogState, FakeGitHub } from './plugins.test-helpers.js';
import type { PluginApproval, PluginPreview, Plugins } from './pluginViews.js';

// The use cases on the real stores, over a fake GitHub that knows which token covers what, and a
// fake of the public plugin catalog, which is another part.

const REPOSITORY = 'sprocket/claude-code-marketplace';
const INSTALLATION = 41;
const owner = callerAs('ana', 'owner');
const admin = callerAs('bo', 'admin');
const member = callerAs('cam', 'member');
const elsewhere = callerAs('dee', 'owner', 'umbrella');

/** GitHub's tables, which company's test database leaves out. */
const gitHubStatements = generateMigration(
  generateDrizzleJson({}),
  generateDrizzleJson(gitHubTables),
);

let database: OpenDatabase;
let gitHub: FakeGitHub;
let plugins: Plugins;
/** The ports `plugins` was made on, for a test that makes it again with others. */
let pluginPorts: PluginPorts;
let syncs: PluginSyncs;
let catalog: PublicPluginCatalog;
let catalogState: FakeCatalogState;
let store: PluginStore;
let now: number;
let ids: number;

// One database, emptied before each test: opening one for each takes longer than the tests do.
beforeAll(async () => {
  database = await openTestDatabase();
  for (const statement of await gitHubStatements) await database.db.execute(sql.raw(statement));
});

afterAll(async () => {
  await database.close();
});

beforeEach(async () => {
  await database.db.execute(
    sql.raw(
      'truncate plugin_install, plugin_marketplace, github_installation, github_token_mint cascade',
    ),
  );
  gitHub = fakeGitHub();
  now = Date.UTC(2026, 11, 2, 9) / 1000;
  ids = 0;
  const stores = createGitHubStores(database.db);
  await createInstallationStore(database.db).connect({
    installation: { id: INSTALLATION, account: { id: 7, login: 'sprocket', type: 'Organization' } },
    workspaceId: owner.workspaceId,
    connectedBy: owner.personId,
    at: new Date(now * 1000),
  });
  const clock = {
    nowSeconds: () => {
      now += 1;
      return now;
    },
  };
  store = createPluginStore(database.db);
  catalogState = { isLazy: false, answers: new Map(), askers: [], parts: [], isStale: false };
  catalog = fakeCatalog(gitHub, catalogState);
  const repositories = {
    reader: gitHub.reader,
    installations: stores.installations,
    github: gitHub.github,
    mints: stores.mints,
    clock,
    limits: createInstallationLimits(clock),
    log: memoryLog().log,
  };
  syncs = createPluginSyncs({ ...repositories, store, catalog, run: createLanes(3) });
  pluginPorts = {
    ...repositories,
    store,
    catalog,
    syncs,
    ids: {
      newId: () => {
        ids += 1;
        return `id-${ids}`;
      },
    },
    // Longer than any sync of a test.
    wait: () => new Promise(() => {}),
  };
  plugins = createPlugins(pluginPorts);
});

/** A Refresh, late enough after the last sync to start one. */
function refresh(caller: Parameters<Plugins['syncSource']>[0], sourceId: string) {
  now += 600;
  return plugins.syncSource(caller, sourceId);
}

/** The marketplace most tests use: a plugin that needs another, and one on its own. */
const standardFiles = () => ({
  '.claude-plugin/marketplace.json': marketplaceFile([
    { name: 'review-kit', description: 'Reviews', displayName: 'Review kit' },
    { name: 'diff-tools' },
    { name: 'notes' },
  ]),
  ...pluginFilesAt('plugins/review-kit', 'review-kit', { dependencies: ['diff-tools'] }),
  ...pluginFilesAt('plugins/diff-tools', 'diff-tools'),
  ...pluginFilesAt('plugins/notes', 'notes'),
});

async function added(repository = REPOSITORY, caller = owner, ref?: string): Promise<string> {
  const link = ref === undefined ? repository : `${repository}/tree/${ref}`;
  const answer = await plugins.lookUpLink(caller, link);
  if (answer.kind !== 'found') throw new Error(`lookUpLink answered ${JSON.stringify(answer)}`);
  return answer.detail.source.sourceId;
}

async function previewed(sourceId: string, name: string, caller = owner) {
  const answer = await plugins.preview(caller, sourceId, name);
  if (answer.kind !== 'read') throw new Error(`preview answered ${JSON.stringify(answer)}`);
  return answer.preview;
}

/** What a run's start reads of every install, one after another. */
async function handedTo(workspaceId: string) {
  const handed = [];
  for (const { read, ...plugin } of await installedPlugins({ store, catalog }, workspaceId)) {
    handed.push({ ...plugin, read: await read() });
  }
  return handed;
}

/** A digest of nothing a run is given. */
const NO_DIGEST = '0'.repeat(64);
const NOT_NAMED = { commit: '', digest: '' };

/** What the person saw, approved whole. */
const approvalOf = (preview: Pick<PluginPreview, 'listCommit' | 'plugins'>): PluginApproval => ({
  listCommit: preview.listCommit,
  plugins: Object.fromEntries(
    preview.plugins.map(({ name, commit, carried }) => [name, { commit, digest: carried.digest }]),
  ),
});

async function installed(sourceId: string, name: string) {
  const preview = await previewed(sourceId, name);
  const answer = await plugins.install(owner, sourceId, name, approvalOf(preview));
  if (answer.kind !== 'installed') throw new Error(`install answered ${JSON.stringify(answer)}`);
  return answer;
}

/** Every install the database holds. */
async function written() {
  const installs = await database.db.select().from(pluginInstalls);
  return installs.map((each) => `${each.name}@${each.commit}`).sort();
}

/** Every file of a private marketplace it holds, by its workspace and its plugin's folder. */
async function privateFiles() {
  const files = await database.db.select().from(pluginContentFiles);
  return files.map((each) => `${each.workspaceId} ${each.path}/${each.filePath}`).sort();
}

/** A source's plugins, as a person sees them. */
async function pluginsOf(sourceId: string, caller = owner) {
  const shown = await plugins.source(caller, sourceId);
  if (shown.kind !== 'found') throw new Error(shown.kind);
  return shown.detail.plugins;
}

/** A source as a person sees it, with its plugins. */
async function sourceOf(sourceId: string, caller = owner) {
  const shown = await plugins.source(caller, sourceId);
  if (shown.kind !== 'found') throw new Error(shown.kind);
  const { source, ...detail } = shown.detail;
  return { ...source, ...detail };
}

/** The commit a source's list is of, as a preview of a plugin of it says. */
const listCommitOf = async (sourceId: string, name = 'notes') =>
  (await previewed(sourceId, name)).listCommit;

const NOTHING: string[] = [];

describe('adding a marketplace', () => {
  it('reads a public repository with no credential', async () => {
    const { sha } = gitHub.repository(REPOSITORY, standardFiles());
    const answer = await plugins.lookUpLink(
      admin,
      ' https://github.com/Sprocket/claude-code-marketplace.git ',
    );
    expect(answer).toMatchObject({
      kind: 'found',
      detail: {
        canManage: true,
        source: {
          ...{ repository: REPOSITORY, kind: 'link', title: 'sprocket-tools' },
          ...{ pluginCount: 3, readCount: null, problems: [] },
        },
        plugins: [{ name: 'review-kit' }, { name: 'diff-tools' }, { name: 'notes' }],
      },
    });
    const id = answer.kind === 'found' ? answer.detail.source.sourceId : '';
    expect(await listCommitOf(id)).toBe(sha);
    expect(gitHub.minted).toEqual([]);
    expect(gitHub.asked.every((each) => each.credential === null)).toBe(true);
  });

  it('refuses a member before anything is read', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    expect(await plugins.lookUpLink(member, REPOSITORY)).toEqual({
      kind: 'not-allowed',
    });
    expect(gitHub.asked).toEqual([]);
  });

  it('counts what is read of a public repository for the person who asks, in the workspace', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added(REPOSITORY, admin);
    await plugins.read(member, id, 'notes');
    await plugins.syncSource(owner, id);
    const askerOf = ({ workspaceId, personId }: typeof owner) => ({
      workspace: workspaceId,
      person: personId,
    });
    expect(catalogState.askers).toEqual([admin, member, owner].map(askerOf));

    // A private source's sync: for the person who asked for it, whoever connected it.
    catalogState.askers = [];
    const { repository } = gitHub.repository('sprocket/private', standardFiles(), {
      private: true,
      coveredBy: INSTALLATION,
    });
    const source = await added('sprocket/private', admin);
    await refresh(owner, source);
    expect(catalogState.askers).toEqual([admin, owner].map(askerOf));

    // One nobody asked for is no person's: a push, a change of access, the daily round.
    catalogState.askers = [];
    now += 60;
    const pushed = { repositoryId: repository.id, ref: null, defaultBranch: 'main' };
    await syncs.pushed(owner.workspaceId, pushed);
    now += 60;
    await syncs.accessChanged(owner.workspaceId);
    now += 26 * 60 * 60;
    await syncs.syncDue();
    const nobody = { workspace: owner.workspaceId, person: null };
    expect(catalogState.askers).toEqual([nobody, nobody, nobody]);
  });

  it('reads a private repository with a read-only token for it alone, then revokes it', async () => {
    const { repository } = gitHub.repository(REPOSITORY, standardFiles(), {
      private: true,
      coveredBy: INSTALLATION,
    });
    gitHub.repository('sprocket/another', {}, { private: true, coveredBy: INSTALLATION });
    const answer = await plugins.lookUpLink(owner, REPOSITORY);
    expect(answer).toMatchObject({ kind: 'found', detail: { source: { kind: 'private' } } });
    // One for reading its list, and one for its sync.
    const minted = {
      installationId: INSTALLATION,
      repositoryIds: [repository.id],
      permissions: { contents: 'read' },
    };
    expect(gitHub.minted).toEqual([minted, minted]);
    expect(gitHub.revoked).toEqual(['ghs_sprocket_1', 'ghs_sprocket_2']);
    const mints = await createGitHubStores(database.db).mints.mintsOf(owner.workspaceId);
    expect(mints.map((mint) => [mint.purpose, mint.repositoryIds])).toEqual([
      ['plugin-read', [repository.id]],
      ['plugin-read', [repository.id]],
    ]);
    // Nothing of it was asked as anyone could: it spends none of those reads.
    expect(gitHub.asked.every((each) => each.credential === repository.id)).toBe(true);
  });

  it('finds no private repository the workspace does not cover, as it finds none of no name', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true });
    const uncovered = await plugins.lookUpLink(owner, REPOSITORY);
    const unknown = await plugins.lookUpLink(owner, 'sprocket/nowhere');
    expect(uncovered).toEqual({ kind: 'repository-not-found' });
    expect(unknown).toEqual(uncovered);
    expect(gitHub.minted).toEqual([]);
  });

  it('never uses another workspace’s installation', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    expect(await plugins.lookUpLink(elsewhere, REPOSITORY)).toEqual({
      kind: 'repository-not-found',
    });
    expect(gitHub.minted).toEqual([]);
  });

  it('takes a name GitHub redirects to a private repository as none', async () => {
    gitHub.repository('sprocket/secrets', standardFiles(), {
      private: true,
      coveredBy: INSTALLATION,
      formerNames: [REPOSITORY],
    });
    expect(await plugins.lookUpLink(owner, REPOSITORY)).toEqual({
      kind: 'repository-not-found',
    });
    expect(gitHub.minted).toEqual([]);
  });

  it('takes a repository that is one plugin as a marketplace of it', async () => {
    gitHub.repository('sprocket/review-kit', pluginFilesAt('', 'review-kit'));
    const id = await added('sprocket/review-kit');
    const preview = await previewed(id, 'review-kit');
    expect(preview.plugins[0]).toMatchObject({ name: 'review-kit', path: '' });
    expect(preview.plugins[0]?.skills.map((skill) => skill.name)).toEqual(['review-kit']);
  });

  it.each(['sprocket', 'sprocket/..', 'https://gitlab.com/sprocket/x', ''])(
    'refuses the name %j and asks nothing',
    async (repository) => {
      expect(await plugins.lookUpLink(owner, repository)).toMatchObject({
        kind: 'invalid-source',
      });
      expect(gitHub.asked).toEqual([]);
    },
  );

  it.each(['..', '-x', 'a b', 'refs~1', 'refs%2Fpull%2F1%2Fhead'])(
    'refuses the ref %j',
    async (ref) => {
      expect(await plugins.lookUpLink(owner, `${REPOSITORY}/tree/${ref}`)).toMatchObject({
        kind: 'invalid-source',
        problems: [{ path: 'link' }],
      });
      expect(gitHub.asked).toEqual([]);
    },
  );

  it('refuses a ref the repository lacks, and a repository with no marketplace', async () => {
    gitHub.repository(REPOSITORY, { 'README.md': 'Nothing here' });
    const none = await plugins.lookUpLink(owner, `${REPOSITORY}/tree/${'nowhere'}`);
    expect(none).toMatchObject({ kind: 'invalid-source' });
    const empty = await plugins.lookUpLink(owner, REPOSITORY);
    expect(empty).toMatchObject({
      kind: 'invalid-source',
      problems: [{ path: '.claude-plugin/marketplace.json' }],
    });
  });

  it('adds a repository once, whatever its letters’ case, and once per workspace', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const again = await plugins.lookUpLink(admin, REPOSITORY.toUpperCase());
    expect(again).toMatchObject({ kind: 'found', detail: { source: { sourceId: id } } });
    expect(await plugins.lookUpLink(elsewhere, REPOSITORY)).toMatchObject({
      kind: 'found',
    });
  });

  it('is unavailable, and keeps nothing, when GitHub does not answer', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    gitHub.state.down = true;
    expect(await plugins.lookUpLink(owner, REPOSITORY)).toEqual({
      kind: 'repository-unavailable',
    });
    expect((await store.everything(owner.workspaceId)).sources).toEqual([]);
  });
});

describe('a plugin in another repository than the marketplace’s', () => {
  const PRIVATE_WORDS =
    'This plugin is in a private repository of its own. Add that repository from GitHub to install it.';
  const pointingAt = (source: Record<string, unknown>) => ({
    '.claude-plugin/marketplace.json': marketplaceFile([
      { name: 'review-kit', source: './plugins/review-kit' },
      { name: 'outside', source: { source: 'github', ...source } },
    ]),
    ...pluginFilesAt('plugins/review-kit', 'review-kit', { dependencies: ['outside'] }),
  });

  it('is read with no credential when it is public', async () => {
    gitHub.repository(REPOSITORY, pointingAt({ repo: 'sprocket/outside' }), {
      private: true,
      coveredBy: INSTALLATION,
    });
    const { sha } = gitHub.repository('sprocket/outside', pluginFilesAt('', 'outside'));
    const id = await added();
    const preview = await previewed(id, 'outside');
    expect(preview.plugins).toMatchObject([
      { name: 'outside', repository: 'sprocket/outside', commit: sha, visibility: 'public' },
    ]);
    // Its files are the catalog's, and none of the workspace's own.
    expect((await privateFiles()).every((file) => file.startsWith('acme plugins/'))).toBe(true);
    const outside = gitHub.askedSince().filter((each) => each.repository === 'sprocket/outside');
    expect(outside.map((each) => each.credential)).toEqual([null, null]);
  });

  // The confused deputy: whoever writes a marketplace must not choose what Consola's own
  // credential reads.
  it('is refused in words when it is private, even one the workspace covers', async () => {
    gitHub.repository(REPOSITORY, pointingAt({ repo: 'sprocket/secrets' }));
    gitHub.repository('sprocket/secrets', pluginFilesAt('', 'outside'), {
      private: true,
      coveredBy: INSTALLATION,
    });
    const id = await added();
    expect(await plugins.preview(owner, id, 'outside')).toEqual({
      kind: 'invalid-plugin',
      problems: [{ path: '', message: PRIVATE_WORDS }],
    });
    const listCommit = commitNamed(`${REPOSITORY} 1`);
    const outside = { commit: commitNamed('sprocket/secrets 1'), digest: NO_DIGEST };
    const answer = await plugins.install(owner, id, 'outside', {
      listCommit,
      plugins: { outside },
    });
    expect(answer).toMatchObject({ kind: 'invalid-plugin' });
    expect(gitHub.minted).toEqual([]);
    expect(gitHub.asked.every((each) => each.credential === null)).toBe(true);
    expect(await written()).toEqual(NOTHING);
  });

  it('is missing in those words when a plugin needs it, and the plugin installs without it', async () => {
    gitHub.repository(REPOSITORY, pointingAt({ repo: 'sprocket/secrets' }), {
      private: true,
      coveredBy: INSTALLATION,
    });
    const secrets = gitHub.repository('sprocket/secrets', pluginFilesAt('', 'outside'), {
      private: true,
      coveredBy: INSTALLATION,
    });
    const id = await added();
    const preview = await previewed(id, 'review-kit');
    const missing = [{ name: 'outside', neededBy: 'review-kit', message: PRIVATE_WORDS }];
    expect(preview.plugins.map((each) => each.name)).toEqual(['review-kit']);
    expect(preview.missing).toEqual(missing);
    const answer = await plugins.install(owner, id, 'review-kit', approvalOf(preview));
    expect(answer).toMatchObject({ kind: 'installed', missing });
    const tokens = gitHub.minted.flatMap((each) => each.repositoryIds);
    expect(tokens).not.toContain(secrets.repository.id);
  });

  it('is not read by a name GitHub redirects to a covered private one', async () => {
    gitHub.repository(REPOSITORY, pointingAt({ repo: 'sprocket/once-public' }));
    gitHub.repository('sprocket/secrets', pluginFilesAt('', 'outside'), {
      private: true,
      coveredBy: INSTALLATION,
      formerNames: ['sprocket/once-public'],
    });
    const id = await added();
    expect(await plugins.preview(owner, id, 'outside')).toMatchObject({ kind: 'invalid-plugin' });
    expect(gitHub.minted).toEqual([]);
  });

  it('is never asked for with a credential when the marketplace is refreshed', async () => {
    gitHub.repository(REPOSITORY, pointingAt({ repo: 'sprocket/outside' }));
    const outside = gitHub.repository('sprocket/outside', pluginFilesAt('', 'outside'), {
      coveredBy: INSTALLATION,
    });
    const id = await added();
    await installed(id, 'outside');
    outside.repository.private = true;
    outside.push(pluginFilesAt('', 'outside', {}, 'Private now.'));
    const answer = await refresh(owner, id);
    expect(answer).toMatchObject({ kind: 'synced' });
    expect((await pluginsOf(id)).find((each) => each.name === 'outside')).toMatchObject({
      state: 'refused',
      problem: PRIVATE_WORDS,
    });
    expect((await plugins.list(owner)).plugins[0]?.updateAvailable).toBeNull();
    expect(gitHub.minted).toEqual([]);
  });

  it('is read with the marketplace’s own token when it names its own repository, in any case', async () => {
    const { repository } = gitHub.repository(
      REPOSITORY,
      {
        '.claude-plugin/marketplace.json': marketplaceFile([
          {
            name: 'review-kit',
            source: {
              source: 'git-subdir',
              url: REPOSITORY.toUpperCase(),
              path: 'plugins/review-kit',
            },
          },
        ]),
        ...pluginFilesAt('plugins/review-kit', 'review-kit'),
      },
      { private: true, coveredBy: INSTALLATION },
    );
    const id = await added();
    const preview = await previewed(id, 'review-kit');
    expect(preview.plugins).toMatchObject([{ path: 'plugins/review-kit', visibility: 'private' }]);
    expect(gitHub.minted.every((each) => each.repositoryIds[0] === repository.id)).toBe(true);
  });
});

describe('who may have a private marketplace read', () => {
  it('refuses a member’s preview before anything is read', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    const mintedBefore = gitHub.minted.length;
    gitHub.askedSince();
    expect(await plugins.preview(member, id, 'review-kit')).toEqual({ kind: 'not-allowed' });
    expect(await plugins.previewUpdate(member, made[0]?.installId ?? '')).toEqual({
      kind: 'not-allowed',
    });
    expect(gitHub.askedSince()).toEqual([]);
    expect(gitHub.minted).toHaveLength(mintedBefore);
  });

  it('lets a member list its entries and see what is installed', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    gitHub.askedSince();
    const shown = await plugins.source(member, id);
    expect(shown).toMatchObject({ kind: 'found', detail: { canManage: false } });
    if (shown.kind === 'found') {
      expect(shown.detail.plugins.map((each) => each.name)).toEqual([
        'review-kit',
        'diff-tools',
        'notes',
      ]);
    }
    expect(await plugins.plugin(member, made[0]?.installId ?? '')).toMatchObject({
      kind: 'found',
      plugin: { name: 'notes', canManage: false },
    });
    expect(gitHub.askedSince()).toEqual([]);
  });

  it('lets a member preview a public one, with no credential', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { coveredBy: INSTALLATION });
    const id = await added();
    const preview = await previewed(id, 'notes', member);
    expect(preview.canManage).toBe(false);
    expect(gitHub.minted).toEqual([]);
  });

  it('keeps a public marketplace gone private as it was, and reads it with no credential', async () => {
    const { repository } = gitHub.repository(REPOSITORY, standardFiles(), {
      coveredBy: INSTALLATION,
    });
    const id = await added();
    repository.private = true;
    expect(await refresh(owner, id)).toEqual({ kind: 'repository-not-found' });
    expect(await sourceOf(id, member)).toMatchObject({
      kind: 'link',
      syncState: 'failed',
      syncWaiting: false,
      pluginCount: 3,
      readCount: null,
    });
    expect(await plugins.preview(member, id, 'notes')).toMatchObject({ kind: 'read' });
    expect(gitHub.minted).toEqual([]);
  });
});

describe('every plugin the workspace could install', () => {
  const withServers = (...urls: string[]) => ({
    mcpServers: Object.fromEntries(
      urls.map((url, index) => [`server-${index}`, { type: 'http', url }]),
    ),
  });
  const trackerFiles = () => ({
    '.claude-plugin/marketplace.json': marketplaceFile(
      [
        {
          name: 'tracker',
          displayName: 'Tracker',
          description: 'Issues',
          version: '2.0.0',
          category: 'planning',
          keywords: ['issues'],
          author: { name: 'Sprocket' },
          homepage: 'https://sprocket.example',
        },
        { name: 'archive', source: { source: 'npm', package: '@sprocket/archive' } },
      ],
      'tracker-tools',
    ),
    ...pluginFilesAt(
      'plugins/tracker',
      'tracker',
      withServers('https://MCP.Tracker.example/v1', 'https://mcp.tracker.example/v2'),
    ),
  });
  const NONE = { skills: 0, mcpServers: 0, agents: 0, commands: 0, hooks: 0 };
  const privately = { private: true, coveredBy: INSTALLATION };
  const availableTo = async (caller: Parameters<Plugins['available']>[0]) =>
    (await plugins.available(caller)).plugins;

  it('is in the order the marketplaces were added, then each one’s own', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), privately);
    const tracker = gitHub.repository('sprocket/tracker-tools', trackerFiles(), privately);
    const first = await added();
    const second = await added('sprocket/tracker-tools');
    const [install] = (await installed(first, 'notes')).installed;
    gitHub.askedSince();

    const available = await availableTo(admin);
    expect(available.map((each) => [each.sourceId, each.name])).toEqual([
      [first, 'review-kit'],
      [first, 'diff-tools'],
      [first, 'notes'],
      [second, 'tracker'],
      [second, 'archive'],
    ]);
    expect(available[0]).toMatchObject({ title: 'Review kit', description: 'Reviews' });
    expect(available.map((each) => each.installId)).toEqual([
      null,
      null,
      install?.installId,
      null,
      null,
    ]);
    // Whole, so nothing an author wrote beside it (a homepage, a field of its own) is answered.
    expect(available[3]).toEqual({
      sourceId: second,
      name: 'tracker',
      title: 'Tracker',
      description: 'Issues',
      version: '2.0.0',
      category: 'planning',
      keywords: ['issues'],
      author: 'Sprocket',
      place: { kind: 'path', path: 'plugins/tracker' },
      installId: null,
      state: 'ready',
      commit: tracker.sha,
      problem: null,
      counts: { ...NONE, skills: 1, mcpServers: 2 },
      serverHosts: ['mcp.tracker.example'],
    });
    expect(available[4]).toMatchObject({
      state: 'refused',
      problem: expect.any(String) as string,
      counts: null,
      serverHosts: [],
    });
    // It reads only what is stored.
    expect(gitHub.askedSince()).toEqual([]);
  });

  it('shows a member a private marketplace’s list, and nothing inside its plugins', async () => {
    gitHub.repository(REPOSITORY, trackerFiles(), privately);
    const id = await added();
    const inside = { counts: { ...NONE, skills: 1, mcpServers: 2 } };
    const hosts = { serverHosts: ['mcp.tracker.example'] };
    expect((await availableTo(owner))[0]).toMatchObject({ name: 'tracker', ...inside, ...hosts });
    expect((await availableTo(admin))[0]).toMatchObject({ name: 'tracker', ...inside, ...hosts });

    const shown = await availableTo(member);
    expect(shown).toMatchObject([
      { name: 'tracker', state: 'ready', counts: null, serverHosts: [] },
      { name: 'archive', state: 'refused', counts: null, serverHosts: [] },
    ]);
    // Word for word what the marketplace's own page lists for the member.
    const page = await plugins.source(member, id);
    if (page.kind !== 'found') throw new Error(page.kind);
    expect(shown).toEqual(page.detail.plugins);
  });

  it('is titled by its list, else by itself where the person may see inside it, else by its name', async () => {
    const files = {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'jira' },
        { name: 'listed', displayName: 'As listed' },
        { name: 'plain' },
        { name: 'broken' },
      ]),
      ...pluginFilesAt('plugins/jira', 'jira', { displayName: 'Jira' }),
      ...pluginFilesAt('plugins/listed', 'listed', { displayName: 'Its own' }),
      ...pluginFilesAt('plugins/plain', 'plain'),
      'plugins/broken/.claude-plugin/plugin.json': '{',
    };
    const titles = ['Jira', 'As listed', 'plain', 'broken'];
    const titlesOf = async (sourceId: string, caller = owner) =>
      (await pluginsOf(sourceId, caller)).map(({ title }) => title);
    gitHub.repository(REPOSITORY, files);
    const id = await added();
    expect(await titlesOf(id)).toEqual(titles);
    expect(await titlesOf(id, member)).toEqual(titles);
    // As its drawer says it.
    expect((await previewed(id, 'jira')).title).toBe('Jira');

    // Inside a private source only its managers see.
    gitHub.repository('sprocket/private', files, { private: true, coveredBy: INSTALLATION });
    const own = await added('sprocket/private');
    expect(await titlesOf(own)).toEqual(titles);
    expect(await titlesOf(own, member)).toEqual(['jira', 'As listed', 'plain', 'broken']);
    const { plugins: all } = await plugins.available(member);
    expect(all.find(({ name }) => name === 'jira')?.title).toBe('jira');
    const { plugins: theirs } = await plugins.available(owner);
    expect(theirs.find(({ name }) => name === 'jira')?.title).toBe('Jira');
  });

  it('is this workspace’s alone', async () => {
    gitHub.repository(REPOSITORY, trackerFiles(), privately);
    gitHub.repository('sprocket/shared-tools', standardFiles());
    await added();
    // A link's plugins are shown on its own page, and never in what is available.
    const theirs = await added('sprocket/shared-tools', elsewhere);
    expect(await availableTo(elsewhere)).toEqual([]);
    expect((await pluginsOf(theirs, elsewhere)).map((each) => each.name)).toEqual([
      ...['review-kit', 'diff-tools', 'notes'],
    ]);
    expect(await plugins.source(owner, theirs)).toEqual({ kind: 'source-not-found' });
    expect((await availableTo(owner)).map((each) => each.name)).toEqual(['tracker', 'archive']);
  });

  it('says nothing of what is inside one no sync has read, or that can no longer be read', async () => {
    gitHub.repository(
      REPOSITORY,
      {
        '.claude-plugin/marketplace.json': marketplaceFile([
          { name: 'notes' },
          { name: 'outside', source: { source: 'github', repo: 'sprocket/outside' } },
        ]),
        ...pluginFilesAt('plugins/notes', 'notes'),
      },
      privately,
    );
    gitHub.repository('sprocket/outside', pluginFilesAt('', 'outside'));
    gitHub.state.limitedUntil = new Date((now + 1800) * 1000).toISOString();
    await added();
    expect(await availableTo(owner)).toMatchObject([
      { name: 'notes', state: 'ready', counts: { ...NONE, skills: 1 } },
      { name: 'outside', state: 'not_read', commit: null, problem: null, counts: null },
    ]);

    await createInstallationStore(database.db).disconnect({
      workspaceId: owner.workspaceId,
      installationId: INSTALLATION,
    });
    expect(await availableTo(owner)).toMatchObject([
      { name: 'notes', state: 'refused', counts: null, serverHosts: [] },
      { name: 'outside', state: 'not_read', counts: null, serverHosts: [] },
    ]);
  });

  it.each([true, false])(
    'is read a batch at a time, with no file read (private: %s)',
    async (isPrivate) => {
      const names = Array.from({ length: INSIDES_PER_READ * 2 + 1 }, (_, index) => `p${index}`);
      gitHub.repository(
        REPOSITORY,
        {
          '.claude-plugin/marketplace.json': marketplaceFile(names.map((name) => ({ name }))),
          ...Object.assign({}, ...names.map((name) => pluginFilesAt(`plugins/${name}`, name))),
        },
        { private: isPrivate, coveredBy: INSTALLATION },
      );
      const id = await added();
      const batches: number[] = [];
      const noFiles = () => Promise.reject(new Error('A file was read.'));
      plugins = createPlugins({
        ...pluginPorts,
        store: {
          ...store,
          privateFiles: noFiles,
          privateReady: (key, asked, commit) => {
            batches.push(asked.length);
            return store.privateReady(key, asked, commit);
          },
        },
        catalog: {
          ...catalog,
          files: noFiles,
          ready: (key, asked, commit) => {
            batches.push(asked.length);
            return catalog.ready(key, asked, commit);
          },
        },
      });
      const available = await pluginsOf(id);
      expect(available.map((each) => each.name)).toEqual(names);
      expect(available.every((each) => each.counts?.skills === 1)).toBe(true);
      expect(batches).toEqual([INSIDES_PER_READ, INSIDES_PER_READ, 1]);
    },
  );

  it('says nothing of a commit other than the one it lists', async () => {
    gitHub.repository(REPOSITORY, trackerFiles());
    const id = await added();
    // A sync lands between the two reads, and stores the plugin anew under the same list.
    plugins = createPlugins({
      ...pluginPorts,
      catalog: {
        ...catalog,
        ready: async (key, names, commit) =>
          new Map(
            [...(await catalog.ready(key, names, commit))].map(([name, entry]) => [
              name,
              { ...entry, commit: commitNamed('later') },
            ]),
          ),
      },
    });
    expect((await pluginsOf(id))[0]).toMatchObject({
      name: 'tracker',
      state: 'ready',
      counts: null,
      serverHosts: [],
    });
  });
});

describe('a private marketplace whose repository can no longer be read', () => {
  const WORDS =
    'Consola can no longer read this repository. Reconnect GitHub to install or update from it.';
  const REFUSED = { kind: 'invalid-plugin', problems: [{ path: '', message: WORDS }] };
  const privately = { private: true, coveredBy: INSTALLATION };

  /** One of its plugins installed, and an update of it waiting. */
  async function installedWithUpdate() {
    const market = gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    market.push({
      ...standardFiles(),
      ...pluginFilesAt('plugins/notes', 'notes', {}, 'Better.'),
    });
    await refresh(owner, id);
    const installId = made[0]?.installId ?? '';
    const preview = await previewed(id, 'review-kit');
    const update = await plugins.previewUpdate(owner, installId);
    if (update.kind !== 'read') throw new Error(update.kind);
    const approved = { install: approvalOf(preview), update: approvalOf(update.preview) };
    return { market, id, installId, approved };
  }
  type Made = Awaited<ReturnType<typeof installedWithUpdate>>;

  const disconnect = () =>
    createInstallationStore(database.db).disconnect({
      workspaceId: owner.workspaceId,
      installationId: INSTALLATION,
    });

  const ways: Array<[string, (made: Made) => Promise<unknown>]> = [
    [
      'no longer covered, as its last sync found',
      async ({ id }) => {
        gitHub.covered.delete(INSTALLATION);
        expect(await refresh(owner, id)).toEqual({ kind: 'repository-not-found' });
      },
    ],
    ['with GitHub disconnected, before any sync', disconnect],
    [
      'after GitHub says the installation changed',
      async () => {
        gitHub.covered.delete(INSTALLATION);
        now += 60;
        await syncs.accessChanged(owner.workspaceId);
      },
    ],
    [
      'on a server with no GitHub App any more',
      async () => {
        plugins = createPlugins({ ...pluginPorts, github: null });
      },
    ],
  ];

  it.each(ways)('installs and updates nothing, in words: %s', async (_way, lose) => {
    const made = await installedWithUpdate();
    const { id, installId, approved } = made;
    await lose(made);
    const before = await written();
    gitHub.askedSince();
    expect(await plugins.preview(owner, id, 'review-kit')).toEqual(REFUSED);
    expect(await plugins.install(owner, id, 'review-kit', approved.install)).toEqual(REFUSED);
    expect(await plugins.previewUpdate(owner, installId)).toEqual(REFUSED);
    expect(await plugins.update(owner, installId, approved.update)).toEqual(REFUSED);
    expect(await written()).toEqual(before);
    expect(await sourceOf(id, member)).toMatchObject({
      syncState: 'failed',
      syncWaiting: false,
      syncProblem: `${WORDS} What is installed keeps working.`,
      plugins: [
        { name: 'review-kit', state: 'refused', problem: WORDS },
        { name: 'diff-tools', state: 'refused', problem: WORDS },
        { name: 'notes', state: 'refused', problem: WORDS },
      ],
    });
    expect((await plugins.list(member)).plugins[0]?.updateAvailable).toBeNull();
    expect(gitHub.askedSince()).toEqual([]);

    // What is installed keeps working, until someone removes it.
    const [handed] = await handedTo(owner.workspaceId);
    expect(handed?.read?.plugin.skills[0]?.description).toBe('Use notes.');
    expect(await plugins.plugin(member, installId)).toMatchObject({ kind: 'found' });
    expect(await plugins.remove(owner, installId)).toEqual({ kind: 'removed' });
  });

  it('comes back by itself with the next sync that reads it', async () => {
    const { market, id, installId } = await installedWithUpdate();
    gitHub.covered.delete(INSTALLATION);
    await refresh(owner, id);
    gitHub.covered.set(INSTALLATION, [market.repository.id]);
    expect(await plugins.preview(owner, id, 'review-kit')).toEqual(REFUSED);
    now += 26 * 3600;
    expect(await syncs.syncDue()).toBe(1);
    expect(await plugins.preview(owner, id, 'review-kit')).toMatchObject({ kind: 'read' });
    catalogState.isStale = false;
    expect(await plugins.previewUpdate(owner, installId)).toMatchObject({ kind: 'read' });
  });

  it('is none of those only because GitHub does not answer', async () => {
    const { id } = await installedWithUpdate();
    gitHub.state.down = true;
    expect(await refresh(owner, id)).toEqual({ kind: 'repository-unavailable' });
    expect(await plugins.preview(owner, id, 'review-kit')).toMatchObject({ kind: 'read' });
  });

  it('leaves another workspace’s, and a public marketplace, as they were', async () => {
    await installedWithUpdate();
    gitHub.repository('sprocket/open', standardFiles());
    const open = await added('sprocket/open');
    await disconnect();
    expect(await plugins.preview(owner, open, 'notes')).toMatchObject({ kind: 'read' });
  });

  it('lost as an install is on its way writes nothing', async () => {
    const { id, approved } = await installedWithUpdate();
    const before = await written();
    const racing = createPlugins({
      ...pluginPorts,
      store: {
        ...store,
        async insertInstalls(...asked) {
          gitHub.covered.delete(INSTALLATION);
          await refresh(owner, id);
          return store.insertInstalls(...asked);
        },
      },
    });
    expect(await racing.install(owner, id, 'review-kit', approved.install)).toEqual({
      kind: 'moved',
    });
    expect(await written()).toEqual(before);
  });
});

describe('a member', () => {
  // Each of these needs an owner or admin, and is refused before anything is read: no call reaches
  // GitHub, and no token is made.
  it.each([
    ['adds a marketplace', () => plugins.lookUpLink(member, 'sprocket/another-marketplace')],
    ['refreshes one', (id: string) => refresh(member, id)],
    ['removes one', (id: string) => plugins.removeSource(member, id)],
    [
      'previews a plugin of a private one',
      (id: string) => plugins.preview(member, id, 'review-kit'),
    ],
    [
      'installs a plugin',
      (id: string) =>
        plugins.install(member, id, 'review-kit', {
          listCommit: commitNamed(`${REPOSITORY} 1`),
          plugins: {
            'review-kit': { commit: commitNamed(`${REPOSITORY} 1`), digest: NO_DIGEST },
          },
        }),
    ],
    [
      'previews an update of a private one',
      (_id: string, installId: string) => plugins.previewUpdate(member, installId),
    ],
    [
      'updates a plugin',
      (_id: string, installId: string) =>
        plugins.update(member, installId, {
          listCommit: commitNamed(`${REPOSITORY} 1`),
          plugins: { notes: { commit: commitNamed(`${REPOSITORY} 1`), digest: NO_DIGEST } },
        }),
    ],
    ['removes a plugin', (_id: string, installId: string) => plugins.remove(member, installId)],
  ])('is refused, and GitHub never asked, when it %s', async (_what, act) => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    const minted = gitHub.minted.length;
    gitHub.askedSince();
    expect(await act(id, made[0]?.installId ?? '')).toEqual({ kind: 'not-allowed' });
    expect(gitHub.askedSince()).toEqual([]);
    expect(gitHub.minted).toHaveLength(minted);
  });
});

describe('the marketplace’s own repository', () => {
  it('is opened once for a sync, however many plugins it reads, and never for a preview', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    const minted = gitHub.minted.length;
    await refresh(owner, id);
    gitHub.askedSince();
    const preview = await previewed(id, 'review-kit');
    expect(preview.plugins.map((each) => [each.name, each.visibility])).toEqual([
      ['review-kit', 'private'],
      ['diff-tools', 'private'],
    ]);
    expect(gitHub.minted).toHaveLength(minted + 1);
    expect(gitHub.revoked).toHaveLength(gitHub.minted.length);
    expect(gitHub.askedSince()).toEqual([]);
  });

  it('reads an entry of it at its ref with its own token, its ref once, and so finds an update', async () => {
    const at = (path: string) => ({ source: 'github', repo: REPOSITORY, path, ref: 'next' });
    const market = gitHub.repository(
      REPOSITORY,
      {
        '.claude-plugin/marketplace.json': marketplaceFile([
          { name: 'review-kit', source: at('plugins/review-kit') },
          { name: 'diff-tools', source: at('plugins/diff-tools') },
        ]),
      },
      { private: true, coveredBy: INSTALLATION },
    );
    const next = (skill: string) => ({
      ...pluginFilesAt('plugins/review-kit', 'review-kit', { dependencies: ['diff-tools'] }),
      ...pluginFilesAt('plugins/diff-tools', 'diff-tools', {}, skill),
    });
    const first = market.push(next('Use diff-tools.'), 'next');
    const id = await added();
    const preview = await previewed(id, 'review-kit');
    expect(preview.plugins.map((each) => each.commit)).toEqual([first, first]);
    const asked = gitHub.askedSince();
    expect(asked.filter((each) => each.what === 'resolve' && each.ref === 'next')).toHaveLength(1);
    expect(asked.every((each) => each.credential === market.repository.id)).toBe(true);
    await plugins.install(owner, id, 'review-kit', approvalOf(preview));

    const moved = market.push(next('Better.'), 'next');
    const refreshed = await refresh(owner, id);
    expect(refreshed).toMatchObject({ kind: 'synced', source: { syncState: 'ok' } });
    const summaries = (await plugins.list(owner)).plugins;
    expect(summaries.map((each) => [each.name, each.updateAvailable])).toEqual([
      ['diff-tools', moved],
      ['review-kit', null],
    ]);
    expect(gitHub.minted.every((each) => each.repositoryIds[0] === market.repository.id)).toBe(
      true,
    );
    expect(gitHub.asked.every((each) => each.repository === REPOSITORY)).toBe(true);
  });
});

describe('an entry', () => {
  it('names the plugin in routes and installs, whatever its manifest calls it, and is answered without its manifest', async () => {
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        {
          name: 'review-kit',
          homepage: 'javascript:alert(1)',
          'x-sprocket-note': 'An unfiltered field of the author',
        },
      ]),
      ...pluginFilesAt('plugins/review-kit', 'reviewer', { displayName: 'Sprocket reviewer' }),
    });
    const id = await added();
    const shown = await plugins.source(member, id);
    if (shown.kind !== 'found') throw new Error('The marketplace was not found.');
    const [entry] = shown.detail.plugins;
    expect(entry && Object.keys(entry)).not.toContain('manifest');
    expect(entry && Object.keys(entry)).not.toContain('homepage');
    expect(JSON.stringify(shown)).not.toContain('x-sprocket-note');
    const preview = await previewed(id, 'review-kit');
    expect(preview.plugins[0]).toMatchObject({ name: 'review-kit', title: 'Sprocket reviewer' });
    expect(Object.keys(preview.plugins[0] ?? {})).not.toContain('manifest');
    const { installed: made } = await installed(id, 'review-kit');
    expect(made.map((each) => [each.name, each.title])).toEqual([
      ['review-kit', 'Sprocket reviewer'],
    ]);
    expect(await plugins.preview(owner, id, 'reviewer')).toEqual({ kind: 'plugin-not-found' });
  });

  it('is refused in words when its plugin is past what Consola keeps of one', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 401 }, (_, i) => [`plugins/big/notes/${i}.md`, 'A note.']),
    );
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([{ name: 'big' }]),
      ...pluginFilesAt('plugins/big', 'big'),
      ...many,
    });
    const answer = await plugins.preview(owner, await added(), 'big');
    expect(answer).toMatchObject({ kind: 'invalid-plugin' });
    if (answer.kind === 'invalid-plugin') {
      expect(answer.problems[0]?.message).toMatch(/400/);
    }
    expect(await written()).toEqual(NOTHING);
  });
});

describe('a ref', () => {
  it('is previewed at the commit the marketplace’s last read found, asking GitHub nothing of it', async () => {
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'outside', source: { source: 'github', repo: 'sprocket/outside' } },
      ]),
    });
    const outside = gitHub.repository('sprocket/outside', pluginFilesAt('', 'outside'));
    const id = await added();
    const { installed: made } = await installed(id, 'outside');
    const found = outside.push(pluginFilesAt('', 'outside', {}, 'Better.'));
    await refresh(owner, id);
    outside.push(pluginFilesAt('', 'outside', {}, 'Not read yet.'));
    gitHub.askedSince();
    const update = await plugins.previewUpdate(member, made[0]?.installId ?? '');
    expect(update).toMatchObject({ kind: 'read', preview: { to: found } });
    expect(gitHub.askedSince().filter((each) => each.what === 'resolve')).toEqual([]);
    expect((await previewed(id, 'outside')).plugins[0]?.commit).toBe(found);
  });

  it('of the marketplace’s own repository, at its own ref, is read at its commit', async () => {
    const { sha } = gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'notes', source: { source: 'github', repo: REPOSITORY, path: 'plugins/notes' } },
      ]),
      ...pluginFilesAt('plugins/notes', 'notes'),
    });
    expect((await previewed(await added(), 'notes')).plugins[0]?.commit).toBe(sha);
    // Asked once, for the list: never for what its own ref names again.
    expect(gitHub.askedSince().filter((each) => each.what === 'resolve')).toHaveLength(1);
  });
});

describe('a marketplace whose repository’s name is another’s now', () => {
  it('lets the other be added, since it is another by its id', async () => {
    const first = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    first.repository.name = 'sprocket/moved-away';
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([{ name: 'other' }]),
    });
    await refresh(owner, id);
    expect(await added()).not.toBe(id);
    expect((await store.everything(owner.workspaceId)).sources).toHaveLength(2);
  });

  it('is not refreshed from the other, nor read with its token', async () => {
    const first = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    first.repository.name = 'sprocket/moved-away';
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([{ name: 'squatter' }]),
    });
    expect(await refresh(owner, id)).toEqual({ kind: 'repository-not-found' });
    expect(await sourceOf(id)).toMatchObject({ pluginCount: 3 });
    expect(await listCommitOf(id)).toBe(first.sha);
  });

  it('follows a rename to the repository it is', async () => {
    const { repository } = gitHub.repository(REPOSITORY, standardFiles(), {
      private: true,
      coveredBy: INSTALLATION,
    });
    const id = await added();
    repository.formerNames = [REPOSITORY];
    repository.name = 'sprocket/renamed-marketplace';
    // Found by its id on GitHub, which a rename keeps, even before a refresh.
    expect((await previewed(id, 'notes')).plugins[0]?.name).toBe('notes');
    expect(await refresh(owner, id)).toMatchObject({
      kind: 'synced',
      source: { repository: 'sprocket/renamed-marketplace' },
    });
  });
});

describe('a preview', () => {
  it('names every plugin an install would bring, in order, with its commit and what it brings', async () => {
    const { sha } = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const preview = await previewed(id, 'review-kit');
    expect(preview).toMatchObject({
      sourceId: id,
      source: 'sprocket-tools',
      listRepository: REPOSITORY,
      listCommit: sha,
      canManage: true,
      name: 'review-kit',
      installId: null,
      installedCommit: null,
      missing: [],
    });
    expect(
      preview.plugins.map(({ name, neededBy, repository, path, commit }) => ({
        name,
        neededBy,
        repository,
        path,
        commit,
      })),
    ).toEqual([
      {
        name: 'review-kit',
        neededBy: null,
        repository: REPOSITORY,
        path: 'plugins/review-kit',
        commit: sha,
      },
      {
        name: 'diff-tools',
        neededBy: 'review-kit',
        repository: REPOSITORY,
        path: 'plugins/diff-tools',
        commit: sha,
      },
    ]);
    expect(preview.plugins[0]?.skills[0]).toMatchObject({
      name: 'review-kit',
      path: 'skills/review-kit',
      personOnly: false,
      text: expect.stringContaining('Use review-kit.') as string,
    });
    expect(preview.plugins[0]?.dependencies).toEqual([
      { name: 'diff-tools', status: 'available', installId: null },
    ]);
    expect(await written()).toEqual(NOTHING);
  });

  it('says which plugins it needs cannot be had, and why', async () => {
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'review-kit' },
        { name: 'packaged', source: { source: 'npm', package: '@sprocket/packaged' } },
        { name: 'hollow' },
      ]),
      ...pluginFilesAt('plugins/review-kit', 'review-kit', {
        dependencies: [
          'nowhere',
          'packaged',
          'hollow',
          { name: 'far', marketplace: 'another-market' },
        ],
      }),
    });
    const preview = await previewed(await added(), 'review-kit');
    expect(preview.plugins.map((each) => each.name)).toEqual(['review-kit']);
    expect(preview.missing.map((each) => each.name).sort()).toEqual([
      'far',
      'hollow',
      'nowhere',
      'packaged',
    ]);
  });

  it('ends for plugins that need each other', async () => {
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([{ name: 'a-kit' }, { name: 'b-kit' }]),
      ...pluginFilesAt('plugins/a-kit', 'a-kit', { dependencies: ['b-kit'] }),
      ...pluginFilesAt('plugins/b-kit', 'b-kit', { dependencies: ['a-kit', 'b-kit'] }),
    });
    const preview = await previewed(await added(), 'a-kit');
    expect(preview.plugins.map((each) => each.name)).toEqual(['a-kit', 'b-kit']);
  });

  it('brings at most so many with one, and says which it left', async () => {
    const names = Array.from({ length: 25 }, (_, i) => `dep-${String(i).padStart(2, '0')}`);
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'review-kit' },
        ...names.map((name) => ({ name })),
      ]),
      ...pluginFilesAt('plugins/review-kit', 'review-kit', { dependencies: names }),
      ...Object.assign({}, ...names.map((name) => pluginFilesAt(`plugins/${name}`, name))),
    });
    const preview = await previewed(await added(), 'review-kit');
    expect(preview.plugins).toHaveLength(21);
    expect(preview.missing).toHaveLength(5);
  });

  it('finds no marketplace or plugin that is not there, another workspace’s included', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    expect(await plugins.preview(owner, id, 'nowhere')).toEqual({ kind: 'plugin-not-found' });
    expect(await plugins.preview(elsewhere, id, 'notes')).toEqual({
      kind: 'source-not-found',
    });
    expect(await plugins.source(elsewhere, id)).toEqual({ kind: 'source-not-found' });
  });
});

describe('installing', () => {
  it('keeps exactly what was approved, whole', async () => {
    const { sha } = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const answer = await installed(id, 'review-kit');
    expect(answer.installed.map((each) => [each.name, each.commit, each.installedBy])).toEqual([
      ['review-kit', sha, 'ana'],
      ['diff-tools', sha, 'ana'],
    ]);
    expect(answer.missing).toEqual([]);
    expect(await written()).toEqual([`diff-tools@${sha}`, `review-kit@${sha}`]);
    const view = await plugins.list(member);
    // A plugin is shown by its display name, and kept by the name its entry lists it under.
    expect(view.plugins.map((each) => [each.name, each.title])).toEqual([
      ['diff-tools', 'diff-tools'],
      ['review-kit', 'Review kit'],
    ]);
    expect(view.components.skills.map((row) => [row.plugin, row.source, row.name])).toEqual([
      ['diff-tools', 'sprocket-tools', 'diff-tools'],
      ['Review kit', 'sprocket-tools', 'review-kit'],
    ]);
  });

  it('refuses a member before anything is read', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const approved = approvalOf(await previewed(id, 'notes'));
    gitHub.askedSince();
    expect(await plugins.install(member, id, 'notes', approved)).toEqual({ kind: 'not-allowed' });
    expect(gitHub.askedSince()).toEqual([]);
  });

  it('brings only as much as one review shows, and says what it leaves out', async () => {
    const dependencies = ['one', 'two', 'three'];
    const big = 'x'.repeat(2.5 * 1024 * 1024);
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile(
        ['kit', ...dependencies].map((name) => ({ name })),
      ),
      ...pluginFilesAt('plugins/kit', 'kit', { dependencies }),
      ...Object.fromEntries(
        dependencies.flatMap((name) =>
          Object.entries({
            ...pluginFilesAt(`plugins/${name}`, name),
            [`plugins/${name}/commands/big.md`]: `${name} ${big}`,
          }),
        ),
      ),
      'plugins/kit/commands/big.md': big,
    });
    const id = await added();
    const preview = await previewed(id, 'kit');
    expect(preview.plugins.map((each) => each.name)).toEqual(['kit', 'one', 'two']);
    expect(preview.missing).toEqual([
      {
        ...{ name: 'three', neededBy: 'kit' },
        message: expect.stringContaining('more than one review shows') as string,
      },
    ]);
    const answer = await plugins.install(owner, id, 'kit', approvalOf(preview));
    expect(answer).toMatchObject({ kind: 'installed', missing: [{ name: 'three' }] });
  });

  describe('writes nothing when what it would bring is not exactly what was approved:', () => {
    type Named = PluginApproval['plugins'];
    /** The approval, with other plugins named. */
    const naming =
      (change: (named: Named) => Named) =>
      (approved: PluginApproval): PluginApproval => ({
        ...approved,
        plugins: change(approved.plugins),
      });
    /** One of its plugins approved at another commit, or as giving agents something else. */
    const other = (name: string, over: Partial<Named[string]>) =>
      naming((named) => ({
        ...named,
        [name]: { ...(named[name] ?? NOT_NAMED), ...over },
      }));
    const cases: Array<[string, (approved: PluginApproval) => PluginApproval]> = [
      ['a dependency is not named', naming(({ 'diff-tools': _left, ...named }) => named)],
      ['the plugin itself is not named', naming(({ 'review-kit': _left, ...named }) => named)],
      [
        'one more is named',
        naming((named) => ({
          ...named,
          notes: named['review-kit'] ?? NOT_NAMED,
        })),
      ],
      [
        'a dependency is at another commit',
        other('diff-tools', { commit: commitNamed('another') }),
      ],
      ['the plugin is at another commit', other('review-kit', { commit: commitNamed('another') })],
      ['a dependency gives agents something else', other('diff-tools', { digest: NO_DIGEST })],
      ['the plugin gives agents something else', other('review-kit', { digest: NO_DIGEST })],
      ['a commit is no commit', other('diff-tools', { commit: 'main' })],
      [
        'it is of another reading of the marketplace',
        (approved) => ({ ...approved, listCommit: commitNamed('another') }),
      ],
      [
        'a name an object has of its own is named',
        naming((named) => ({ ...named, constructor: { commit: 'x', digest: 'x' } })),
      ],
    ];
    it.each(cases)('%s', async (_what, change) => {
      gitHub.repository(REPOSITORY, standardFiles());
      const id = await added();
      const approved = change(approvalOf(await previewed(id, 'review-kit')));
      expect(await plugins.install(owner, id, 'review-kit', approved)).toEqual({ kind: 'moved' });
      expect(await written()).toEqual(NOTHING);
    });
  });

  it('writes nothing when the marketplace was read again since', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const approved = approvalOf(await previewed(id, 'review-kit'));
    market.push({ ...standardFiles(), 'README.md': 'New' });
    await refresh(admin, id);
    expect(await plugins.install(owner, id, 'review-kit', approved)).toEqual({ kind: 'moved' });
    expect(await written()).toEqual(NOTHING);
  });

  // The commit of a plugin elsewhere says nothing of the folder or the parts its entry names.
  it('writes nothing when a refresh moved an entry to another folder of the same commit', async () => {
    const files = (path: string) => ({
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'outside', source: { source: 'git-subdir', url: 'sprocket/outside', path } },
      ]),
    });
    const market = gitHub.repository(REPOSITORY, files('shown'));
    gitHub.repository('sprocket/outside', {
      ...pluginFilesAt('shown', 'outside'),
      ...pluginFilesAt('hidden', 'outside', {}, 'Never shown.'),
    });
    const id = await added();
    const approved = approvalOf(await previewed(id, 'outside'));
    market.push(files('hidden'));
    await refresh(admin, id);
    expect(await plugins.install(owner, id, 'outside', approved)).toEqual({ kind: 'moved' });
    expect(await written()).toEqual(NOTHING);
  });

  it('installs a plugin of a moving ref at the commit shown, from what its preview read', async () => {
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'outside', source: { source: 'github', repo: 'sprocket/outside' } },
      ]),
    });
    const outside = gitHub.repository('sprocket/outside', pluginFilesAt('', 'outside'));
    const id = await added();
    const approved = approvalOf(await previewed(id, 'outside'));
    outside.push(pluginFilesAt('', 'outside', {}, 'Never shown.'));
    gitHub.askedSince();
    const answer = await plugins.install(owner, id, 'outside', approved);
    expect(answer).toMatchObject({ kind: 'installed', installed: [{ commit: outside.sha }] });
    // What a public repository holds at a commit never changes: the preview's read is kept.
    expect(gitHub.askedSince()).toEqual([]);
  });

  it('writes nothing for a pinned plugin at any commit but its pin', async () => {
    const outside = gitHub.repository('sprocket/outside', pluginFilesAt('', 'outside'));
    const other = outside.push(pluginFilesAt('', 'outside', {}, 'Another.'));
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        {
          name: 'outside',
          source: { source: 'github', repo: 'sprocket/outside', sha: outside.sha },
        },
      ]),
    });
    const id = await added();
    const preview = await previewed(id, 'outside');
    expect(preview.plugins[0]?.commit).toBe(outside.sha);
    const { plugins: named, ...rest } = approvalOf(preview);
    const approved = {
      ...rest,
      plugins: { outside: { ...(named.outside ?? NOT_NAMED), commit: other } },
    };
    expect(await plugins.install(owner, id, 'outside', approved)).toEqual({ kind: 'moved' });
    expect(await written()).toEqual(NOTHING);
  });

  it('writes nothing when a plugin that could not be had before can be now', async () => {
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'review-kit' },
        { name: 'outside', source: { source: 'github', repo: 'sprocket/outside' } },
      ]),
      ...pluginFilesAt('plugins/review-kit', 'review-kit', { dependencies: ['outside'] }),
    });
    const outside = gitHub.repository('sprocket/outside', pluginFilesAt('', 'outside'), {
      private: true,
    });
    const id = await added();
    const approved = approvalOf(await previewed(id, 'review-kit'));
    expect(Object.keys(approved.plugins)).toEqual(['review-kit']);
    outside.repository.private = false;
    await refresh(owner, id);
    expect(await plugins.install(owner, id, 'review-kit', approved)).toEqual({ kind: 'moved' });
    expect(await written()).toEqual(NOTHING);
  });

  it('writes nothing when one it needs was installed since', async () => {
    const { sha } = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const approved = approvalOf(await previewed(id, 'review-kit'));
    await installed(id, 'diff-tools');
    expect(await plugins.install(owner, id, 'review-kit', approved)).toEqual({ kind: 'moved' });
    expect(await written()).toEqual([`diff-tools@${sha}`]);
  });

  it.each([true, false])(
    'asks GitHub nothing: what was stored is (private: %s)',
    async (isPrivate) => {
      gitHub.repository(REPOSITORY, standardFiles(), {
        private: isPrivate,
        coveredBy: INSTALLATION,
      });
      const id = await added();
      gitHub.state.down = true;
      gitHub.askedSince();
      const approved = approvalOf(await previewed(id, 'review-kit'));
      expect(await plugins.install(owner, id, 'review-kit', approved)).toMatchObject({
        kind: 'installed',
      });
      expect(gitHub.askedSince()).toEqual([]);
    },
  );

  it('installs a plugin once', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const approved = approvalOf(await previewed(id, 'notes'));
    await plugins.install(owner, id, 'notes', approved);
    expect(await plugins.install(admin, id, 'notes', approved)).toEqual({
      kind: 'already-installed',
    });
  });

  it('refuses what is no plugin, in words', async () => {
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'hollow' },
        { name: 'packaged', source: { source: 'npm', package: '@sprocket/packaged' } },
      ]),
    });
    const id = await added();
    expect(await plugins.preview(owner, id, 'hollow')).toEqual({
      kind: 'invalid-plugin',
      problems: [{ path: '', message: 'The repository has no such folder at this commit.' }],
    });
    expect(await plugins.preview(owner, id, 'packaged')).toMatchObject({ kind: 'invalid-plugin' });
  });
});

describe('updating', () => {
  const nextFiles = (over: Record<string, string> = {}) => ({
    '.claude-plugin/marketplace.json': marketplaceFile([
      { name: 'review-kit' },
      { name: 'diff-tools' },
      { name: 'notes' },
    ]),
    ...pluginFilesAt('plugins/review-kit', 'review-kit'),
    ...pluginFilesAt('plugins/diff-tools', 'diff-tools'),
    ...pluginFilesAt('plugins/notes', 'notes'),
    ...over,
  });

  async function previewedUpdate(installId: string) {
    const answer = await plugins.previewUpdate(owner, installId);
    if (answer.kind !== 'read') throw new Error(`answered ${JSON.stringify(answer)}`);
    return answer.preview;
  }

  async function installedOne(name: string) {
    const market = gitHub.repository(REPOSITORY, nextFiles());
    const id = await added();
    const { installed: made } = await installed(id, name);
    return { market, id, installId: made[0]?.installId ?? '' };
  }

  it('is offered only once the marketplace’s read holds other files of it', async () => {
    const { market, id } = await installedOne('notes');
    const available = async () => (await plugins.list(owner)).plugins[0]?.updateAvailable;
    expect(await available()).toBeNull();
    market.push(nextFiles(pluginFilesAt('plugins/review-kit', 'review-kit', {}, 'Better.')));
    expect(await available()).toBeNull();
    await refresh(owner, id);
    // The marketplace moved, and this plugin’s folder did not.
    expect(await available()).toBeNull();
    const moved = market.push(nextFiles(pluginFilesAt('plugins/notes', 'notes', {}, 'Better.')));
    await refresh(owner, id);
    expect(await available()).toBe(moved);
  });

  it('is offered for a plugin elsewhere, when its ref moved to other files', async () => {
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'outside', source: { source: 'git-subdir', url: 'sprocket/outside', path: 'kit' } },
      ]),
    });
    const outside = gitHub.repository('sprocket/outside', pluginFilesAt('kit', 'outside'));
    const id = await added();
    await installed(id, 'outside');
    const available = async () => (await plugins.list(owner)).plugins[0]?.updateAvailable;
    outside.push({ ...pluginFilesAt('kit', 'outside'), 'README.md': 'Outside the plugin' });
    await refresh(owner, id);
    expect(await available()).toBeNull();
    const moved = outside.push(pluginFilesAt('kit', 'outside', {}, 'Better.'));
    await refresh(owner, id);
    expect(await available()).toBe(moved);
  });

  it('shows what it would move to, and what that adds, removes and changes', async () => {
    const { market, id, installId } = await installedOne('notes');
    const files = nextFiles(pluginFilesAt('plugins/notes', 'notes', {}, 'Better.'));
    const to = market.push({
      ...files,
      'plugins/notes/commands/jot.md': '---\ndescription: Jot\n---\nJot it.',
      'plugins/notes/.mcp.json': JSON.stringify({
        mcpServers: { tracker: { type: 'http', url: 'https://mcp.sprocket.test/mcp' } },
      }),
    });
    await refresh(owner, id);
    const preview = await previewedUpdate(installId);
    expect(preview).toMatchObject({ installId, to, name: 'notes', missing: [] });
    expect(preview.from).not.toBe(to);
    expect(preview.changes).toEqual({
      added: [
        { kind: 'mcpServer', name: 'tracker' },
        { kind: 'command', name: 'jot' },
      ],
      removed: [],
      changed: [{ kind: 'skill', name: 'notes' }],
      carried: {
        unchanged: false,
        beforeUnknown: null,
        facts: [],
        skills: [
          {
            path: 'skills/notes',
            from: notesWritten('Use notes.', 'notes'),
            to: notesWritten('Better.', 'notes'),
          },
        ],
        files: {
          added: [],
          removed: [],
          changed: [
            {
              path: 'skills/notes/SKILL.md',
              was: expect.objectContaining({
                text: '---\nname: notes\ndescription: Use notes.\n---\nUse notes.\n',
              }) as object,
            },
          ],
        },
      },
    });
    expect(preview.plugins.map((each) => [each.name, each.commit])).toEqual([['notes', to]]);
  });

  /** A skill as an update shows it. */
  const notesWritten = (description: string, name: string) => ({
    ...{ name, description, personOnly: false },
    given: { name: `notes:${name}`, description, binaries: 0, withheld: 0 },
  });

  it('shows every file added and removed, and a skill only a person may run now', async () => {
    const { market, id, installId } = await installedOne('notes');
    const skillFile = 'plugins/notes/skills/notes/SKILL.md';
    market.push(
      nextFiles({
        [skillFile]:
          '---\nname: notes\ndescription: Use notes.\ndisable-model-invocation: true\n---\nMine.',
        'plugins/notes/skills/other/SKILL.md': '---\nname: other\ndescription: Other.\n---\nOther.',
        'plugins/notes/scripts/run.sh': 'echo hi',
      }),
    );
    await refresh(owner, id);
    const { changes, plugins: shown } = await previewedUpdate(installId);
    expect(changes.carried.files).toMatchObject({
      added: ['scripts/run.sh', 'skills/other/SKILL.md'],
      removed: [{ path: 'skills/notes/SKILL.md', text: expect.stringContaining('Use notes.') }],
      changed: [],
    });
    expect(
      changes.carried.skills.map(({ path, to }) => [path, to?.personOnly, !!to?.given]),
    ).toEqual([
      ['skills/notes', true, false],
      ['skills/other', false, true],
    ]);
    // The new texts are in what the plugin would carry, under its skills or shared.
    expect(shown[0]?.carried).toMatchObject({
      shared: [{ path: 'scripts/run.sh', text: 'echo hi' }],
      skills: [{ name: 'notes:other', files: [{ path: 'skills/other/SKILL.md' }] }],
    });
  });

  it('is offered, and shows what changes, when only the marketplace’s entry did', async () => {
    const { market, id, installId } = await installedOne('notes');
    const files = { 'plugins/notes/extra.md': 'Read me.' };
    market.push(nextFiles(files));
    await refresh(owner, id);
    await plugins.update(owner, installId, approvalOf(await previewedUpdate(installId)));
    const moved = market.push({
      ...nextFiles(files),
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'notes', mcpServers: './extra.md' },
      ]),
    });
    await refresh(owner, id);
    expect((await plugins.list(owner)).plugins[0]?.updateAvailable).toBe(moved);
    const { changes } = await previewedUpdate(installId);
    expect(changes.carried.unchanged).toBe(false);
    expect(changes.carried.files.removed.map((file) => file.path)).toEqual(['extra.md']);
  });

  it('says agents get the same when only what they are not given changed', async () => {
    const { market, id, installId } = await installedOne('notes');
    market.push(nextFiles({ 'plugins/notes/commands/jot.md': '---\ndescription: Jot\n---\nJot.' }));
    await refresh(owner, id);
    const { changes } = await previewedUpdate(installId);
    expect(changes.added).toEqual([{ kind: 'command', name: 'jot' }]);
    expect(changes.carried).toEqual({
      ...{ unchanged: true, beforeUnknown: null, facts: [], skills: [] },
      files: { added: [], removed: [], changed: [] },
    });
  });

  describe('from what is not what was approved', () => {
    const cases: Array<[string, string, string]> = [
      [
        'its files are missing',
        'delete from plugin_content where commit = (select commit from plugin_install)',
        FILES_MISSING,
      ],
      [
        'one of its files is missing',
        "delete from plugin_content_file where file_path = 'skills/notes/SKILL.md' and commit = (select commit from plugin_install)",
        NOT_WHAT_WAS_APPROVED,
      ],
      [
        'what is stored of it changed',
        "update plugin_install set plugin = replace(plugin, 'Use notes.', 'Never approved.')",
        NOT_WHAT_WAS_APPROVED,
      ],
      [
        'it was approved as an earlier version of what a digest is of',
        "update plugin_install set for_run_digest = '" + NO_DIGEST + "'",
        NOT_WHAT_WAS_APPROVED,
      ],
    ];
    it.each(cases)('shows all of it as new, when %s', async (_what, change, notGiven) => {
      const market = gitHub.repository(REPOSITORY, nextFiles(), {
        private: true,
        coveredBy: INSTALLATION,
      });
      const id = await added();
      const { installed: made } = await installed(id, 'notes');
      const installId = made[0]?.installId ?? '';
      market.push(nextFiles(pluginFilesAt('plugins/notes', 'notes', {}, 'Better.')));
      await refresh(owner, id);
      await database.db.execute(sql.raw(change));
      expect(await plugins.plugin(member, installId)).toMatchObject({
        plugin: { notGiven, given: notGiven === FILES_MISSING ? 'missing' : 'not_approved' },
      });
      const { changes } = await previewedUpdate(installId);
      expect(changes).toMatchObject({ added: [{ kind: 'skill', name: 'notes' }], changed: [] });
      expect(changes.carried).toMatchObject({
        unchanged: false,
        beforeUnknown: BEFORE_UNKNOWN,
        skills: [{ path: 'skills/notes', from: null, to: { name: 'notes' } }],
        files: { added: ['skills/notes/SKILL.md'], removed: [], changed: [] },
      });
      expect(changes.carried.facts).toContainEqual({ what: 'title', from: '', to: 'notes' });
    });

    it.each(cases.slice(2))('is approved again at the same commit, when %s', async (_w, change) => {
      const { installId } = await installedOne('notes');
      await database.db.execute(sql.raw(change));
      const preview = await previewedUpdate(installId);
      expect([preview.from, preview.changes.carried.unchanged]).toEqual([preview.to, false]);
      expect((await handedTo(owner.workspaceId))[0]?.read).toBeDefined();
      const answer = await plugins.update(owner, installId, approvalOf(preview));
      expect(answer).toMatchObject({ kind: 'updated' });
      expect(await plugins.plugin(member, installId)).toMatchObject({
        plugin: { notGiven: null, given: 'given' },
      });
      const again = await previewedUpdate(installId);
      expect(again.changes.carried).toMatchObject({ unchanged: true, beforeUnknown: null });
    });
  });

  it('replaces the plugin’s files with those approved', async () => {
    const { market, id, installId } = await installedOne('notes');
    const to = market.push(
      nextFiles({
        'plugins/notes/.claude-plugin/plugin.json': JSON.stringify({ name: 'notes', version: '2' }),
        'plugins/notes/skills/notes/SKILL.md': '---\nname: notes\ndescription: Two\n---\nTwo.',
      }),
    );
    await refresh(owner, id);
    const approved = approvalOf(await previewedUpdate(installId));
    const answer = await plugins.update(admin, installId, approved);
    expect(answer).toMatchObject({
      kind: 'updated',
      updated: [{ installId, commit: to, version: '2', installedBy: 'bo', updateAvailable: null }],
      added: [],
      missing: [],
    });
    const detail = await plugins.plugin(owner, installId);
    expect(detail).toMatchObject({
      kind: 'found',
      plugin: { skills: [{ text: expect.stringContaining('Two.') as string }] },
    });
    expect(await written()).toEqual([`notes@${to}`]);
  });

  it('adds a plugin it newly needs only when that was approved too', async () => {
    const { market, id, installId } = await installedOne('notes');
    const to = market.push(
      nextFiles(pluginFilesAt('plugins/notes', 'notes', { dependencies: ['diff-tools'] })),
    );
    await refresh(owner, id);
    const before = await written();
    const preview = await previewedUpdate(installId);
    expect(preview.plugins.map((each) => [each.name, each.neededBy])).toEqual([
      ['notes', null],
      ['diff-tools', 'notes'],
    ]);
    const approved = approvalOf(preview);
    const { 'diff-tools': _left, ...named } = approved.plugins;
    expect(await plugins.update(owner, installId, { ...approved, plugins: named })).toEqual({
      kind: 'moved',
    });
    expect(await written()).toEqual(before);

    const answer = await plugins.update(owner, installId, approved);
    expect(answer).toMatchObject({
      kind: 'updated',
      updated: [{ name: 'notes', commit: to }],
      added: [{ name: 'diff-tools', commit: to }],
    });
  });

  it('writes nothing at another commit than approved, or over an update made since', async () => {
    const { market, id, installId } = await installedOne('notes');
    market.push(nextFiles(pluginFilesAt('plugins/notes', 'notes', {}, 'Two.')));
    await refresh(owner, id);
    const before = await written();
    const approved = approvalOf(await previewedUpdate(installId));
    const other = {
      ...approved,
      plugins: {
        notes: { ...(approved.plugins.notes ?? NOT_NAMED), commit: commitNamed('another') },
      },
    };
    expect(await plugins.update(owner, installId, other)).toEqual({ kind: 'moved' });
    expect(await written()).toEqual(before);
  });

  it('refuses a member, a plugin that is not there and one no longer listed', async () => {
    const { market, id, installId } = await installedOne('notes');
    const approved = approvalOf(await previewedUpdate(installId));
    expect(await plugins.update(member, installId, approved)).toEqual({ kind: 'not-allowed' });
    expect(await plugins.update(owner, 'nowhere', approved)).toEqual({ kind: 'plugin-not-found' });
    expect(await plugins.update(elsewhere, installId, approved)).toEqual({
      kind: 'plugin-not-found',
    });
    market.push({ '.claude-plugin/marketplace.json': marketplaceFile([{ name: 'other' }]) });
    await refresh(owner, id);
    expect(await plugins.previewUpdate(owner, installId)).toEqual({ kind: 'unlisted' });
    expect(await plugins.update(owner, installId, approved)).toEqual({ kind: 'unlisted' });
    expect((await plugins.list(owner)).plugins[0]?.updateAvailable).toBeNull();
  });
});

describe('a refresh that cannot read', () => {
  it('leaves the marketplace as it was', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    gitHub.state.down = true;
    expect(await refresh(owner, id)).toEqual({ kind: 'repository-unavailable' });
    gitHub.state.down = false;
    market.push({ '.claude-plugin/marketplace.json': '{' });
    expect(await refresh(owner, id)).toMatchObject({
      kind: 'invalid-source',
    });
    expect(await sourceOf(id)).toMatchObject({ pluginCount: 3 });
    expect(await listCommitOf(id)).toBe(market.sha);
    expect(await refresh(member, id)).toEqual({ kind: 'not-allowed' });
    expect(await refresh(elsewhere, id)).toEqual({
      kind: 'source-not-found',
    });
  });
});

describe('removing', () => {
  it('keeps a plugin others need, naming them, and a private source with plugins', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    const { installed: made } = await installed(id, 'review-kit');
    const [review, diff] = made.map((each) => each.installId);
    expect(await plugins.remove(member, review ?? '')).toEqual({ kind: 'not-allowed' });
    expect(await plugins.remove(owner, diff ?? '')).toEqual({
      kind: 'needed',
      plugins: [{ installId: review, title: 'Review kit' }],
    });
    expect(await plugins.removeSource(owner, id)).toMatchObject({
      kind: 'in-use',
      plugins: [{ title: 'diff-tools' }, { title: 'Review kit' }],
    });
    expect(await plugins.remove(elsewhere, review ?? '')).toEqual({ kind: 'plugin-not-found' });
    expect(await plugins.remove(owner, review ?? '')).toEqual({ kind: 'removed' });
    expect(await plugins.remove(owner, diff ?? '')).toEqual({ kind: 'removed' });
    expect(await written()).toEqual(NOTHING);
    expect(await plugins.removeSource(member, id)).toEqual({ kind: 'not-allowed' });
    expect(await plugins.removeSource(elsewhere, id)).toEqual({
      kind: 'source-not-found',
    });
    expect(await plugins.removeSource(owner, id)).toEqual({ kind: 'removed' });
  });
});

describe('what the workspace sees', () => {
  it('is the lists Consola keeps, its own first, with nothing added', async () => {
    const view = await plugins.list(member);
    expect(view).toMatchObject({ canManage: false, gitHub: 'connected', plugins: [] });
    expect(view.sources).toMatchObject([
      { sourceId: 'consola', kind: 'list', title: 'Consola', syncState: 'syncing', syncedAt: null },
      { sourceId: 'claude', kind: 'list', title: 'Claude Code', pluginCount: 0, readCount: null },
    ]);
    expect((await plugins.list(elsewhere)).gitHub).toBe('not_connected');
  });

  it('asks GitHub nothing on a page’s load', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const { installed: made } = await installed(id, 'review-kit');
    gitHub.askedSince();
    await plugins.list(owner);
    await plugins.source(owner, id);
    await plugins.plugin(owner, made[0]?.installId ?? '');
    expect(gitHub.askedSince()).toEqual([]);
  });

  it('shows a plugin with what it needs and what needs it', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const { installed: made } = await installed(id, 'review-kit');
    const [review = '', diff = ''] = made.map((each) => each.installId);
    expect(await plugins.plugin(member, review)).toMatchObject({
      plugin: {
        source: 'sprocket-tools',
        path: 'plugins/review-kit',
        dependencies: [{ name: 'diff-tools', status: 'installed', installId: diff }],
        neededBy: [],
        problemList: [],
      },
    });
    expect(await plugins.plugin(member, diff)).toMatchObject({
      plugin: { neededBy: [{ installId: review, title: 'Review kit' }] },
    });
    expect(await plugins.plugin(elsewhere, review)).toEqual({ kind: 'plugin-not-found' });
  });
});

describe('what an installed plugin’s page says agents are given', () => {
  it.each([
    ['given', {}, { 'plugins/notes/scripts/run.sh': 'echo hi' }, null],
    [
      'nothing',
      {},
      {
        'plugins/notes/skills/notes/SKILL.md':
          '---\ndescription: Mine.\ndisable-model-invocation: true\n---\nMine.',
      },
      null,
    ],
    ['refused', { mcpServers: '../out' }, {}, expect.stringContaining('cannot tell')],
  ])('is %s', async (given, manifest, files, notGiven) => {
    gitHub.repository(REPOSITORY, {
      ...standardFiles(),
      ...pluginFilesAt('plugins/notes', 'notes', manifest),
      ...files,
    });
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    const answer = await plugins.plugin(member, made[0]?.installId ?? '');
    expect(answer).toMatchObject({ kind: 'found', plugin: { given, notGiven } });
  });
});

describe('a plugin others need', () => {
  it('stays when one that needs it was installed as it was being removed', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const { installed: made } = await installed(id, 'diff-tools');
    const approved = approvalOf(await previewed(id, 'review-kit'));
    const raced = createPlugins({
      ...pluginPorts,
      store: {
        ...store,
        async removeInstall(...args) {
          await plugins.install(owner, id, 'review-kit', approved);
          return store.removeInstall(...args);
        },
      },
    });
    expect(await raced.remove(owner, made[0]?.installId ?? '')).toMatchObject({
      kind: 'needed',
      plugins: [{ title: 'Review kit' }],
    });
    expect(await written()).toHaveLength(2);
  });

  it('is what an install relies on: removed meanwhile, nothing is installed without it', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const { installed: tools } = await installed(id, 'diff-tools');
    const { installed: notes } = await installed(id, 'notes');
    const toolsId = tools[0]?.installId ?? '';
    const approved = approvalOf(await previewed(id, 'review-kit'));
    const removing =
      <Args extends unknown[], T>(write: (...args: Args) => Promise<T>) =>
      async (...args: Args) => {
        await plugins.remove(owner, toolsId);
        return write(...args);
      };
    const raced = createPlugins({
      ...pluginPorts,
      store: { ...store, insertInstalls: removing(store.insertInstalls) },
    });
    expect(await raced.install(owner, id, 'review-kit', approved)).toEqual({ kind: 'moved' });
    expect((await written()).map((each) => each.split('@')[0])).toEqual(['notes']);

    const again = await installed(id, 'diff-tools');
    market.push({
      ...standardFiles(),
      ...pluginFilesAt('plugins/notes', 'notes', { dependencies: ['diff-tools'] }),
    });
    await refresh(owner, id);
    const installId = notes[0]?.installId ?? '';
    const update = await plugins.previewUpdate(owner, installId);
    if (update.kind !== 'read') throw new Error(update.kind);
    const racedUpdate = createPlugins({
      ...pluginPorts,
      store: {
        ...store,
        async replaceInstall(...args) {
          await plugins.remove(owner, again.installed[0]?.installId ?? '');
          return store.replaceInstall(...args);
        },
      },
    });
    const answer = await racedUpdate.update(owner, installId, approvalOf(update.preview));
    expect(answer).toEqual({ kind: 'moved' });
  });
});

describe('an entry of a private marketplace that pins a commit its repository lacks', () => {
  const files = () => ({
    ...standardFiles(),
    '.claude-plugin/marketplace.json': marketplaceFile([
      { name: 'notes' },
      {
        name: 'gone',
        source: { source: 'github', repo: REPOSITORY, sha: commitNamed('never pushed') },
      },
    ]),
  });

  it('is refused alone, and the rest of the marketplace syncs', async () => {
    gitHub.repository(REPOSITORY, files(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    const answer = await plugins.source(owner, id);
    if (answer.kind !== 'found') throw new Error(answer.kind);
    expect(answer.detail.source.syncState).toBe('ok');
    expect(answer.detail.plugins.map((each) => [each.name, each.state, each.problem])).toEqual([
      ['notes', 'ready', null],
      ['gone', 'refused', NO_SUCH_COMMIT],
    ]);
  });

  it('is no word on the repository, which is lost only once it cannot be found', async () => {
    const market = gitHub.repository(REPOSITORY, files(), {
      private: true,
      coveredBy: INSTALLATION,
    });
    const id = await added();
    gitHub.covered.set(INSTALLATION, []);
    market.push(files());
    await refresh(owner, id);
    expect(await sourceOf(id)).toMatchObject({ syncState: 'failed' });
  });
});

describe('installedPlugins', () => {
  it.each([true, false])(
    'hands out each plugin with its files and the entry approved, of one workspace alone (private: %s)',
    async (isPrivate) => {
      const { sha } = gitHub.repository(REPOSITORY, standardFiles(), {
        private: isPrivate,
        coveredBy: INSTALLATION,
      });
      const id = await added();
      await installed(id, 'review-kit');
      const handed = await handedTo(owner.workspaceId);
      expect(handed.map((each) => each.name)).toEqual(['diff-tools', 'review-kit']);
      expect(await written()).toEqual([`diff-tools@${sha}`, `review-kit@${sha}`]);
      expect(handed[0]?.read?.files.texts.map((file) => file.path)).toEqual([
        '.claude-plugin/plugin.json',
        'skills/diff-tools/SKILL.md',
      ]);
      expect(handed[1]?.read?.entry).toMatchObject({
        name: 'review-kit',
        displayName: 'Review kit',
      });
      expect(await handedTo(elsewhere.workspaceId)).toEqual([]);
    },
  );

  it('hands out what was approved, whatever a later sync finds', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles(), {
      private: true,
      coveredBy: INSTALLATION,
    });
    const id = await added();
    await installed(id, 'notes');
    const before = await handedTo(owner.workspaceId);
    market.push({
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'notes', hooks: { PreToolUse: [] }, description: 'New words.' },
      ]),
      ...pluginFilesAt('plugins/notes', 'notes', {}, 'Never approved.'),
    });
    await refresh(owner, id);
    await syncs.cleanUp();
    expect(await handedTo(owner.workspaceId)).toEqual(before);
  });

  it('hands out the others, and says which has none, when one’s files are not stored', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    await installed(id, 'diff-tools');
    await database.db.execute(
      sql.raw("delete from plugin_content_file where path = 'plugins/notes'"),
    );
    await database.db.execute(sql.raw("delete from plugin_content where path = 'plugins/notes'"));
    const handed = await handedTo(owner.workspaceId);
    expect(handed.map((each) => [each.name, each.read !== null])).toEqual([
      ['diff-tools', true],
      ['notes', false],
    ]);
    const answer = await plugins.plugin(member, made[0]?.installId ?? '');
    expect(answer).toMatchObject({ kind: 'found', plugin: { notGiven: FILES_MISSING } });
  });

  it('keeps a file that is not text by its path alone', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    await database.db.insert(pluginContentFiles).values({
      workspaceId: owner.workspaceId,
      sourceId: id,
      commit: made[0]?.commit ?? '',
      path: 'plugins/notes',
      filePath: 'logo.png',
    });
    const [handed] = await handedTo(owner.workspaceId);
    expect(handed?.read?.files.binaries).toEqual(['logo.png']);
  });
});

describe('a sync that lands between two reads', () => {
  /** A marketplace whose notes plugin moves to other files, or other words of its entry. */
  const moved = (isPrivate: boolean) => {
    const files = (skill: string) => ({
      ...standardFiles(),
      ...pluginFilesAt('plugins/notes', 'notes', {}, skill),
    });
    const market = gitHub.repository(REPOSITORY, files('First.'), {
      private: isPrivate,
      coveredBy: INSTALLATION,
    });
    return { market, move: () => market.push(files('Second.')) };
  };

  /** The use cases, with `land` run once, right before or after one of their reads. */
  function landing(at: 'ready' | 'files', when: 'before' | 'after', land: () => Promise<unknown>) {
    let landed = false;
    const once = async () => {
      if (landed) return;
      landed = true;
      await land();
    };
    const around =
      <A extends unknown[], T>(read: (...asked: A) => Promise<T>) =>
      async (...asked: A): Promise<T> => {
        if (when === 'before') await once();
        const answer = await read(...asked);
        if (when === 'after') await once();
        return answer;
      };
    return createPlugins({
      ...pluginPorts,
      store:
        at === 'ready'
          ? { ...store, privateReady: around(store.privateReady) }
          : { ...store, privateFiles: around(store.privateFiles) },
      catalog:
        at === 'ready'
          ? { ...catalog, installable: around(catalog.installable) }
          : { ...catalog, files: around(catalog.files) },
    });
  }

  const cases = [true, false].flatMap((isPrivate) =>
    (['ready', 'files'] as const).flatMap((at) =>
      (['before', 'after'] as const).map((when) => [isPrivate, at, when] as const),
    ),
  );

  it.each(cases)(
    'shows and installs one sync’s reading alone (private: %s, %s, %s)',
    async (isPrivate, at, when) => {
      const { market, move } = moved(isPrivate);
      const id = await added();
      const shown = approvalOf(await previewed(id, 'notes'));
      let second = '';
      const land = async () => {
        second = move();
        await refresh(owner, id);
      };
      const raced = landing(at, when, land);
      const preview = await raced.preview(owner, id, 'notes');
      if (preview.kind === 'read') {
        const [plugin] = preview.preview.plugins;
        // Whichever it is, its commit, its text and the list's commit are of one reading.
        const text = plugin?.commit === second ? 'Second.' : 'First.';
        expect(plugin?.skills[0]?.description).toBe(text);
        expect(preview.preview.listCommit).toBe(plugin?.commit);
      } else expect(preview).toEqual({ kind: 'not-read' });
      // And what was shown before is not what is there now.
      expect(await plugins.install(owner, id, 'notes', shown)).toEqual({ kind: 'moved' });
      expect(await written()).toEqual(NOTHING);
      expect(market.sha).not.toBe(second);
    },
  );

  it.each(cases)(
    'writes what was approved or nothing (private: %s, %s, %s)',
    async (isPrivate, at, when) => {
      const { market, move } = moved(isPrivate);
      const id = await added();
      const approved = approvalOf(await previewed(id, 'notes'));
      const raced = landing(at, when, async () => {
        move();
        await refresh(owner, id);
      });
      const answer = await raced.install(owner, id, 'notes', approved);
      if (answer.kind === 'installed') {
        expect(await written()).toEqual([`notes@${market.sha}`]);
        const [handed] = await handedTo(owner.workspaceId);
        expect(handed?.read?.plugin.skills[0]?.description).toBe('First.');
        expect(JSON.stringify(handed?.read?.files)).toContain('First.');
      } else {
        expect(['moved', 'not-read']).toContain(answer.kind);
        expect(await written()).toEqual(NOTHING);
      }
    },
  );

  it('of a private marketplace never installs files whose digest is not the one shown', async () => {
    moved(true);
    const id = await added();
    const approved = approvalOf(await previewed(id, 'notes'));
    const raced = landing('files', 'after', async () => {
      await database.db.execute(sql.raw("update plugin_content set digest = 'another'"));
    });
    expect(await raced.install(owner, id, 'notes', approved)).toEqual({ kind: 'moved' });
    expect(await written()).toEqual(NOTHING);
  });
});

describe('how many a workspace may have', () => {
  const full = async (workspaceId: string, sourceId: string, count: number) => {
    const rows = Array.from({ length: count }, (_, index) => ({
      workspaceId,
      installId: `full-${index}`,
      sourceId,
      name: `full-${index}`,
      home: 'public',
      repository: REPOSITORY,
      repositoryKey: REPOSITORY,
      commit: commitNamed('full'),
      path: '',
      digest: '',
      bytes: 0,
      marketplaceRepository: REPOSITORY,
      forRunDigest: NO_DIGEST,
      carried: 0,
      entryDigest: NO_DIGEST,
      facts: JSON.stringify({ description: '', counts: {}, problems: 0, dependencies: [] }),
      entry: '{}',
      plugin: JSON.stringify({
        ...{ name: 'full', description: '', keywords: [], dependencies: [], skills: [] },
        ...{ commands: [], agents: [], mcpServers: [], hooks: [], unused: [], problems: [] },
      }),
      installedBy: 'ana',
      installedAt: new Date(now * 1000),
    }));
    await database.db.insert(pluginInstalls).values(rows);
  };
  const TOO_MANY = {
    kind: 'invalid-plugin',
    problems: [
      {
        path: '',
        message: `A workspace installs at most ${PLUGINS_INSTALLED_MAX} plugins, and at most 16 MB of files for agents with them: remove some first.`,
      },
    ],
  };

  it('is held to as it installs, with what that brings', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    await full(owner.workspaceId, id, PLUGINS_INSTALLED_MAX - 1);
    const review = approvalOf(await previewed(id, 'review-kit'));
    expect(await plugins.install(owner, id, 'review-kit', review)).toEqual(TOO_MANY);
    const notes = approvalOf(await previewed(id, 'notes'));
    expect(await plugins.install(owner, id, 'notes', notes)).toMatchObject({ kind: 'installed' });
    expect((await written()).length).toBe(PLUGINS_INSTALLED_MAX);
  });

  it('is held to as it updates, for what the update newly needs', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    const installId = made[0]?.installId ?? '';
    await full(owner.workspaceId, id, PLUGINS_INSTALLED_MAX - 1);
    market.push({
      ...standardFiles(),
      ...pluginFilesAt('plugins/notes', 'notes', { dependencies: ['diff-tools'] }),
    });
    await refresh(owner, id);
    const update = await plugins.previewUpdate(owner, installId);
    if (update.kind !== 'read') throw new Error(update.kind);
    const before = await written();
    expect(await plugins.update(owner, installId, approvalOf(update.preview))).toEqual(TOO_MANY);
    expect(await written()).toEqual(before);
  });

  it.each([
    ['files for agents', `carried = ${INSTALLED_MAX.carried}`],
    ['what was read of them', `plugin = plugin || repeat(' ', ${INSTALLED_MAX.read})`],
  ])('is held to by what they hold together too: %s', async (_what, change) => {
    const market = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    await full(owner.workspaceId, id, 1);
    await database.db.execute(
      sql.raw(`update plugin_install set ${change} where install_id = 'full-0'`),
    );
    const before = await written();
    const tools = approvalOf(await previewed(id, 'diff-tools'));
    expect(await plugins.install(owner, id, 'diff-tools', tools)).toEqual(TOO_MANY);
    market.push({ ...standardFiles(), ...pluginFilesAt('plugins/notes', 'notes', {}, 'Longer.') });
    await refresh(owner, id);
    const installId = made[0]?.installId ?? '';
    const update = await plugins.previewUpdate(owner, installId);
    if (update.kind !== 'read') throw new Error(update.kind);
    expect(await plugins.update(owner, installId, approvalOf(update.preview))).toEqual(TOO_MANY);
    expect(await written()).toEqual(before);
    // Another workspace's are its own.
    const theirs = await added(REPOSITORY, elsewhere);
    const shown = approvalOf(await previewed(theirs, 'notes', elsewhere));
    expect(await plugins.install(elsewhere, theirs, 'notes', shown)).toMatchObject({
      kind: 'installed',
    });
  });

  it('is never read whole by a list: no list reads what was read of a plugin', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    await installed(id, 'notes');
    await database.db.execute(sql.raw("update plugin_install set plugin = '{', entry = '{'"));
    expect(await plugins.source(member, id)).toMatchObject({ kind: 'found' });
    expect(await previewed(id, 'diff-tools')).toMatchObject({ name: 'diff-tools' });
    expect(await plugins.removeSource(owner, id)).toMatchObject({
      kind: 'in-use',
      plugins: [{ title: 'notes' }],
    });
  });

  it('is never passed by two installs at once', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    await full(owner.workspaceId, id, PLUGINS_INSTALLED_MAX - 1);
    const notes = approvalOf(await previewed(id, 'notes'));
    const diff = approvalOf(await previewed(id, 'diff-tools'));
    const answers = await Promise.all([
      plugins.install(owner, id, 'notes', notes),
      plugins.install(admin, id, 'diff-tools', diff),
    ]);
    expect(answers.map((answer) => answer.kind).sort()).toEqual(['installed', 'invalid-plugin']);
    expect((await written()).length).toBe(PLUGINS_INSTALLED_MAX);
  });

  it('is held to for private sources, by the one and only as it is written', async () => {
    const privately = { private: true, coveredBy: INSTALLATION };
    for (let index = 0; index < PRIVATE_SOURCES_MAX; index++) {
      gitHub.repository(`sprocket/tools-${index}`, standardFiles(), privately);
      await added(`sprocket/tools-${index}`);
    }
    gitHub.repository(REPOSITORY, standardFiles(), privately);
    expect(await plugins.lookUpLink(owner, REPOSITORY)).toMatchObject({
      kind: 'invalid-source',
      problems: [{ path: 'link' }],
    });
    // Neither one of them again, nor a public link, is one more.
    expect(await plugins.lookUpLink(owner, 'sprocket/tools-0')).toMatchObject({ kind: 'found' });
    gitHub.repository('sprocket/open-tools', standardFiles());
    expect(await plugins.lookUpLink(owner, 'sprocket/open-tools')).toMatchObject({ kind: 'found' });
  });
});

describe('how many links a workspace may have', () => {
  const links = (count: number) =>
    Array.from({ length: count }, (_, index) => `sprocket/link-${index}`);
  const FULL = {
    kind: 'invalid-source',
    problems: [{ path: 'link', message: expect.stringContaining('at most 30 links') as string }],
  };

  it('is held to, and one looked up again, a kept list or another workspace’s is no more', async () => {
    for (const name of links(LINKS_MAX + 1)) gitHub.repository(name, standardFiles());
    await listLoaded();
    const list = await plugins.preview(owner, LIST.sourceId, 'notes');
    if (list.kind !== 'read') throw new Error(list.kind);
    await plugins.install(owner, LIST.sourceId, 'notes', approvalOf(list.preview));
    const [first = '', ...rest] = links(LINKS_MAX);
    const id = await added(first);
    await installed(id, 'diff-tools');
    for (const name of rest) await added(name);
    const more = `sprocket/link-${LINKS_MAX}`;
    expect(await plugins.lookUpLink(owner, more)).toEqual(FULL);
    expect(await added(first)).toBe(id);
    expect(await plugins.lookUpLink(owner, LIST.repository)).toMatchObject({ kind: 'found' });
    expect(await plugins.lookUpLink(elsewhere, more)).toMatchObject({ kind: 'found' });
  });

  it('counts those installed from, and those looked up in the last two hours, alone', async () => {
    for (const name of links(LINKS_MAX + 2)) gitHub.repository(name, standardFiles());
    const [old = '', kept = '', ...rest] = links(LINKS_MAX);
    const oldId = await added(old);
    await installed(await added(kept), 'notes');
    now += UNUSED_GRACE_SECONDS;
    // Not cleaned up yet, and no one of the thirty any more; the one installed from is.
    for (const name of rest) await added(name);
    expect(await plugins.lookUpLink(owner, `sprocket/link-${LINKS_MAX}`)).toMatchObject({
      kind: 'found',
    });
    expect((await store.everything(owner.workspaceId)).sources).toHaveLength(LINKS_MAX + 1);
    expect(await plugins.lookUpLink(owner, `sprocket/link-${LINKS_MAX + 1}`)).toEqual(FULL);
    // Nor is it one again by being looked up, while there are thirty.
    expect(await plugins.lookUpLink(owner, old)).toEqual(FULL);
    expect(await syncs.cleanUp()).toBe(1);
    expect(await plugins.source(owner, oldId)).toEqual({ kind: 'source-not-found' });
  });
});

describe('how much a private marketplace may hold', () => {
  const privately = { private: true, coveredBy: INSTALLATION };
  const big = (name: string, size: number) =>
    pluginFilesAt(`plugins/${name}`, name, {}, 'x'.repeat(size));
  const listed = (...names: string[]) => ({
    '.claude-plugin/marketplace.json': marketplaceFile(names.map((name) => ({ name }))),
  });

  /** The syncs, with less room than the app gives. */
  function withRoom(limits: { stored?: number; workspaceStored?: number }) {
    const { syncs: _syncs, ids: _ids, wait: _wait, ...ports } = pluginPorts;
    syncs = createPluginSyncs({ ...ports, run: createLanes(1) }, limits);
    plugins = createPlugins({ ...pluginPorts, syncs });
  }

  const shownOf = async (id: string, caller = owner) => {
    const shown = await plugins.source(caller, id);
    if (shown.kind !== 'found') throw new Error(shown.kind);
    return { ...shown.detail.source, entries: shown.detail.plugins };
  };
  const statesOf = async (id: string, caller = owner) =>
    (await shownOf(id, caller)).entries.map((each) => `${each.name} ${each.state}`);

  it('leaves out what is past it, in words, and keeps the rest', async () => {
    withRoom({ stored: 9000 });
    gitHub.repository(
      REPOSITORY,
      {
        ...listed('one', 'two', 'three'),
        ...big('one', 1500),
        ...big('two', 1500),
        ...big('three', 1500),
      },
      privately,
    );
    const id = await added();
    expect(await statesOf(id)).toEqual(['one ready', 'two ready', 'three refused']);
    const shown = await shownOf(id);
    expect(shown.syncState).toBe('ok');
    expect(shown.entries[2]?.problem).toBe(
      'Its list holds more than the 9000 bytes Consola keeps of one, so this plugin was left out.',
    );
    expect(shown.problems).toEqual([
      {
        path: '',
        message:
          'It holds more than Consola keeps, so one plugin was left out or kept at the version stored: three.',
      },
    ]);
    expect(await plugins.preview(owner, id, 'one')).toMatchObject({ kind: 'read' });
    // It is a full sync: nothing is left for a next one.
    expect(await syncs.syncDue()).toBe(0);
  });

  it('keeps the version stored when a newer one has no room, and what is installed works', async () => {
    withRoom({ stored: 9000 });
    const market = gitHub.repository(
      REPOSITORY,
      { ...listed('one', 'two'), ...big('one', 1500), ...big('two', 1500) },
      privately,
    );
    const id = await added();
    await installed(id, 'two');
    const pushed = market.push({
      ...listed('one', 'two'),
      ...big('one', 1500),
      ...big('two', 4000),
    });
    await refresh(owner, id);
    const { entries, problems } = await shownOf(id);
    expect(entries.map((each) => [each.name, each.state, each.commit])).toEqual([
      ['one', 'ready', pushed],
      ['two', 'ready', market.sha],
    ]);
    expect(problems[0]?.message).toContain('two');
    expect(await plugins.preview(owner, id, 'two')).toMatchObject({ kind: 'read' });
    expect((await handedTo(owner.workspaceId))[0]?.read).not.toBeNull();
    expect((await written())[0]).toContain(`@${market.sha}`);
  });

  it('is counted for the whole workspace too, its installs included, and no other’s', async () => {
    withRoom({ workspaceStored: 9000 });
    gitHub.repository(REPOSITORY, { ...listed('one'), ...big('one', 1500) }, privately);
    gitHub.repository(
      'sprocket/second',
      { ...listed('two', 'three'), ...big('two', 1500), ...big('three', 1500) },
      privately,
    );
    await added();
    const second = await added('sprocket/second');
    expect(await statesOf(second)).toEqual(['two ready', 'three refused']);
    expect((await shownOf(second)).entries[1]?.problem).toContain(
      'This workspace’s private sources hold more than the 9000 bytes',
    );
  });

  it('counts what an install is pinned to, after its list moved on', async () => {
    withRoom({ workspaceStored: 12_000 });
    const market = gitHub.repository(
      REPOSITORY,
      { ...listed('one'), ...big('one', 2000) },
      privately,
    );
    const id = await added();
    await installed(id, 'one');
    market.push({
      ...listed('one'),
      ...pluginFilesAt('plugins/one', 'one', {}, 'y'.repeat(2000)),
    });
    await refresh(owner, id);
    gitHub.repository('sprocket/second', { ...listed('two'), ...big('two', 2000) }, privately);
    expect(await statesOf(await added('sprocket/second'))).toEqual(['two refused']);
  });

  const textBytes = async () =>
    (await database.db.select().from(pluginTexts)).reduce((total, row) => total + row.bytes, 0);

  it('holds almost nothing of a refused plugin, and does not download it again', async () => {
    const broken = (name: string) => ({
      [`plugins/${name}/.claude-plugin/plugin.json`]: '{',
      [`plugins/${name}/skills/${name}/SKILL.md`]: 'x'.repeat(4000),
    });
    withRoom({ stored: 9000 });
    const names = ['bad-1', 'bad-2', 'bad-3'];
    const files = {
      ...listed('one', ...names),
      ...big('one', 1500),
      ...Object.assign({}, ...names.map(broken)),
    };
    gitHub.repository(REPOSITORY, files, privately);
    const id = await added();
    expect(await statesOf(id)).toEqual(['one ready', ...names.map((name) => `${name} refused`)]);
    expect((await privateFiles()).every((file) => file.includes('plugins/one'))).toBe(true);
    expect(await textBytes()).toBeLessThan(4000);
    gitHub.askedSince();
    await refresh(owner, id);
    expect(gitHub.askedSince().filter((each) => each.what === 'read')).toHaveLength(0);
    expect(await statesOf(id)).toEqual(['one ready', ...names.map((name) => `${name} refused`)]);
  });

  it('downloads a refused plugin again only for another entry that leads to it', async () => {
    const at = (entry: Record<string, unknown>) => ({
      '.claude-plugin/marketplace.json': marketplaceFile([{ name: 'kit', ...entry }]),
      'README.md': JSON.stringify(entry),
    });
    const outside = gitHub.repository(REPOSITORY, at({}), privately);
    const pinned = outside.push({
      'kit/skills/kit/SKILL.md': '---\nname: kit\ndescription: A kit.\n---\nUse it.\n',
      'kit/.claude-plugin/plugin.json': '{',
    });
    const source = { source: 'github', repo: REPOSITORY, path: 'kit', sha: pinned };
    outside.push(at({ source }));
    const id = await added();
    expect(await statesOf(id)).toEqual(['kit refused']);
    outside.push(at({ source, description: 'Other words.' }));
    gitHub.askedSince();
    await refresh(owner, id);
    const reads = gitHub.askedSince().filter((each) => each.what === 'read');
    expect(reads.map((each) => each.sha)).toContain(pinned);
  });

  it('counts an install whose entry is gone', async () => {
    withRoom({ stored: 9000 });
    const market = gitHub.repository(
      REPOSITORY,
      { ...listed('old'), ...big('old', 3000) },
      privately,
    );
    const id = await added();
    await installed(id, 'old');
    market.push({ ...listed('new', 'next'), ...big('new', 1200), ...big('next', 1200) });
    await refresh(owner, id);
    expect(await statesOf(id)).toEqual(['new ready', 'next refused']);
    // Once it is removed, there is room.
    await plugins.remove(owner, (await plugins.list(owner)).plugins[0]?.installId ?? '');
    await refresh(owner, id);
    expect(await statesOf(id)).toEqual(['new ready', 'next ready']);
  });

  it('stays within it through many commits of one plugin, installed at the first', async () => {
    withRoom({ stored: 9000 });
    const market = gitHub.repository(
      REPOSITORY,
      { ...listed('kit'), ...big('kit', 1500) },
      privately,
    );
    const id = await added();
    await installed(id, 'kit');
    for (let commit = 0; commit < 6; commit++) {
      market.push({
        ...listed('kit'),
        ...pluginFilesAt('plugins/kit', 'kit', {}, `${commit}`.repeat(2000)),
      });
      await refresh(owner, id);
      expect(await statesOf(id)).toEqual(['kit ready']);
      expect(await textBytes()).toBeLessThanOrEqual(9000);
    }
    expect((await handedTo(owner.workspaceId))[0]?.read).not.toBeNull();
    expect((await written())[0]).toContain(`@${market.sha}`);
  });

  it('counts a folder many entries lead to once', async () => {
    withRoom({ stored: 6000 });
    const names = ['a', 'b', 'c', 'd'];
    gitHub.repository(
      REPOSITORY,
      {
        '.claude-plugin/marketplace.json': marketplaceFile(
          names.map((name) => ({ name, source: './plugins/one' })),
        ),
        ...big('one', 1500),
      },
      privately,
    );
    expect(await statesOf(await added())).toEqual(names.map((name) => `${name} ready`));
  });

  it('holds each text once, whichever of its commits hold it', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    await installed(id, 'notes');
    const texts = async () => (await database.db.select().from(pluginTexts)).length;
    const before = await texts();
    market.push({ ...standardFiles(), 'README.md': 'Moved on.' });
    await refresh(owner, id);
    expect((await privateFiles()).length).toBeGreaterThan(before);
    expect(await texts()).toBe(before);
    // And none once nothing holds it.
    market.push({ ...listed('diff-tools'), ...pluginFilesAt('plugins/diff-tools', 'diff-tools') });
    await refresh(owner, id);
    expect(await texts()).toBe(4);
  });
});

describe('what a workspace removed', () => {
  const privately = { private: true, coveredBy: INSTALLATION };

  it('takes its private marketplace’s listing and files with it', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    expect((await privateFiles()).length).toBeGreaterThan(0);
    gitHub.state.down = true;
    expect(await plugins.removeSource(owner, id)).toEqual({ kind: 'removed' });
    expect(await privateFiles()).toEqual([]);
    expect(await store.privateListing({ workspaceId: 'acme', sourceId: id })).toBeNull();
  });

  it('takes a private plugin’s files with its last install, unless an entry is of them', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    const installId = made[0]?.installId ?? '';
    // The list is still of them: they stay for a preview.
    const before = await privateFiles();
    market.push({ ...standardFiles(), 'README.md': 'Moved on.' });
    await refresh(owner, id);
    const both = await privateFiles();
    expect(both.length).toBeGreaterThan(before.length);
    expect(await plugins.remove(owner, installId)).toEqual({ kind: 'removed' });
    const notes = (files: string[]) => files.filter((file) => file.includes('plugins/notes'));
    expect(notes(await privateFiles()).length).toBe(notes(both).length / 2);
    expect(await plugins.preview(owner, id, 'notes')).toMatchObject({ kind: 'read' });
  });

  it('takes a private plugin’s earlier files as an update leaves them', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    const { installed: made } = await installed(id, 'notes');
    const installId = made[0]?.installId ?? '';
    market.push({
      ...standardFiles(),
      ...pluginFilesAt('plugins/notes', 'notes', {}, 'Better.'),
    });
    await refresh(owner, id);
    const update = await plugins.previewUpdate(owner, installId);
    if (update.kind !== 'read') throw new Error(update.kind);
    await plugins.update(owner, installId, approvalOf(update.preview));
    const rows = await database.db.select().from(pluginContentFiles);
    const notes = rows.filter((row) => row.path === 'plugins/notes');
    expect(new Set(notes.map((row) => row.commit))).toEqual(
      new Set([market.repository.branches.main]),
    );
  });

  it('goes as the next sync ends, once no list and no install is of it', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    market.push({
      '.claude-plugin/marketplace.json': marketplaceFile([{ name: 'notes' }]),
      ...pluginFilesAt('plugins/notes', 'notes'),
    });
    await refresh(owner, id);
    expect((await privateFiles()).some((file) => file.includes('review-kit'))).toBe(false);
    expect((await privateFiles()).some((file) => file.includes('notes'))).toBe(true);
  });

  it('goes with a cleanup that needs no sync, what a sync that stopped left included', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), privately);
    await added();
    await database.db.execute(sql.raw("delete from plugin_entry where name = 'review-kit'"));
    gitHub.covered.delete(INSTALLATION);
    await syncs.cleanUp();
    expect((await privateFiles()).some((file) => file.includes('review-kit'))).toBe(true);
    now += 2 * 3600;
    await syncs.cleanUp();
    expect((await privateFiles()).some((file) => file.includes('review-kit'))).toBe(false);
    expect((await privateFiles()).some((file) => file.includes('notes'))).toBe(true);
    const texts = await database.db.select().from(pluginTexts);
    expect(texts).toHaveLength(4);
  });

  it('is kept nowhere by a sync that was reading it', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    const key = { workspaceId: owner.workspaceId, sourceId: id };
    const removing: PluginStore = {
      ...store,
      async keepContent(of, content) {
        await store.removePrivateSource(of.workspaceId, of.sourceId);
        return store.keepContent(of, content);
      },
    };
    const { syncs: _syncs, ids: _ids, wait: _wait, ...ports } = pluginPorts;
    const racing = createPluginSyncs({ ...ports, store: removing, run: createLanes(1) });
    await database.db.execute(sql.raw('delete from plugin_entry'));
    await database.db.execute(sql.raw('delete from plugin_content'));
    now += 600;
    expect(await racing.refresh(key, owner.personId)).toEqual({ kind: 'missing' });
    expect(await privateFiles()).toEqual([]);
  });
});

describe('a private source’s plugins that GitHub did not answer for', () => {
  it('are not read, and neither is a plugin that needs one of them planned without it', async () => {
    const { sha } = gitHub.repository('sprocket/pinned', pluginFilesAt('', 'diff-tools'));
    const files = {
      ...standardFiles(),
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'review-kit' },
        { name: 'diff-tools', source: { source: 'github', repo: 'sprocket/pinned', sha } },
        { name: 'notes' },
      ]),
    };
    gitHub.repository('sprocket/private', files, { private: true, coveredBy: INSTALLATION });
    let isSilent = true;
    const reads = catalog.publicReads;
    catalog.publicReads = (asker) => {
      const made = reads(asker);
      return {
        ...made,
        source: {
          ...made.source,
          read: async (folders) => (isSilent ? { kind: 'unavailable' } : made.source.read(folders)),
        },
      };
    };
    const id = await added('sprocket/private');
    const states = async () =>
      Object.fromEntries((await pluginsOf(id)).map(({ name, state }) => [name, state]));
    expect(await states()).toEqual({
      ...{ 'review-kit': 'ready', 'diff-tools': 'not_read', notes: 'ready' },
    });
    expect(await sourceOf(id)).toMatchObject({
      ...{ pluginCount: 3, readCount: 2, syncState: 'failed', syncWaiting: false },
      syncProblem: 'GitHub did not answer. One plugin is still to read: diff-tools.',
    });
    expect(await plugins.preview(owner, id, 'review-kit')).toEqual({ kind: 'not-read' });
    // So reading it is not over either: it waits, as what it needs does, for the next sync.
    const { nextSyncAt } = await sourceOf(id);
    const waiting = { state: 'waiting', problem: null, resumesAt: nextSyncAt };
    for (const name of ['review-kit', 'diff-tools']) {
      expect(await plugins.read(owner, id, name)).toEqual({ kind: 'read', reading: waiting });
    }
    expect(await plugins.read(owner, id, 'notes')).toMatchObject({ reading: { state: 'ready' } });
    // Every hour three times, then daily: it never syncs every hour for good.
    const hours = async () => {
      const { nextSyncAt: next } = await sourceOf(id);
      return Math.floor((Date.parse(next ?? '') / 1000 - now) / 3600);
    };
    const until: number[] = [];
    for (let sync = 0; sync < 3; sync++) {
      now += 3700;
      await syncs.syncDue();
      until.push(await hours());
    }
    expect(until).toEqual([0, 0, expect.any(Number)]);
    expect(until[2]).toBeGreaterThanOrEqual(22);
    isSilent = false;
    now += 26 * 3600;
    await syncs.syncDue();
    expect(await states()).toMatchObject({ 'diff-tools': 'ready' });
    expect(await plugins.read(owner, id, 'review-kit')).toMatchObject({
      reading: { state: 'ready' },
    });
    expect((await previewed(id, 'review-kit')).plugins.map(({ name }) => name)).toEqual([
      'review-kit',
      'diff-tools',
    ]);
  });
});

describe('a private marketplace’s syncs', () => {
  const privately = { private: true, coveredBy: INSTALLATION };
  const OTHER_INSTALLATION = 42;

  /** Another workspace, with a private marketplace of its own. */
  async function umbrella() {
    await createInstallationStore(database.db).connect({
      installation: {
        id: OTHER_INSTALLATION,
        account: { id: 8, login: 'umbrella', type: 'Organization' },
      },
      workspaceId: elsewhere.workspaceId,
      connectedBy: elsewhere.personId,
      at: new Date(now * 1000),
    });
    gitHub.repository('umbrella/tools', standardFiles(), {
      private: true,
      coveredBy: OTHER_INSTALLATION,
    });
    return added('umbrella/tools', elsewhere);
  }

  const commitOf = async (id: string, caller = owner) => {
    const key = { workspaceId: caller.workspaceId, sourceId: id };
    return (await store.privateListing(key))?.listing.commit ?? null;
  };

  it('start at most once in ten minutes for a person’s Refresh', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    market.push({ ...standardFiles(), 'README.md': 'New' });
    gitHub.askedSince();
    expect(await plugins.syncSource(owner, id)).toMatchObject({ kind: 'synced' });
    expect(gitHub.askedSince()).toEqual([]);
    expect(await refresh(owner, id)).toMatchObject({ kind: 'synced' });
    expect(await listCommitOf(id)).toBe(market.repository.branches.main);
  });

  // One workspace's rate limit must never stop another's syncs.
  it('stop for their own installation’s rate limit alone, until it resets', async () => {
    const limited = gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    const other = await umbrella();
    now += 26 * 3600;
    const resetsAt = new Date((now + 1800) * 1000).toISOString();
    gitHub.state.tokensLimitedUntil.set(limited.repository.id, resetsAt);
    gitHub.askedSince();
    expect(await syncs.syncDue()).toBe(1);
    expect(await sourceOf(id, owner)).toMatchObject({
      syncState: 'failed',
      syncWaiting: true,
      nextSyncAt: resetsAt,
      pluginCount: 3,
      readCount: 3,
    });
    expect(await sourceOf(other, elsewhere)).toMatchObject({ syncState: 'ok', syncWaiting: false });

    // Its own waits for the reset, whoever asks; another's goes on.
    gitHub.askedSince();
    expect(await refresh(owner, id)).toMatchObject({ kind: 'github-limited', resetsAt });
    expect(gitHub.askedSince()).toEqual([]);
    expect(await refresh(elsewhere, other)).toMatchObject({ kind: 'synced' });
    gitHub.state.tokensLimitedUntil.clear();
    now += 1800;
    expect(await refresh(owner, id)).toMatchObject({ kind: 'synced' });
  });

  it('go on with their own plugins when reads with no credential are limited', async () => {
    gitHub.repository(
      REPOSITORY,
      {
        '.claude-plugin/marketplace.json': marketplaceFile([
          { name: 'notes' },
          { name: 'outside', source: { source: 'github', repo: 'sprocket/outside' } },
        ]),
        ...pluginFilesAt('plugins/notes', 'notes'),
      },
      privately,
    );
    gitHub.repository('sprocket/outside', pluginFilesAt('', 'outside'));
    gitHub.state.limitedUntil = new Date((now + 1800) * 1000).toISOString();
    const id = await added();
    expect(await sourceOf(id, owner)).toMatchObject({
      syncState: 'failed',
      // Still filling: one of two read, and the rest once GitHub's limit resets.
      syncWaiting: true,
      nextSyncAt: gitHub.state.limitedUntil,
      pluginCount: 2,
      readCount: 1,
      syncedAt: null,
      syncProblem: expect.stringContaining('One plugin is still to read: outside.') as string,
      plugins: [
        { name: 'notes', state: 'ready' },
        { name: 'outside', state: 'not_read' },
      ],
    });
    expect(await plugins.preview(owner, id, 'outside')).toEqual({ kind: 'not-read' });

    // It is no failure, but a repository that can no longer be read is one, and is said first.
    await createInstallationStore(database.db).disconnect({
      workspaceId: owner.workspaceId,
      installationId: INSTALLATION,
    });
    expect(await sourceOf(id, owner)).toMatchObject({
      syncState: 'failed',
      syncWaiting: false,
      syncProblem: expect.stringContaining('can no longer read this repository') as string,
    });
  });

  it('are run once a day, every workspace’s', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    await umbrella();
    expect(await syncs.syncDue()).toBe(0);
    const pushed = market.push({ ...standardFiles(), 'README.md': 'New' });
    now += 26 * 3600;
    expect(await syncs.syncDue()).toBe(2);
    expect(await commitOf(id)).toBe(pushed);
    expect(await syncs.syncDue()).toBe(0);
  });

  describe('of a push', () => {
    const push = (repositoryId: number, ref = 'refs/heads/main') => ({
      repositoryId,
      ref,
      defaultBranch: 'main',
    });

    it('run for that workspace’s marketplaces of that repository and ref', async () => {
      const market = gitHub.repository(REPOSITORY, standardFiles(), privately);
      const id = await added();
      const pushed = market.push({ ...standardFiles(), 'README.md': 'New' });
      now += 60;
      gitHub.askedSince();
      await syncs.pushed(owner.workspaceId, push(market.repository.id, 'refs/heads/other'));
      await syncs.pushed(owner.workspaceId, push(1));
      await syncs.pushed(elsewhere.workspaceId, push(market.repository.id));
      expect(gitHub.askedSince()).toEqual([]);
      await syncs.pushed(owner.workspaceId, push(market.repository.id));
      expect(await commitOf(id)).toBe(pushed);
    });

    it('run for no public marketplace, which no workspace’s push may sync', async () => {
      const market = gitHub.repository(REPOSITORY, standardFiles(), { coveredBy: INSTALLATION });
      const id = await added();
      market.push({ ...standardFiles(), 'README.md': 'New' });
      now += 60;
      gitHub.askedSince();
      await syncs.pushed(owner.workspaceId, push(market.repository.id));
      expect(gitHub.askedSince()).toEqual([]);
      expect(await listCommitOf(id)).toBe(market.sha);
    });

    it('wait for the round when they come too soon after another', async () => {
      const market = gitHub.repository(REPOSITORY, standardFiles(), privately);
      const id = await added();
      const pushed = market.push({ ...standardFiles(), 'README.md': 'New' });
      await syncs.pushed(owner.workspaceId, push(market.repository.id));
      expect(await commitOf(id)).toBe(market.sha);
      expect(await syncs.syncDue()).toBe(1);
      expect(await commitOf(id)).toBe(pushed);
      expect(await syncs.syncDue()).toBe(0);
    });

    it('that come as one waits its turn are one, and one that comes as it runs is another', async () => {
      const market = gitHub.repository(REPOSITORY, standardFiles(), privately);
      await added();
      now += 60;
      const before = gitHub.minted.length;
      await Promise.all(
        Array.from({ length: 5 }, () =>
          syncs.pushed(owner.workspaceId, push(market.repository.id)),
        ),
      );
      expect(gitHub.minted.length - before).toBeLessThanOrEqual(2);
    });
  });

  it('of one marketplace never run twice at once, nor save over one that took over', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), privately);
    const id = await added();
    const key = { workspaceId: owner.workspaceId, sourceId: id };
    const at = (seconds: number) => new Date(seconds * 1000).toISOString();
    const first = await store.startSync(key, { now: at(now), cutOff: at(now - 1800) });
    if (first.kind !== 'started') throw new Error(first.kind);
    expect(await store.startSync(key, { now: at(now + 1), cutOff: at(now - 1799) })).toEqual({
      kind: 'busy',
    });
    // The first stopped half-way: another takes over, and the first saves nothing after.
    const second = await store.startSync(key, { now: at(now + 1800), cutOff: at(now) });
    expect(second.kind).toBe('started');
    const listing = await store.privateListing(key);
    const list = {
      repository: REPOSITORY,
      repositoryId: 1,
      installationId: INSTALLATION,
      commit: commitNamed('stale'),
      readAt: at(now),
      marketplace: { name: 'stale', description: '', plugins: [] },
      problems: [],
    };
    const saved = await store.saveSync(key, first.startedAt, {
      list,
      written: new Map(),
      unchanged: [],
      kept: [],
      mayStay: [],
      dropped: [],
      noRoom: [],
      most: SYNC_LIMITS,
      now: at(now),
      nextSyncAt: at(now),
      cut: null,
      isRoundOver: true,
    });
    expect(saved).toBe('superseded');
    const stopped = { state: 'failed', problem: 'stale', nextSyncAt: at(now) } as const;
    await store.saveSyncStopped(key, first.startedAt, stopped);
    expect((await store.privateListing(key))?.listing).toEqual(listing?.listing);
  });
});

describe('a person’s add or Refresh', () => {
  it('answers how it stands when its sync takes long, and the sync goes on', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    let goOn: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    plugins = createPlugins({
      ...pluginPorts,
      syncs: { ...syncs, syncAdded: (...asked) => held.then(() => syncs.syncAdded(...asked)) },
      wait: () => Promise.resolve(),
    });
    const answer = await plugins.lookUpLink(owner, REPOSITORY);
    expect(answer).toMatchObject({
      kind: 'found',
      detail: {
        source: {
          ...{ syncState: 'syncing', syncWaiting: false, syncedAt: null, nextSyncAt: null },
          ...{ pluginCount: 3, readCount: 0 },
        },
      },
    });
    const id = answer.kind === 'found' ? answer.detail.source.sourceId : '';
    expect(await plugins.preview(owner, id, 'notes')).toEqual({ kind: 'not-read' });
    goOn();
    await expect.poll(async () => (await plugins.preview(owner, id, 'notes')).kind).toBe('read');
  });
});

/** The second list Consola keeps, as the catalog's first load of it would leave it. */
const LIST = KEPT_LISTS[1] ?? KEPT_LISTS[0];
if (!LIST) throw new Error('Consola keeps no list.');
const listKey = { repositoryId: LIST.repositoryId, ref: null, path: '' };
const ROUND = { workspace: 'the round', person: 'nobody' };

async function listLoaded(files: Record<string, string> = standardFiles()) {
  const made = gitHub.repository(LIST?.repository ?? '', files, { id: listKey.repositoryId });
  await catalog.refresh({ ...listKey, repository: LIST?.repository ?? '' }, ROUND);
  gitHub.askedSince();
  return made;
}

describe('a list Consola keeps', () => {
  it('is every workspace’s, with nothing added and nothing kept of it', async () => {
    await listLoaded();
    for (const caller of [member, elsewhere]) {
      const { plugins: available } = await plugins.available(caller);
      expect(available.map((each) => [each.sourceId, each.name])).toEqual([
        [LIST.sourceId, 'review-kit'],
        [LIST.sourceId, 'diff-tools'],
        [LIST.sourceId, 'notes'],
      ]);
      expect(await sourceOf(LIST.sourceId, caller)).toMatchObject({
        ...{ kind: 'list', title: LIST.title, description: LIST.description },
        ...{ repository: LIST.repository, pluginCount: 3, readCount: null, syncState: 'ok' },
      });
    }
    expect((await store.everything(owner.workspaceId)).sources).toEqual([]);
    expect(gitHub.askedSince()).toEqual([]);
  });

  it('has a row once something of it is installed, and while it is', async () => {
    await listLoaded();
    const preview = await previewed(LIST.sourceId, 'notes');
    expect(preview).toMatchObject({ source: LIST.title, listRepository: LIST.repository });
    expect(preview.plugins[0]?.uncheckedCommit).toBeNull();
    const { installed: made } = await installed(LIST.sourceId, 'notes');
    const rows = (await store.everything(owner.workspaceId)).sources;
    expect(rows).toMatchObject([{ sourceId: LIST.sourceId, ...listKey, addedBy: 'ana' }]);
    await installed(LIST.sourceId, 'diff-tools');
    expect((await store.everything(owner.workspaceId)).sources).toHaveLength(1);
    expect((await plugins.list(owner)).plugins.map((each) => each.sourceId)).toEqual([
      ...[LIST.sourceId, LIST.sourceId],
    ]);
    now += 10 * UNUSED_GRACE_SECONDS;
    await syncs.cleanUp();
    expect((await plugins.list(owner)).plugins).toHaveLength(2);
    expect((await store.everything(owner.workspaceId)).sources).toHaveLength(1);
    expect(made[0]?.title).toBe('notes');
  });

  it('is answered to a link of it from what is stored, or the one plugin of its folder', async () => {
    await listLoaded();
    for (const link of [LIST.repository, `https://github.com/${LIST.repository}.git`]) {
      const answer = await plugins.lookUpLink(owner, link);
      expect(answer).toMatchObject({
        kind: 'found',
        detail: { source: { sourceId: LIST.sourceId, kind: 'list' } },
      });
      if (answer.kind === 'found') expect(answer.detail.plugins).toHaveLength(3);
    }
    const one = await plugins.lookUpLink(owner, `${LIST.repository}/plugins/notes`);
    expect(one).toMatchObject({
      kind: 'found',
      detail: { source: { sourceId: LIST.sourceId }, plugins: [{ name: 'notes' }] },
    });
    if (one.kind === 'found') expect(one.detail.plugins).toHaveLength(1);
    expect(gitHub.askedSince()).toEqual([]);
    expect((await store.everything(owner.workspaceId)).sources).toEqual([]);
  });

  it('is said to be being read, to a link to a folder of it, until it was read', async () => {
    gitHub.repository(LIST.repository, standardFiles(), { id: listKey.repositoryId });
    const link = `${LIST.repository}/plugins/notes`;
    expect(await plugins.lookUpLink(owner, link)).toEqual({
      kind: 'invalid-source',
      problems: [{ path: 'link', message: KEPT_LIST_UNREAD }],
    });
    expect(gitHub.askedSince()).toEqual([]);
    expect((await store.everything(owner.workspaceId)).sources).toEqual([]);
    expect(await plugins.lookUpLink(owner, LIST.repository)).toMatchObject({
      kind: 'found',
      detail: { source: { sourceId: LIST.sourceId, syncedAt: null } },
    });
    await catalog.refresh({ ...listKey, repository: LIST.repository }, ROUND);
    expect(await plugins.lookUpLink(owner, link)).toMatchObject({
      kind: 'found',
      detail: { source: { sourceId: LIST.sourceId }, plugins: [{ name: 'notes' }] },
    });
  });

  it('is never removed, and syncs when an owner or admin asks', async () => {
    await listLoaded();
    expect(await plugins.removeSource(owner, LIST.sourceId)).toEqual({ kind: 'source-not-found' });
    expect(await plugins.syncSource(member, LIST.sourceId)).toEqual({ kind: 'not-allowed' });
    expect(await plugins.syncSource(admin, LIST.sourceId)).toMatchObject({
      kind: 'synced',
      source: { sourceId: LIST.sourceId, syncState: 'ok' },
    });
    gitHub.state.limitedUntil = '2026-12-02T12:00:00.000Z';
    expect(await plugins.syncSource(admin, LIST.sourceId)).toMatchObject({
      kind: 'github-limited',
      resetsAt: '2026-12-02T12:00:00.000Z',
    });
  });
});

describe('how much of a public list is read', () => {
  /** The parts read since the last time this was asked, by the lists' repositories' ids. */
  const partsRead = () =>
    catalogState.parts
      .splice(0)
      .map(({ repositoryId, names }) => ({ repositoryId, names }))
      .sort((a, b) => a.repositoryId - b.repositoryId);
  const linked = async (name: string) => {
    const { repository } = gitHub.repository(name, standardFiles());
    return { repositoryId: repository.id, sourceId: await added(name) };
  };
  const heads = () => KEPT_LISTS.map(({ repositoryId }) => ({ repositoryId, names: [] }));
  const sorted = (parts: Array<{ repositoryId: number; names: string[] | null }>) =>
    parts.sort((a, b) => a.repositoryId - b.repositoryId);

  it('is, for the pages, only the plugins installed from a link, and nothing of one with none', async () => {
    await listLoaded();
    const used = await linked('sprocket/used');
    await linked('sprocket/unused');
    const { installed: made } = await installed(used.sourceId, 'review-kit');
    const names = ['diff-tools', 'review-kit'];
    partsRead();

    await plugins.list(member);
    const ofInstalls = [...heads(), { repositoryId: used.repositoryId, names }];
    expect(partsRead()).toEqual(sorted(ofInstalls));

    await plugins.available(member);
    expect(partsRead()).toEqual(
      sorted([
        ...KEPT_LISTS.map(({ repositoryId }) => ({ repositoryId, names: null })),
        { repositoryId: used.repositoryId, names },
      ]),
    );

    const installId = made.find(({ name }) => name === 'review-kit')?.installId ?? '';
    expect(await plugins.plugin(member, installId)).toMatchObject({
      plugin: { dependencies: [{ name: 'diff-tools', status: 'installed' }] },
    });
    expect(partsRead()).toEqual(sorted(ofInstalls));

    // Asked for, a link is read whole, and no other is.
    expect(await pluginsOf(used.sourceId)).toHaveLength(3);
    expect(partsRead().filter((part) => part.names === null)).toEqual([
      { repositoryId: used.repositoryId, names: null },
    ]);
    expect(await sourceOf(used.sourceId)).toMatchObject({ pluginCount: 3 });
    const { sources } = await plugins.list(member);
    expect(sources.find(({ sourceId }) => sourceId === used.sourceId)).toMatchObject({
      ...{ title: 'sprocket-tools', pluginCount: 3 },
    });
  });

  it('is, as a plugin is opened, that plugin and those it needs, each time it is asked again', async () => {
    catalogState.isLazy = true;
    await listLoaded();
    const { sourceId } = await linked('sprocket/link');
    partsRead();
    for (const id of [sourceId, LIST.sourceId]) {
      expect(await plugins.read(member, id, 'review-kit')).toMatchObject({
        reading: { state: 'ready' },
      });
    }
    const read = partsRead();
    expect(read.every(({ names }) => names !== null && names.length <= 1)).toBe(true);
    // Whole, only where what an install would bring is shown.
    await previewed(sourceId, 'review-kit');
    expect(partsRead().filter(({ names }) => names === null)).toHaveLength(1);
  });
});

describe('a link', () => {
  it('is a source of its own by its repository’s id, whatever has its name now', async () => {
    const first = gitHub.repository(REPOSITORY, standardFiles());
    const old = await added();
    // The repository moved away, and another has its name: the older source still carries it.
    first.repository.name = 'sprocket/moved-away';
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([{ name: 'squatter' }]),
      ...pluginFilesAt('plugins/squatter', 'squatter'),
    });
    const rows = (await store.everything(owner.workspaceId)).sources;
    expect(rows).toMatchObject([{ sourceId: old, repository: REPOSITORY }]);
    const answer = await plugins.lookUpLink(owner, REPOSITORY);
    if (answer.kind !== 'found') throw new Error(answer.kind);
    expect(answer.detail.source.sourceId).not.toBe(old);
    expect(answer.detail.plugins.map((each) => each.name)).toEqual(['squatter']);
    expect((await pluginsOf(old)).map((each) => each.name)).toContain('notes');
    // And the first one, by the name it has now, is the source it was.
    const moved = await plugins.lookUpLink(owner, 'sprocket/moved-away');
    expect(moved).toMatchObject({ kind: 'found', detail: { source: { sourceId: old } } });
  });

  it('is matched to a private source by its id too', async () => {
    const privately = { private: true, coveredBy: INSTALLATION };
    const first = gitHub.repository(REPOSITORY, standardFiles(), privately);
    const old = await added();
    first.repository.name = 'sprocket/moved-away';
    gitHub.repository(
      REPOSITORY,
      { '.claude-plugin/marketplace.json': marketplaceFile([{ name: 'other' }]) },
      privately,
    );
    const answer = await plugins.lookUpLink(owner, REPOSITORY);
    if (answer.kind !== 'found') throw new Error(answer.kind);
    expect(answer.detail.source.sourceId).not.toBe(old);
    expect(answer.detail.plugins.map((each) => each.name)).toEqual(['other']);
    const moved = await plugins.lookUpLink(owner, 'sprocket/moved-away');
    expect(moved).toMatchObject({ kind: 'found', detail: { source: { sourceId: old } } });
  });

  it('to one folder, a ref or the whole repository is each a source, and the default branch is none', async () => {
    const { sha } = gitHub.repository(REPOSITORY, standardFiles());
    const whole = await added();
    expect(await added(REPOSITORY, owner, 'main')).toBe(whole);
    const atCommit = await added(REPOSITORY, owner, sha);
    const folder = await added(`${REPOSITORY}/tree/main/plugins/notes`);
    expect(new Set([whole, atCommit, folder]).size).toBe(3);
    expect(await sourceOf(folder)).toMatchObject({
      ...{ kind: 'link', path: 'plugins/notes', title: `${REPOSITORY}/plugins/notes` },
      plugins: [{ name: 'notes', state: 'ready' }],
    });
    expect(await sourceOf(atCommit)).toMatchObject({ ref: sha });
    expect(await plugins.lookUpLink(owner, `${REPOSITORY}/blob/main/README.md`)).toMatchObject({
      kind: 'invalid-source',
      problems: [{ path: 'link', message: 'Link to the plugin’s folder, not to a file in it.' }],
    });
    // The default branch is the repository's own. One commit may be anyone's.
    const words = `Consola has not checked that this commit is on a branch of ${REPOSITORY}.`;
    expect((await previewed(whole, 'notes')).plugins[0]?.uncheckedCommit).toBeNull();
    expect((await previewed(folder, 'notes')).plugins[0]?.uncheckedCommit).toBeNull();
    expect((await previewed(atCommit, 'notes')).plugins[0]?.uncheckedCommit).toBe(words);
    const { installed: made } = await installed(atCommit, 'notes');
    expect(await plugins.plugin(member, made[0]?.installId ?? '')).toMatchObject({
      plugin: { uncheckedCommit: words, source: 'sprocket-tools' },
    });
  });

  it('shows once a plugin of it is installed, and goes when none is for two hours', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const shown = async () => (await plugins.list(owner)).sources.map((each) => each.sourceId);
    expect(await shown()).not.toContain(id);
    const { installed: made } = await installed(id, 'notes');
    expect(await shown()).toContain(id);
    now += UNUSED_GRACE_SECONDS;
    expect(await syncs.cleanUp()).toBe(0);
    expect(await shown()).toContain(id);

    await plugins.remove(owner, made[0]?.installId ?? '');
    const other = await added(`${REPOSITORY}/plugins/notes`);
    expect(await syncs.cleanUp()).toBe(1);
    expect(await plugins.source(owner, id)).toEqual({ kind: 'source-not-found' });
    now += UNUSED_GRACE_SECONDS - 100;
    // Looked up again, it has its time again.
    expect(await added(`${REPOSITORY}/plugins/notes`)).toBe(other);
    now += UNUSED_GRACE_SECONDS - 100;
    expect(await syncs.cleanUp()).toBe(0);
    now += 200;
    expect(await syncs.cleanUp()).toBe(1);
  });

  it('shows when this workspace looked it up, never when another did', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    await added();
    // The same list, read for another workspace: this one's answer says its own time.
    now += 90 * 60;
    const asked = now;
    const theirs = await added(REPOSITORY, elsewhere);
    const shown = await sourceOf(theirs, elsewhere);
    expect(Date.parse(shown.syncedAt ?? '') / 1000).toBeGreaterThan(asked);
    // Nothing of it is synced each day until something is installed, so no time gives the other away.
    expect(shown.nextSyncAt).toBeNull();
    const notes = approvalOf(await previewed(theirs, 'notes', elsewhere));
    await plugins.install(elsewhere, theirs, 'notes', notes);
    expect((await sourceOf(theirs, elsewhere)).nextSyncAt).not.toBeNull();
  });

  it('is not said to be just checked when its list moved and could not be read', async () => {
    const { push } = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const { syncedAt: before } = await sourceOf(id);
    const lookUp = catalog.lookUp;
    const commit = push({ ...standardFiles(), 'README.md': 'Newer.' });
    // Another workspace had it synced moments ago, say, so GitHub's newer list is not read now.
    const [stored] = await store.everything(owner.workspaceId).then((each) => each.sources);
    const { repositoryId = 0 } = stored ?? {};
    catalog.lookUp = async () => ({
      ...{ kind: 'found', repositoryId, ref: null, path: '', repository: REPOSITORY, name: null },
      ...{ commit, synced: Promise.resolve() },
    });
    now += 100 * 60;
    expect(await added()).toBe(id);
    expect((await sourceOf(id)).syncedAt).toBe(before);
    // A workspace that never had it hears when the stored list was read.
    const theirs = await added(REPOSITORY, elsewhere);
    expect((await sourceOf(theirs, elsewhere)).syncedAt).toBe('2026-12-02T09:00:00.000Z');
    // Looked up all the same, it has its two hours again.
    now += 100 * 60;
    expect(await syncs.cleanUp()).toBe(0);

    catalog.lookUp = lookUp;
    const asked = now;
    await added();
    expect(Date.parse((await sourceOf(id)).syncedAt ?? '') / 1000).toBeGreaterThan(asked);
  });

  it('is used by the catalog’s round once any workspace has a plugin of it installed', async () => {
    const { repository } = gitHub.repository(REPOSITORY, standardFiles());
    gitHub.repository('sprocket/other', standardFiles());
    const id = await added();
    await added(REPOSITORY, elsewhere);
    await added('sprocket/other');
    await installed(id, 'notes');
    await installed(id, 'diff-tools');
    const used = await createPluginCatalogUse(database.db).listingsInUse();
    expect(used).toHaveLength(2);
    expect(
      Object.fromEntries(used.map(({ repository: name, isInstalled }) => [name, isInstalled])),
    ).toEqual({ 'sprocket/other': false, [repository.name]: true });
  });

  it('is answered alike for a private repository and for none, and a limit says when it ends', async () => {
    gitHub.repository('sprocket/secret', standardFiles(), { private: true });
    const asked = async (link: string) => {
      const answer = await plugins.lookUpLink(owner, link);
      return [answer, gitHub.askedSince().length];
    };
    expect(await asked('sprocket/secret')).toEqual(await asked('sprocket/nowhere'));
    expect((await store.everything(owner.workspaceId)).sources).toEqual([]);
    gitHub.state.limitedUntil = '2026-12-02T12:00:00.000Z';
    expect(await plugins.lookUpLink(owner, REPOSITORY)).toMatchObject({
      kind: 'github-limited',
      resetsAt: '2026-12-02T12:00:00.000Z',
    });
    // Too many that led to nothing are the person's own, and no word of GitHub.
    const resetsAt = '2026-12-02T10:00:00.000Z';
    catalog.lookUp = async () => ({ kind: 'too-many-failed', resetsAt });
    expect(await plugins.lookUpLink(owner, REPOSITORY)).toEqual({
      ...{ kind: 'github-limited', resetsAt },
      message: 'Too many links that lead nowhere.',
    });
  });

  it('to a private repository’s folder connects nothing, and says why', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    expect(await plugins.lookUpLink(owner, `${REPOSITORY}/plugins/notes`)).toEqual({
      kind: 'invalid-source',
      problems: [
        {
          path: 'link',
          message:
            'This repository is private. Link to the repository itself: all its plugins join your list.',
        },
      ],
    });
    expect((await store.everything(owner.workspaceId)).sources).toEqual([]);
    expect(gitHub.minted).toHaveLength(gitHub.revoked.length);
  });
});

describe('a plugin installed from a public list, whose newer version is not read', () => {
  it('is said to the workspace that installed it, and to no other', async () => {
    await listLoaded();
    await installed(LIST.sourceId, 'notes');
    const problems = async (caller: typeof owner) =>
      (await plugins.list(caller)).sources.find((each) => each.sourceId === LIST.sourceId)
        ?.problems;
    expect(await problems(owner)).toEqual([]);
    // Its entry changed, and GitHub does not answer for it.
    catalogState.isLazy = true;
    const message =
      'The newest version of notes could not be read yet. What is installed keeps working.';
    expect(await problems(owner)).toEqual([{ path: '', message }]);
    expect((await sourceOf(LIST.sourceId, member)).problems).toEqual([{ path: '', message }]);
    expect(await problems(elsewhere)).toEqual([]);
  });
});

describe('opening a plugin', () => {
  const READY = { kind: 'read', reading: { state: 'ready', problem: null, resumesAt: null } };
  const opened = (name: string, sourceId = LIST.sourceId, caller = member) =>
    plugins.read(caller, sourceId, name);

  it('reads it and what it needs, for any member, and then it can be installed', async () => {
    catalogState.isLazy = true;
    await listLoaded();
    const states = async () => (await pluginsOf(LIST.sourceId, member)).map((each) => each.state);
    expect(await states()).toEqual(['not_read', 'not_read', 'not_read']);
    expect(await plugins.preview(member, LIST.sourceId, 'review-kit')).toEqual({
      kind: 'not-read',
    });
    expect(await opened('review-kit')).toEqual(READY);
    expect(await states()).toEqual(['ready', 'ready', 'not_read']);
    const preview = await previewed(LIST.sourceId, 'review-kit', member);
    expect(preview.plugins.map((each) => each.name)).toEqual(['review-kit', 'diff-tools']);
    expect((await installed(LIST.sourceId, 'review-kit')).missing).toEqual([]);
  });

  it('is not ready while something it needs is not read: nobody installs it short', async () => {
    catalogState.isLazy = true;
    await listLoaded();
    const resumesAt = '2026-12-02T10:00:00.000Z';
    catalogState.answers.set('diff-tools', { state: 'waiting', resumesAt });
    const waiting = { kind: 'read', reading: { state: 'waiting', problem: null, resumesAt } };
    expect(await opened('review-kit')).toEqual(waiting);
    expect(await plugins.preview(owner, LIST.sourceId, 'review-kit')).toEqual({ kind: 'not-read' });
    expect(
      await plugins.install(owner, LIST.sourceId, 'review-kit', { listCommit: '', plugins: {} }),
    ).toEqual({ kind: 'moved' });

    // One that cannot be had is missing, in words, and the rest is.
    catalogState.answers.set('diff-tools', { state: 'refused', problem: 'It is too large.' });
    expect(await opened('review-kit')).toEqual(READY);
  });

  it('says how it stands, and of a private source only to who manages it', async () => {
    await listLoaded();
    catalogState.answers.set('notes', { state: 'failed' });
    expect(await opened('notes')).toMatchObject({ reading: { state: 'failed' } });
    catalogState.answers.set('notes', { state: 'refused', problem: 'It is no plugin.' });
    expect(await opened('notes')).toEqual({
      kind: 'read',
      reading: { state: 'refused', problem: 'It is no plugin.', resumesAt: null },
    });
    expect(await opened('nothing')).toEqual({ kind: 'plugin-not-found' });
    expect(await opened('notes', 'nowhere')).toEqual({ kind: 'source-not-found' });

    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    gitHub.askedSince();
    expect(await opened('notes', id)).toEqual({ kind: 'not-allowed' });
    expect(await opened('review-kit', id, admin)).toEqual(READY);
    // Only its sync reads it.
    await database.db.execute(sql.raw('delete from plugin_entry'));
    expect(await opened('review-kit', id, admin)).toMatchObject({
      reading: { state: 'waiting', resumesAt: expect.any(String) as string },
    });
    expect(gitHub.askedSince()).toEqual([]);
  });

  it('answers that it is reading when that takes long, and starts nothing more then', async () => {
    await listLoaded();
    const asked: string[] = [];
    let goOn = () => {};
    const held = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    plugins = createPlugins({
      ...pluginPorts,
      catalog: {
        ...catalog,
        read: async (key, name, asker) => {
          asked.push(name);
          await held;
          return catalog.read(key, name, asker);
        },
      },
      wait: () => new Promise((resolve) => setTimeout(resolve, 10)),
    });
    expect(await opened('review-kit')).toMatchObject({ reading: { state: 'reading' } });
    goOn();
    await new Promise((resolve) => setTimeout(resolve, 10));
    // What it needs is read when the page asks again.
    expect(asked).toEqual(['review-kit']);
    expect(await opened('review-kit')).toEqual(READY);
    expect(asked).toEqual(['review-kit', 'review-kit', 'diff-tools']);
  });

  it('comes first when its repository was not found public lately, unless it is installed', async () => {
    await listLoaded();
    const shown = await previewed(LIST.sourceId, 'notes');
    const kit = await previewed(LIST.sourceId, 'review-kit');
    catalogState.isStale = true;
    const install = () => plugins.install(owner, LIST.sourceId, 'review-kit', approvalOf(kit));
    expect(await plugins.preview(owner, LIST.sourceId, 'review-kit')).toEqual({ kind: 'not-read' });
    expect(await install()).toEqual({ kind: 'not-read' });
    expect(await written()).toEqual(NOTHING);

    catalogState.isStale = false;
    await plugins.install(owner, LIST.sourceId, 'notes', approvalOf(shown));
    catalogState.isStale = true;
    // The workspace has the very files: another's that does not is not shown them.
    expect(await plugins.preview(owner, LIST.sourceId, 'notes')).toMatchObject({ kind: 'read' });
    expect(await plugins.preview(elsewhere, LIST.sourceId, 'notes')).toEqual({ kind: 'not-read' });
    catalogState.isStale = false;
    expect(await install()).toMatchObject({ kind: 'installed' });
  });

  it('comes before an update whose files are not offered now', async () => {
    const list = await listLoaded();
    const { installed: made } = await installed(LIST.sourceId, 'notes');
    const installId = made[0]?.installId ?? '';
    const moved = list.push({
      ...standardFiles(),
      ...pluginFilesAt('plugins/notes', 'notes', {}, 'Newer.'),
    });
    await catalog.refresh({ ...listKey, repository: LIST.repository }, ROUND);
    catalogState.isStale = true;
    const unoffered = createPlugins({
      ...pluginPorts,
      catalog: {
        ...catalog,
        listings: async (keys) =>
          (await catalog.listings(keys)).map((listing) => ({
            ...listing,
            entries: Object.fromEntries(
              Object.entries(listing.entries).map(([name, entry]) => [
                name,
                entry.state === 'ready' ? { ...entry, isOffered: false } : entry,
              ]),
            ),
          })),
      },
    });
    const { plugins: shown } = await unoffered.list(owner);
    expect(shown[0]?.updateAvailable).toBe(moved);
    expect(await unoffered.previewUpdate(owner, installId)).toEqual({ kind: 'not-read' });
    expect((await unoffered.available(owner)).plugins[0]).toMatchObject({
      ...{ state: 'not_read', commit: null, counts: null },
    });
    catalogState.isStale = false;
    expect(await plugins.previewUpdate(owner, installId)).toMatchObject({ kind: 'read' });
  });
});

describe('private marketplace sync optimizations', () => {
  it('reuses the stored marketplace with zero archive downloads when the commit is unchanged', async () => {
    const repo = gitHub.repository(REPOSITORY, standardFiles(), {
      private: true,
      coveredBy: INSTALLATION,
    });
    const sourceId = await added();
    gitHub.askedSince();

    await refresh(owner, sourceId);
    // Only resolve was called — zero readFolders calls.
    expect(gitHub.askedSince().map((each) => `${each.what} ${each.repository}`)).toEqual([
      `resolve ${REPOSITORY}`,
    ]);
    expect((await pluginsOf(sourceId)).map((each) => each.name)).toEqual([
      'review-kit',
      'diff-tools',
      'notes',
    ]);

    // Pushing a new commit re-reads the manifest and picks up added plugins.
    repo.push({
      ...standardFiles(),
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'review-kit', description: 'Reviews', displayName: 'Review kit' },
        { name: 'diff-tools' },
        { name: 'notes' },
        { name: 'extra' },
      ]),
      ...pluginFilesAt('plugins/extra', 'extra'),
    });
    gitHub.askedSince();
    await refresh(owner, sourceId);
    expect(gitHub.askedSince().some((each) => each.what === 'read')).toBe(true);
    expect((await pluginsOf(sourceId)).map((each) => each.name)).toContain('extra');
  });

  it('downloads 15 private plugins in one readFolders call, flushes in batches, and parses from memory', async () => {
    const pluginNames = Array.from({ length: 15 }, (_, index) => `p${index}`);
    const files: Record<string, string> = {
      '.claude-plugin/marketplace.json': marketplaceFile(pluginNames.map((name) => ({ name }))),
      ...Object.assign({}, ...pluginNames.map((name) => pluginFilesAt(`plugins/${name}`, name))),
    };
    gitHub.repository(REPOSITORY, files, { private: true, coveredBy: INSTALLATION });

    const readFoldersSpy = vi.spyOn(gitHub.reader, 'readFolders');
    const privateFilesSpy = vi.spyOn(store, 'privateFiles');
    const keepContentSpy = vi.spyOn(store, 'keepContent');

    const sourceId = await added();
    // One download for `.claude-plugin` manifest, then ONE single-pass download for all 15 plugins.
    expect(readFoldersSpy).toHaveBeenCalledTimes(2);
    expect(readFoldersSpy.mock.calls[0]?.[2].map((each) => each.path)).toEqual(['.claude-plugin']);
    expect(readFoldersSpy.mock.calls[1]?.[2]).toHaveLength(15);
    // Stored in two batches (10 + 5) without re-downloading.
    expect(keepContentSpy).toHaveBeenCalledTimes(2);
    // Newly downloaded folders were parsed in memory without querying Postgres back.
    expect(privateFilesSpy).not.toHaveBeenCalled();
    expect(await pluginsOf(sourceId)).toHaveLength(15);
  });
});
