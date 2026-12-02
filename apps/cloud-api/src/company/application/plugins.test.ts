import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGitHubStores } from '../adapters/persistence/gitHubStores.js';
import * as gitHubTables from '../adapters/persistence/gitHubTables.js';
import type { OpenDatabase } from '../adapters/persistence/database.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import { createPluginStore } from '../adapters/persistence/plugins.js';
import { pluginFiles, pluginInstalls } from '../adapters/persistence/pluginTables.js';
import { createInstallationStore } from '../adapters/persistence/installationStore.js';
import { callerAs } from './membership.test-helpers.js';
import { createPlugins, installedPluginFiles } from './plugins.js';
import type { PluginPorts } from './plugins.js';
import { commitNamed, fakeGitHub, marketplaceFile, pluginFilesAt } from './plugins.test-helpers.js';
import type { FakeGitHub } from './plugins.test-helpers.js';
import type { PluginApproval, PluginPreview, Plugins } from './pluginViews.js';
import { NOT_FOUND_KEPT_SECONDS } from './publicReads.js';

// The use cases on the real stores, over a fake GitHub that knows which token covers what.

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
/** The ports `plugins` was made on, for a test that makes it again with other limits. */
let pluginPorts: PluginPorts;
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
      'truncate plugin_file, plugin_install, plugin_marketplace, github_installation, github_token_mint',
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
  pluginPorts = {
    store: createPluginStore(database.db),
    reader: gitHub.reader,
    installations: stores.installations,
    github: gitHub.github,
    mints: stores.mints,
    clock: {
      nowSeconds: () => {
        now += 1;
        return now;
      },
    },
    ids: {
      newId: () => {
        ids += 1;
        return `id-${ids}`;
      },
    },
  };
  plugins = createPlugins(pluginPorts);
});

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
  const answer = await plugins.addMarketplace(caller, { repository, ref });
  if (answer.kind !== 'added') throw new Error(`addMarketplace answered ${answer.kind}`);
  return answer.marketplace.marketplaceId;
}

async function previewed(marketplaceId: string, name: string, caller = owner) {
  const answer = await plugins.preview(caller, marketplaceId, name);
  if (answer.kind !== 'read') throw new Error(`preview answered ${JSON.stringify(answer)}`);
  return answer.preview;
}

/** What the person saw, approved whole. */
const approvalOf = (
  preview: Pick<PluginPreview, 'marketplaceCommit' | 'plugins'>,
): PluginApproval => ({
  marketplaceCommit: preview.marketplaceCommit,
  commits: Object.fromEntries(preview.plugins.map((each) => [each.name, each.commit])),
});

async function installed(marketplaceId: string, name: string) {
  const preview = await previewed(marketplaceId, name);
  const answer = await plugins.install(owner, marketplaceId, name, approvalOf(preview));
  if (answer.kind !== 'installed') throw new Error(`install answered ${JSON.stringify(answer)}`);
  return answer;
}

/** Every install the database holds, and how many files. */
async function written() {
  const installs = await database.db.select().from(pluginInstalls);
  const files = await database.db.select().from(pluginFiles);
  return {
    installs: installs.map((each) => `${each.name}@${each.commit}`).sort(),
    files: files.length,
  };
}

const NOTHING = { installs: [], files: 0 };

describe('adding a marketplace', () => {
  it('reads a public repository with no credential', async () => {
    const { sha } = gitHub.repository(REPOSITORY, standardFiles());
    const answer = await plugins.addMarketplace(admin, {
      repository: ' https://github.com/Sprocket/claude-code-marketplace.git ',
    });
    expect(answer).toMatchObject({
      kind: 'added',
      marketplace: {
        repository: REPOSITORY,
        title: 'sprocket-tools',
        visibility: 'public',
        commit: sha,
        pluginCount: 3,
        problems: [],
      },
    });
    expect(gitHub.minted).toEqual([]);
    expect(gitHub.asked.every((each) => each.credential === null)).toBe(true);
  });

  it('refuses a member before anything is read', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    expect(await plugins.addMarketplace(member, { repository: REPOSITORY })).toEqual({
      kind: 'not-allowed',
    });
    expect(gitHub.asked).toEqual([]);
  });

  it('reads a private repository with a read-only token for it alone, then revokes it', async () => {
    const { repository } = gitHub.repository(REPOSITORY, standardFiles(), {
      private: true,
      coveredBy: INSTALLATION,
    });
    gitHub.repository('sprocket/another', {}, { private: true, coveredBy: INSTALLATION });
    const answer = await plugins.addMarketplace(owner, { repository: REPOSITORY });
    expect(answer).toMatchObject({ kind: 'added', marketplace: { visibility: 'private' } });
    expect(gitHub.minted).toEqual([
      {
        installationId: INSTALLATION,
        repositoryIds: [repository.id],
        permissions: { contents: 'read' },
      },
    ]);
    expect(gitHub.revoked).toEqual(['ghs_sprocket_1']);
    const mints = await createGitHubStores(database.db).mints.mintsOf(owner.workspaceId);
    expect(mints.map((mint) => [mint.purpose, mint.repositoryIds])).toEqual([
      ['plugin-read', [repository.id]],
    ]);
  });

  it('finds no private repository the workspace does not cover, as it finds none of no name', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true });
    const uncovered = await plugins.addMarketplace(owner, { repository: REPOSITORY });
    const unknown = await plugins.addMarketplace(owner, { repository: 'sprocket/nowhere' });
    expect(uncovered).toEqual({ kind: 'repository-not-found' });
    expect(unknown).toEqual(uncovered);
    expect(gitHub.minted).toEqual([]);
  });

  it('never uses another workspace’s installation', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    expect(await plugins.addMarketplace(elsewhere, { repository: REPOSITORY })).toEqual({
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
    expect(await plugins.addMarketplace(owner, { repository: REPOSITORY })).toEqual({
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

  it.each(['sprocket', 'sprocket/..', 'https://gitlab.com/sprocket/x', 'a/b/c', ''])(
    'refuses the name %j and asks nothing',
    async (repository) => {
      expect(await plugins.addMarketplace(owner, { repository })).toMatchObject({
        kind: 'invalid-marketplace',
      });
      expect(gitHub.asked).toEqual([]);
    },
  );

  it.each(['..', '-x', 'a b', 'x/../y', 'refs~1', 'x/'])('refuses the ref %j', async (ref) => {
    expect(await plugins.addMarketplace(owner, { repository: REPOSITORY, ref })).toMatchObject({
      kind: 'invalid-marketplace',
      problems: [{ path: 'ref' }],
    });
    expect(gitHub.asked).toEqual([]);
  });

  it('refuses a ref the repository lacks, and a repository with no marketplace', async () => {
    gitHub.repository(REPOSITORY, { 'README.md': 'Nothing here' });
    const none = await plugins.addMarketplace(owner, { repository: REPOSITORY, ref: 'nowhere' });
    expect(none).toMatchObject({ kind: 'invalid-marketplace' });
    const empty = await plugins.addMarketplace(owner, { repository: REPOSITORY });
    expect(empty).toMatchObject({
      kind: 'invalid-marketplace',
      problems: [{ path: '.claude-plugin/marketplace.json' }],
    });
  });

  it('adds a repository once, whatever its letters’ case, and once per workspace', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    await added();
    const again = await plugins.addMarketplace(admin, { repository: REPOSITORY.toUpperCase() });
    expect(again).toEqual({ kind: 'exists' });
    expect(await plugins.addMarketplace(elsewhere, { repository: REPOSITORY })).toMatchObject({
      kind: 'added',
    });
  });

  it('is unavailable, and keeps nothing, when GitHub does not answer', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    gitHub.state.down = true;
    expect(await plugins.addMarketplace(owner, { repository: REPOSITORY })).toEqual({
      kind: 'repository-unavailable',
    });
    expect((await plugins.list(owner)).marketplaces).toEqual([]);
  });
});

describe('a plugin in another repository than the marketplace’s', () => {
  const PRIVATE_WORDS =
    'This plugin is in a private repository of its own. Add that repository as a marketplace to install it.';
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
    gitHub.askedSince();
    const preview = await previewed(id, 'outside');
    expect(preview.plugins).toMatchObject([
      { name: 'outside', repository: 'sprocket/outside', commit: sha, visibility: 'public' },
    ]);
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
    const marketplaceCommit = commitNamed(`${REPOSITORY} 1`);
    const commits = { outside: commitNamed('sprocket/secrets 1') };
    const answer = await plugins.install(owner, id, 'outside', { marketplaceCommit, commits });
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
    const answer = await plugins.refreshMarketplace(owner, id);
    expect(answer).toMatchObject({ kind: 'refreshed' });
    if (answer.kind !== 'refreshed') return;
    expect(answer.marketplace.problems[0]?.message).toContain('`outside`');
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
    const shown = await plugins.marketplace(member, id);
    expect(shown).toMatchObject({ kind: 'found', marketplace: { canManage: false } });
    if (shown.kind === 'found') {
      expect(shown.marketplace.entries.map((each) => each.name)).toEqual([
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

  it('reads no public marketplace gone private with a credential until it is refreshed', async () => {
    const { repository } = gitHub.repository(REPOSITORY, standardFiles(), {
      coveredBy: INSTALLATION,
    });
    const id = await added();
    repository.private = true;
    expect(await plugins.preview(member, id, 'notes')).toEqual({ kind: 'repository-not-found' });
    expect(await plugins.preview(owner, id, 'notes')).toEqual({ kind: 'repository-not-found' });
    expect(gitHub.minted).toEqual([]);
    expect(await plugins.refreshMarketplace(owner, id)).toMatchObject({
      kind: 'refreshed',
      marketplace: { visibility: 'private' },
    });
    expect(await plugins.preview(member, id, 'notes')).toEqual({ kind: 'not-allowed' });
  });
});

describe('a member', () => {
  // Each of these needs an owner or admin, and is refused before anything is read: no call reaches
  // GitHub, and no token is made.
  it.each([
    [
      'adds a marketplace',
      () => plugins.addMarketplace(member, { repository: 'sprocket/another-marketplace' }),
    ],
    ['refreshes one', (id: string) => plugins.refreshMarketplace(member, id)],
    ['removes one', (id: string) => plugins.removeMarketplace(member, id)],
    [
      'previews a plugin of a private one',
      (id: string) => plugins.preview(member, id, 'review-kit'),
    ],
    [
      'installs a plugin',
      (id: string) =>
        plugins.install(member, id, 'review-kit', {
          marketplaceCommit: commitNamed(`${REPOSITORY} 1`),
          commits: { 'review-kit': commitNamed(`${REPOSITORY} 1`) },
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
          marketplaceCommit: commitNamed(`${REPOSITORY} 1`),
          commits: { notes: commitNamed(`${REPOSITORY} 1`) },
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
  it('is opened once for a preview, however many plugins it reads, and its token revoked', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    const minted = gitHub.minted.length;
    const preview = await previewed(id, 'review-kit');
    expect(preview.plugins.map((each) => [each.name, each.visibility])).toEqual([
      ['review-kit', 'private'],
      ['diff-tools', 'private'],
    ]);
    expect(gitHub.minted).toHaveLength(minted + 1);
    expect(gitHub.revoked).toHaveLength(gitHub.minted.length);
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
    gitHub.askedSince();
    const preview = await previewed(id, 'review-kit');
    expect(preview.plugins.map((each) => each.commit)).toEqual([first, first]);
    const asked = gitHub.askedSince();
    expect(asked.filter((each) => each.what === 'resolve' && each.ref === 'next')).toHaveLength(1);
    expect(asked.every((each) => each.credential === market.repository.id)).toBe(true);
    await plugins.install(owner, id, 'review-kit', approvalOf(preview));

    const moved = market.push(next('Better.'), 'next');
    const refreshed = await plugins.refreshMarketplace(owner, id);
    expect(refreshed).toMatchObject({ kind: 'refreshed', marketplace: { problems: [] } });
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
    const shown = await plugins.marketplace(member, id);
    if (shown.kind !== 'found') throw new Error('The marketplace was not found.');
    const [entry] = shown.marketplace.entries;
    expect(entry && Object.keys(entry)).not.toContain('manifest');
    expect(entry?.homepage).toBeUndefined();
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

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

describe('a read with no credential', () => {
  it('is kept, and serves the next request, another workspace’s included', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    await previewed(id, 'notes');
    gitHub.askedSince();
    await previewed(id, 'notes', member);
    expect(gitHub.askedSince()).toEqual([]);
    const theirs = await added(REPOSITORY, elsewhere);
    // Which commit the default branch names is asked again; what it holds is not.
    expect(gitHub.askedSince().map((each) => each.what)).toEqual(['resolve']);
    await previewed(theirs, 'notes', elsewhere);
    expect(gitHub.askedSince()).toEqual([]);
  });

  it('is never what a read with a token gets, nor kept from one', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    gitHub.askedSince();
    await previewed(id, 'notes');
    await previewed(id, 'notes');
    const reads = gitHub.askedSince().filter((each) => each.what === 'read');
    expect(reads).toHaveLength(2);
    expect(reads.every((each) => each.credential !== null)).toBe(true);
  });

  it('keeps a refusal for a while, then asks again', async () => {
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'outside', source: { source: 'github', repo: 'sprocket/secrets' } },
      ]),
    });
    gitHub.repository('sprocket/secrets', pluginFilesAt('', 'outside'), { private: true });
    const id = await added();
    gitHub.askedSince();
    expect(await plugins.preview(member, id, 'outside')).toMatchObject({ kind: 'invalid-plugin' });
    expect(gitHub.askedSince()).toHaveLength(1);
    expect(await plugins.preview(member, id, 'outside')).toMatchObject({ kind: 'invalid-plugin' });
    expect(gitHub.askedSince()).toEqual([]);
    now += NOT_FOUND_KEPT_SECONDS;
    await plugins.preview(member, id, 'outside');
    expect(gitHub.askedSince()).toHaveLength(1);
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
    await plugins.refreshMarketplace(owner, id);
    outside.push(pluginFilesAt('', 'outside', {}, 'Not read yet.'));
    gitHub.askedSince();
    const update = await plugins.previewUpdate(member, made[0]?.installId ?? '');
    expect(update).toMatchObject({ kind: 'read', preview: { to: found } });
    expect(gitHub.askedSince().filter((each) => each.what === 'resolve')).toEqual([]);
    // One it never found is asked once.
    expect((await previewed(id, 'outside')).plugins[0]?.commit).toBe(found);
  });

  it('of the marketplace’s own repository, at its own ref, is read at its commit', async () => {
    const { sha } = gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'notes', source: { source: 'github', repo: REPOSITORY, path: 'plugins/notes' } },
      ]),
      ...pluginFilesAt('plugins/notes', 'notes'),
    });
    const id = await added();
    gitHub.askedSince();
    expect((await previewed(id, 'notes')).plugins[0]?.commit).toBe(sha);
    expect(gitHub.askedSince().map((each) => each.what)).toEqual(['read']);
  });
});

describe('GitHub’s rate limit', () => {
  it('is said with when it resets, and nothing is asked of GitHub until then', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const resetsAt = iso(now + 600);
    gitHub.state.limitedUntil = resetsAt;
    gitHub.askedSince();
    const limited = { kind: 'rate-limited', resetsAt, by: 'github' };
    expect(await plugins.preview(member, id, 'notes')).toEqual(limited);
    expect(gitHub.askedSince()).toHaveLength(1);
    expect(await plugins.preview(owner, id, 'review-kit')).toEqual(limited);
    expect(await plugins.refreshMarketplace(owner, id)).toEqual(limited);
    expect(gitHub.askedSince()).toEqual([]);
    gitHub.state.limitedUntil = null;
    now += 600;
    expect(await plugins.preview(member, id, 'notes')).toMatchObject({ kind: 'read' });
  });

  it('stops no read with a token', async () => {
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    gitHub.state.limitedUntil = iso(now + 600);
    expect(await plugins.preview(owner, id, 'notes')).toMatchObject({ kind: 'read' });
  });
});

describe('a workspace’s members', () => {
  it('make so many reads with no credential a minute; owners and admins any', async () => {
    let frozen = now;
    plugins = createPlugins({
      ...pluginPorts,
      clock: { nowSeconds: () => frozen },
      publicReadLimits: { memberReadsPerMinute: 2 },
    });
    gitHub.repository(REPOSITORY, {
      ...standardFiles(),
      ...pluginFilesAt('plugins/extra', 'extra'),
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'review-kit' },
        { name: 'diff-tools' },
        { name: 'notes' },
        { name: 'extra' },
      ]),
    });
    const id = await added();
    await previewed(id, 'notes', member);
    await previewed(id, 'extra', member);
    gitHub.askedSince();
    expect(await plugins.preview(member, id, 'diff-tools')).toEqual({
      kind: 'rate-limited',
      resetsAt: iso(frozen + 60),
      by: 'workspace',
    });
    expect(gitHub.askedSince()).toEqual([]);
    // What was kept costs nothing; an admin is not counted.
    expect(await plugins.preview(member, id, 'notes')).toMatchObject({ kind: 'read' });
    expect(await plugins.preview(admin, id, 'diff-tools')).toMatchObject({ kind: 'read' });
    frozen += 60;
    expect(await plugins.preview(member, id, 'review-kit')).toMatchObject({ kind: 'read' });
  });
});

describe('a marketplace whose repository’s name is another’s now', () => {
  it('is not refreshed from the other, nor read with its token', async () => {
    const first = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    first.repository.name = 'sprocket/moved-away';
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([{ name: 'squatter' }]),
    });
    expect(await plugins.refreshMarketplace(owner, id)).toEqual({ kind: 'repository-not-found' });
    const shown = await plugins.marketplace(owner, id);
    expect(shown).toMatchObject({ marketplace: { commit: first.sha, pluginCount: 3 } });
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
    expect(await plugins.refreshMarketplace(owner, id)).toMatchObject({
      kind: 'refreshed',
      marketplace: { repository: 'sprocket/renamed-marketplace' },
    });
  });
});

describe('a preview', () => {
  it('names every plugin an install would bring, in order, with its commit and what it brings', async () => {
    const { sha } = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const preview = await previewed(id, 'review-kit');
    expect(preview).toMatchObject({
      marketplaceId: id,
      marketplace: 'sprocket-tools',
      marketplaceCommit: sha,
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

  it('resolves one ref once, for every plugin of it', async () => {
    const at = (path: string) => ({
      source: 'git-subdir',
      url: 'sprocket/many',
      path,
      ref: 'next',
    });
    gitHub.repository(REPOSITORY, {
      '.claude-plugin/marketplace.json': marketplaceFile([
        { name: 'review-kit', source: at('a') },
        { name: 'diff-tools', source: at('b') },
      ]),
    });
    const many = gitHub.repository('sprocket/many', {});
    const pushed = many.push(
      {
        ...pluginFilesAt('a', 'review-kit', { dependencies: ['diff-tools'] }),
        ...pluginFilesAt('b', 'diff-tools'),
      },
      'next',
    );
    const id = await added();
    gitHub.askedSince();
    const preview = await previewed(id, 'review-kit');
    expect(preview.plugins.map((each) => each.commit)).toEqual([pushed, pushed]);
    expect(gitHub.askedSince().filter((each) => each.what === 'resolve')).toHaveLength(1);
  });

  it('finds no marketplace or plugin that is not there, another workspace’s included', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    expect(await plugins.preview(owner, id, 'nowhere')).toEqual({ kind: 'plugin-not-found' });
    expect(await plugins.preview(elsewhere, id, 'notes')).toEqual({
      kind: 'marketplace-not-found',
    });
    expect(await plugins.marketplace(elsewhere, id)).toEqual({ kind: 'marketplace-not-found' });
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
    expect(await written()).toEqual({
      installs: [`diff-tools@${sha}`, `review-kit@${sha}`],
      files: 4,
    });
    const view = await plugins.list(member);
    // A plugin is shown by its display name, and kept by the name its entry lists it under.
    expect(view.plugins.map((each) => [each.name, each.title])).toEqual([
      ['diff-tools', 'diff-tools'],
      ['review-kit', 'Review kit'],
    ]);
    expect(view.components.skills.map((row) => [row.plugin, row.marketplace, row.name])).toEqual([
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

  describe('writes nothing when what it would bring is not exactly what was approved:', () => {
    const cases: Array<[string, (approved: PluginApproval) => PluginApproval]> = [
      [
        'a dependency is not named',
        ({ commits: { 'diff-tools': _left, ...commits }, ...rest }) => ({ ...rest, commits }),
      ],
      [
        'the plugin itself is not named',
        ({ commits: { 'review-kit': _left, ...commits }, ...rest }) => ({ ...rest, commits }),
      ],
      [
        'one more is named',
        ({ commits, ...rest }) => ({
          ...rest,
          commits: { ...commits, notes: commits['review-kit'] ?? '' },
        }),
      ],
      [
        'a dependency is at another commit',
        ({ commits, ...rest }) => ({
          ...rest,
          commits: { ...commits, 'diff-tools': commitNamed('another') },
        }),
      ],
      [
        'the plugin is at another commit',
        ({ commits, ...rest }) => ({
          ...rest,
          commits: { ...commits, 'review-kit': commitNamed('another') },
        }),
      ],
      [
        'a commit is no commit',
        ({ commits, ...rest }) => ({ ...rest, commits: { ...commits, 'diff-tools': 'main' } }),
      ],
      [
        'it is of another reading of the marketplace',
        (approved) => ({ ...approved, marketplaceCommit: commitNamed('another') }),
      ],
      [
        'a name an object has of its own is named',
        ({ commits, ...rest }) => ({ ...rest, commits: { ...commits, constructor: 'x' } }),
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
    await plugins.refreshMarketplace(admin, id);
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
    await plugins.refreshMarketplace(admin, id);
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
    const approved = { ...approvalOf(preview), commits: { outside: other } };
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
    expect(Object.keys(approved.commits)).toEqual(['review-kit']);
    outside.repository.private = false;
    // A repository anyone could not read is taken as not there for a while.
    expect(await plugins.install(owner, id, 'review-kit', approved)).toMatchObject({
      kind: 'installed',
    });
    await plugins.remove(owner, (await plugins.list(owner)).plugins[0]?.installId ?? '');
    now += NOT_FOUND_KEPT_SECONDS;
    expect(await plugins.install(owner, id, 'review-kit', approved)).toEqual({ kind: 'moved' });
    expect(await written()).toEqual(NOTHING);
  });

  it('writes nothing when one it needs was installed since', async () => {
    const { sha } = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const approved = approvalOf(await previewed(id, 'review-kit'));
    await installed(id, 'diff-tools');
    expect(await plugins.install(owner, id, 'review-kit', approved)).toEqual({ kind: 'moved' });
    expect((await written()).installs).toEqual([`diff-tools@${sha}`]);
  });

  it('is unavailable, and writes nothing, when GitHub does not answer for one it needs', async () => {
    // Private: a read with a token is never kept, so the install asks GitHub again.
    gitHub.repository(REPOSITORY, standardFiles(), { private: true, coveredBy: INSTALLATION });
    const id = await added();
    const approved = approvalOf(await previewed(id, 'review-kit'));
    gitHub.state.down = true;
    expect(await plugins.install(owner, id, 'review-kit', approved)).toEqual({
      kind: 'repository-unavailable',
    });
    expect(await written()).toEqual(NOTHING);
  });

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
    expect(await plugins.preview(owner, id, 'hollow')).toMatchObject({
      kind: 'invalid-plugin',
      problems: [{ path: 'plugins/hollow' }],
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
    await plugins.refreshMarketplace(owner, id);
    // The marketplace moved, and this plugin’s folder did not.
    expect(await available()).toBeNull();
    const moved = market.push(nextFiles(pluginFilesAt('plugins/notes', 'notes', {}, 'Better.')));
    await plugins.refreshMarketplace(owner, id);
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
    await plugins.refreshMarketplace(owner, id);
    expect(await available()).toBeNull();
    const moved = outside.push(pluginFilesAt('kit', 'outside', {}, 'Better.'));
    await plugins.refreshMarketplace(owner, id);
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
    await plugins.refreshMarketplace(owner, id);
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
    });
    expect(preview.plugins.map((each) => [each.name, each.commit])).toEqual([['notes', to]]);
  });

  it('replaces the plugin’s files with those approved', async () => {
    const { market, id, installId } = await installedOne('notes');
    const to = market.push(
      nextFiles({
        'plugins/notes/.claude-plugin/plugin.json': JSON.stringify({ name: 'notes', version: '2' }),
        'plugins/notes/skills/notes/SKILL.md': '---\nname: notes\ndescription: Two\n---\nTwo.',
      }),
    );
    await plugins.refreshMarketplace(owner, id);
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
    expect(await written()).toEqual({ installs: [`notes@${to}`], files: 2 });
  });

  it('adds a plugin it newly needs only when that was approved too', async () => {
    const { market, id, installId } = await installedOne('notes');
    const to = market.push(
      nextFiles(pluginFilesAt('plugins/notes', 'notes', { dependencies: ['diff-tools'] })),
    );
    await plugins.refreshMarketplace(owner, id);
    const before = await written();
    const preview = await previewedUpdate(installId);
    expect(preview.plugins.map((each) => [each.name, each.neededBy])).toEqual([
      ['notes', null],
      ['diff-tools', 'notes'],
    ]);
    const approved = approvalOf(preview);
    const { 'diff-tools': _left, ...commits } = approved.commits;
    expect(await plugins.update(owner, installId, { ...approved, commits })).toEqual({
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
    await plugins.refreshMarketplace(owner, id);
    const before = await written();
    const approved = approvalOf(await previewedUpdate(installId));
    const other = { ...approved, commits: { notes: commitNamed('another') } };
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
    await plugins.refreshMarketplace(owner, id);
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
    expect(await plugins.refreshMarketplace(owner, id)).toEqual({ kind: 'repository-unavailable' });
    gitHub.state.down = false;
    market.push({ '.claude-plugin/marketplace.json': '{' });
    expect(await plugins.refreshMarketplace(owner, id)).toMatchObject({
      kind: 'invalid-marketplace',
    });
    expect(await plugins.marketplace(owner, id)).toMatchObject({
      marketplace: { commit: market.sha, pluginCount: 3 },
    });
    expect(await plugins.refreshMarketplace(member, id)).toEqual({ kind: 'not-allowed' });
    expect(await plugins.refreshMarketplace(elsewhere, id)).toEqual({
      kind: 'marketplace-not-found',
    });
  });
});

describe('removing', () => {
  it('keeps a plugin others need, naming them, and a marketplace with plugins', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const { installed: made } = await installed(id, 'review-kit');
    const [review, diff] = made.map((each) => each.installId);
    expect(await plugins.remove(member, review ?? '')).toEqual({ kind: 'not-allowed' });
    expect(await plugins.remove(owner, diff ?? '')).toEqual({
      kind: 'needed',
      plugins: [{ installId: review, title: 'Review kit' }],
    });
    expect(await plugins.removeMarketplace(owner, id)).toMatchObject({
      kind: 'in-use',
      plugins: [{ title: 'diff-tools' }, { title: 'Review kit' }],
    });
    expect(await plugins.remove(elsewhere, review ?? '')).toEqual({ kind: 'plugin-not-found' });
    expect(await plugins.remove(owner, review ?? '')).toEqual({ kind: 'removed' });
    expect(await plugins.remove(owner, diff ?? '')).toEqual({ kind: 'removed' });
    expect(await written()).toEqual(NOTHING);
    expect(await plugins.removeMarketplace(member, id)).toEqual({ kind: 'not-allowed' });
    expect(await plugins.removeMarketplace(elsewhere, id)).toEqual({
      kind: 'marketplace-not-found',
    });
    expect(await plugins.removeMarketplace(owner, id)).toEqual({ kind: 'removed' });
  });
});

describe('what the workspace sees', () => {
  it('suggests the marketplaces it has not added, Consola’s own first', async () => {
    const view = await plugins.list(member);
    expect(view).toMatchObject({ canManage: false, gitHub: 'connected', plugins: [] });
    expect(view.suggested.map((each) => each.repository)).toEqual([
      'ConsolaDev/consola-plugins-marketplace',
      'anthropics/claude-plugins-official',
    ]);
    expect((await plugins.list(elsewhere)).gitHub).toBe('not_connected');
  });

  it('asks GitHub nothing on a page’s load', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    const { installed: made } = await installed(id, 'review-kit');
    gitHub.askedSince();
    await plugins.list(owner);
    await plugins.marketplace(owner, id);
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
        marketplace: 'sprocket-tools',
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

describe('installedPluginFiles', () => {
  it('hands out each installed plugin with its files, of one workspace alone', async () => {
    const { sha } = gitHub.repository(REPOSITORY, standardFiles());
    const id = await added();
    await installed(id, 'review-kit');
    const store = createPluginStore(database.db);
    const handed = await installedPluginFiles({ store }, owner.workspaceId);
    expect(handed.map((each) => [each.name, each.marketplace, each.commit])).toEqual([
      ['diff-tools', 'sprocket-tools', sha],
      ['review-kit', 'sprocket-tools', sha],
    ]);
    expect(handed[0]?.files.texts.map((file) => file.path)).toEqual([
      '.claude-plugin/plugin.json',
      'skills/diff-tools/SKILL.md',
    ]);
    expect(handed[0]?.plugin.skills[0]?.name).toBe('diff-tools');
    expect(await installedPluginFiles({ store }, elsewhere.workspaceId)).toEqual([]);
  });

  it('keeps a file that is not text by its path alone', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    await installed(await added(), 'notes');
    const [row] = await database.db.select().from(pluginInstalls);
    await database.db
      .insert(pluginFiles)
      .values({ workspaceId: 'acme', installId: row?.installId ?? '', path: 'logo.png' });
    const store = createPluginStore(database.db);
    const [handed] = await installedPluginFiles({ store }, 'acme');
    expect(handed?.files.binaries).toEqual(['logo.png']);
    await database.db.delete(pluginInstalls).where(eq(pluginInstalls.name, 'notes'));
    expect(await written()).toEqual(NOTHING);
  });
});
