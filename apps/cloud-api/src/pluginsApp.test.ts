import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { archiveOf } from './company/adapters/github/archive.test-helpers.js';
import { ROUTES } from './compose.js';
import { startApi } from './testing/harness.js';
import type { Harness, Member } from './testing/harness.js';

// Agent plugins' routes on the app as `main.ts` composes it (`startApi`, through `composeApi`),
// with GitHub behind `fetch`: its API and its archives, read by the real repository reader, and kept
// by the real public plugin catalog. This server has no GitHub App, so no token can be made: a
// private repository is never read.

let harness: Harness;

afterEach(async () => {
  vi.restoreAllMocks();
  await harness.close();
});

const REPOSITORY = 'sprocket/claude-code-marketplace';
/** Text a plugin holds that no answer but a plugin's own texts, and no log line, may carry. */
const SKILL_MARK = 'sprocket-skill-text-4b1d';
/** An entry's own field, which no answer carries: only what Consola read of it. */
const MANIFEST_MARK = 'sprocket-entry-field-77c2';

const commitNamed = (word: string): string => createHash('sha1').update(word).digest('hex');

type FakeRepository = {
  id: number;
  name: string;
  private: boolean;
  branches: Record<string, string>;
  commits: Record<string, Record<string, string>>;
};

/**
 * GitHub's API and archive host over `fetch`, for repositories anyone can read: a private one is
 * not there for a call with no token, as GitHub answers it. Any other address fails the test.
 */
function gitHubOverFetch() {
  const repositories: FakeRepository[] = [];
  const asked: string[] = [];
  /** `limitedUntil`: GitHub's rate limit for calls with no token, until then, in seconds. */
  const state: { down: boolean; limitedUntil: number | null } = { down: false, limitedUntil: null };
  const find = (name: string, withToken: boolean) =>
    repositories.find(
      (each) => each.name.toLowerCase() === name.toLowerCase() && (!each.private || withToken),
    );
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    asked.push(url);
    const withToken = new Headers(init?.headers).has('authorization');
    if (state.down) return new Response('', { status: 502 });
    if (state.limitedUntil !== null && !withToken) {
      return new Response('{"message":"API rate limit exceeded"}', {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(state.limitedUntil) },
      });
    }
    const { origin, pathname } = new URL(url);
    if (origin === 'https://api.github.com') {
      const commit = /^\/repos\/([^/]+\/[^/]+)\/commits\/([^/]+)$/.exec(pathname);
      if (commit) {
        const found = find(commit[1] ?? '', withToken);
        const ref = decodeURIComponent(commit[2] ?? '');
        const sha = found?.branches[ref] ?? (found?.commits[ref] ? ref : undefined);
        if (!found) return new Response('{}', { status: 404 });
        return sha === undefined ? new Response('{}', { status: 422 }) : new Response(sha);
      }
      const about = /^\/repos\/([^/]+\/[^/]+)$/.exec(pathname);
      const found = about ? find(about[1] ?? '', withToken) : undefined;
      if (about && !found) return new Response('{}', { status: 404 });
      if (found) {
        return Response.json({
          id: found.id,
          full_name: found.name,
          private: found.private,
          default_branch: 'main',
        });
      }
    }
    if (origin === 'https://codeload.github.com') {
      const archive = /^\/([^/]+\/[^/]+)\/tar\.gz\/([0-9a-f]{40})$/.exec(pathname);
      const sha = archive?.[2] ?? '';
      const files = archive ? find(archive[1] ?? '', withToken)?.commits[sha] : undefined;
      if (files) return new Response(new Uint8Array(archiveOf(sha, files)));
      if (archive) return new Response('', { status: 404 });
    }
    throw new Error(`Nothing but GitHub's API and archives is asked for: ${url}`);
  });
  return {
    asked,
    state,
    repository(
      name: string,
      files: Record<string, string>,
    ): FakeRepository & { push: typeof push } {
      const sha = commitNamed(`${name} 1`);
      const made: FakeRepository = {
        id: 4200 + repositories.length,
        name,
        private: false,
        branches: { main: sha },
        commits: { [sha]: files },
      };
      repositories.push(made);
      function push(next: Record<string, string>): string {
        const pushed = commitNamed(`${name} ${Object.keys(made.commits).length + 1}`);
        made.commits[pushed] = next;
        made.branches.main = pushed;
        return pushed;
      }
      return Object.assign(made, { push });
    },
  };
}

/** Every line logged from now on, as one text, with each argument printed in full. */
function logged() {
  const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
  return () =>
    spies
      .flatMap((spy) => spy.mock.calls)
      .map((args) => args.map((arg) => inspect(arg, { depth: 10 })).join(' '))
      .join('\n');
}

type ContractResponse = {
  content: { 'application/json': { schema: { safeParse(value: unknown): { error?: unknown } } } };
};

/** Every body answered, as text, so a test can search them. */
let answered: string[] = [];

/** A route's answer, checked against the contract's schema for its status. */
async function answerOf(method: string, path: string, response: Response) {
  const text = response.status === 204 ? '' : await response.text();
  answered.push(text);
  const body: unknown = text === '' ? null : JSON.parse(text);
  const route = ROUTES.find((r) => r.method === method.toLowerCase() && r.path === path);
  expect(route, `${method} ${path} is in the contract`).toBeDefined();
  const responses = (route?.responses ?? {}) as Record<number, ContractResponse | undefined>;
  const declared = responses[response.status];
  expect(declared, `${method} ${path} declares ${response.status}`).toBeDefined();
  if (body !== null) {
    const parsed = declared?.content['application/json'].schema.safeParse(body);
    expect(parsed?.error, `${method} ${path} ${response.status} matches`).toBeUndefined();
  }
  // The validator's own 400 (a body of the wrong shape) is the front door's.
  if ((body as { error?: string } | null)?.error !== 'invalid_request') {
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  // `any`: the tests read bodies by their fields.
  return { status: response.status, body: body as any };
}

const PLUGINS = '/api/plugins';
const AVAILABLE = '/api/plugins/available';
const PLUGIN = '/api/plugins/{installId}';
const UPDATE = '/api/plugins/{installId}/update';
const MARKETPLACES = '/api/plugin-marketplaces';
const MARKETPLACE = '/api/plugin-marketplaces/{marketplaceId}';
const REFRESH = '/api/plugin-marketplaces/{marketplaceId}/refresh';
const PREVIEW = '/api/plugin-marketplaces/{marketplaceId}/plugins/{name}';
const INSTALL = '/api/plugin-marketplaces/{marketplaceId}/plugins/{name}/install';

const filled = (route: string, values: Record<string, string>) =>
  route.replaceAll(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(values[key] ?? ''));

async function ask(
  method: 'GET' | 'POST' | 'DELETE',
  route: string,
  values: Record<string, string>,
  who: Member,
  body?: unknown,
) {
  const response = await harness.app.request(filled(route, values), {
    method,
    headers: who.headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return answerOf(method, route, response);
}

const marketplaceFile = (plugins: ReadonlyArray<Record<string, unknown> & { name: string }>) =>
  JSON.stringify({
    name: 'sprocket-tools',
    description: 'Plugins of Sprocket.',
    owner: { name: 'Sprocket' },
    plugins: plugins.map((plugin) => ({ source: `./plugins/${plugin.name}`, ...plugin })),
  });

const pluginAt = (
  name: string,
  manifest: Record<string, unknown> = {},
  skill = `Use ${name}.`,
) => ({
  [`plugins/${name}/.claude-plugin/plugin.json`]: JSON.stringify({
    name,
    description: `The ${name} plugin.`,
    ...manifest,
  }),
  [`plugins/${name}/skills/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: Use ${name}.\n---\n${skill}\n`,
});

const standardFiles = (skill = `Review with care. ${SKILL_MARK}`) => ({
  '.claude-plugin/marketplace.json': marketplaceFile([
    { name: 'review-kit', displayName: 'Review kit', 'x-sprocket': MANIFEST_MARK },
    { name: 'diff-tools' },
  ]),
  ...pluginAt('review-kit', { dependencies: ['diff-tools'] }, skill),
  ...pluginAt('diff-tools'),
});

let gitHub: ReturnType<typeof gitHubOverFetch>;
let owner: Member;
let member: Member;

beforeEach(async () => {
  answered = [];
  harness = await startApi();
  owner = await harness.member('owner');
  member = await harness.member('member', { workspace: owner.workspaceId });
  gitHub = gitHubOverFetch();
});

async function addMarketplace(who = owner) {
  return ask('POST', MARKETPLACES, {}, who, { repository: REPOSITORY });
}

/** Every public marketplace's last sync, as long ago as a Refresh waits for. */
const tenMinutesLater = () =>
  harness.db.catalog.execute(
    sql`update public_plugin_listing set sync_started_at = sync_started_at - interval '11 minutes'`,
  );

/** The preview's approval, whole: the marketplace's commit and every plugin's. */
const approvalOf = (preview: {
  marketplaceCommit: string;
  plugins: Array<{ name: string; commit: string; carried: { digest: string } }>;
}) => ({
  marketplaceCommit: preview.marketplaceCommit,
  plugins: Object.fromEntries(
    preview.plugins.map(({ name, commit, carried }) => [name, { commit, digest: carried.digest }]),
  ),
});

describe('a marketplace, and installing from it', () => {
  it('adds, previews, installs and shows plugins, every answer as the contract says', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles());
    const lines = logged();

    const view = await ask('GET', PLUGINS, {}, member);
    expect(view).toMatchObject({
      status: 200,
      body: { canManage: false, gitHub: 'not_configured', marketplaces: [], plugins: [] },
    });
    expect(view.body.suggested.map((each: { repository: string }) => each.repository)).toEqual([
      'ConsolaDev/consola-plugins-marketplace',
      'anthropics/claude-plugins-official',
    ]);

    const added = await addMarketplace();
    expect(added).toMatchObject({
      status: 201,
      body: {
        repository: REPOSITORY,
        visibility: 'public',
        commit: market.branches.main,
        syncState: 'ok',
        syncedCommit: market.branches.main,
        syncProblem: null,
      },
    });
    const marketplaceId: string = added.body.marketplaceId;
    expect(await addMarketplace()).toMatchObject({
      status: 409,
      body: { error: 'marketplace_exists' },
    });

    const detail = await ask('GET', MARKETPLACE, { marketplaceId }, member);
    expect(detail.status).toBe(200);
    expect(detail.body.entries).toMatchObject([
      { name: 'review-kit', state: 'ready', commit: market.branches.main, problem: null },
      { name: 'diff-tools', state: 'ready', commit: market.branches.main, problem: null },
    ]);

    // From here on, everything is read from what the sync stored.
    const askedSoFar = gitHub.asked.length;
    const preview = await ask('GET', PREVIEW, { marketplaceId, name: 'review-kit' }, member);
    expect(preview.status).toBe(200);
    expect(preview.body.plugins.map((each: { name: string }) => each.name)).toEqual([
      'review-kit',
      'diff-tools',
    ]);
    expect(preview.body.plugins[0].skills[0].text).toContain(SKILL_MARK);

    const approval = approvalOf(preview.body);
    const moved = { ...approval, plugins: { 'review-kit': approval.plugins['review-kit'] } };
    expect(
      await ask('POST', INSTALL, { marketplaceId, name: 'review-kit' }, owner, moved),
    ).toMatchObject({ status: 409, body: { error: 'plugin_moved' } });
    const installed = await ask(
      'POST',
      INSTALL,
      { marketplaceId, name: 'review-kit' },
      owner,
      approval,
    );
    expect(installed).toMatchObject({ status: 201, body: { missing: [] } });
    expect(installed.body.installed.map((each: { name: string }) => each.name)).toEqual([
      'review-kit',
      'diff-tools',
    ]);
    expect(
      await ask('POST', INSTALL, { marketplaceId, name: 'review-kit' }, owner, approval),
    ).toMatchObject({ status: 409, body: { error: 'already_installed' } });

    const after = await ask('GET', PLUGINS, {}, member);
    expect(after.body.plugins.map((each: { title: string }) => each.title)).toEqual([
      'diff-tools',
      'Review kit',
    ]);
    expect(after.body.components.skills).toHaveLength(2);
    const reviewKit: string = installed.body.installed[0].installId;
    const shown = await ask('GET', PLUGIN, { installId: reviewKit }, member);
    expect(shown).toMatchObject({ status: 200, body: { name: 'review-kit', canManage: false } });
    expect(shown.body.skills[0].text).toContain(SKILL_MARK);

    expect(gitHub.asked).toHaveLength(askedSoFar);

    // What the author wrote beside an entry is never answered; a plugin's text, only as its own.
    expect(answered.join('\n')).not.toContain(MANIFEST_MARK);
    expect(lines()).not.toContain(SKILL_MARK);
    expect(lines()).not.toContain(MANIFEST_MARK);
  });

  it('updates a plugin to what a refresh found, at the commit approved', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles());
    const marketplaceId: string = (await addMarketplace()).body.marketplaceId;
    const preview = await ask('GET', PREVIEW, { marketplaceId, name: 'diff-tools' }, owner);
    const installed = await ask(
      'POST',
      INSTALL,
      { marketplaceId, name: 'diff-tools' },
      owner,
      approvalOf(preview.body),
    );
    const installId: string = installed.body.installed[0].installId;
    const to = market.push({
      ...standardFiles(),
      ...pluginAt('diff-tools', {}, 'Diff better.'),
    });
    // Synced a moment ago: a Refresh now answers what is stored, and asks nothing.
    const asked = gitHub.asked.length;
    expect(await ask('POST', REFRESH, { marketplaceId }, owner)).toMatchObject({
      status: 200,
      body: { commit: preview.body.marketplaceCommit, syncState: 'ok' },
    });
    expect(gitHub.asked).toHaveLength(asked);
    await tenMinutesLater();
    expect(await ask('POST', REFRESH, { marketplaceId }, owner)).toMatchObject({
      status: 200,
      body: { commit: to, syncedCommit: to },
    });
    const askedToRefresh = gitHub.asked.length;
    const view = await ask('GET', PLUGINS, {}, member);
    expect(view.body.plugins[0].updateAvailable).toBe(to);

    const update = await ask('GET', UPDATE, { installId }, member);
    expect(update).toMatchObject({
      status: 200,
      body: { from: preview.body.plugins[0].commit, to },
    });
    expect(update.body.changes.changed).toEqual([{ kind: 'skill', name: 'diff-tools' }]);
    const updated = await ask('POST', UPDATE, { installId }, owner, approvalOf(update.body));
    expect(updated).toMatchObject({
      status: 200,
      body: { updated: [{ installId, commit: to, updateAvailable: null }], added: [] },
    });
    // Only a sync asks GitHub: no page, preview or update does.
    await ask('GET', PLUGINS, {}, member);
    await ask('GET', PLUGIN, { installId }, member);
    await ask('GET', MARKETPLACE, { marketplaceId }, member);
    expect(gitHub.asked).toHaveLength(askedToRefresh);
  });

  it('keeps a plugin another needs, and a marketplace while a plugin of it is installed', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const marketplaceId: string = (await addMarketplace()).body.marketplaceId;
    const preview = await ask('GET', PREVIEW, { marketplaceId, name: 'review-kit' }, owner);
    const installed = await ask(
      'POST',
      INSTALL,
      { marketplaceId, name: 'review-kit' },
      owner,
      approvalOf(preview.body),
    );
    const [review, diff] = installed.body.installed.map(
      (each: { installId: string }) => each.installId,
    );
    expect(await ask('DELETE', PLUGIN, { installId: diff }, owner)).toMatchObject({
      status: 409,
      body: { error: 'plugin_needed', plugins: [{ installId: review, title: 'Review kit' }] },
    });
    expect(await ask('DELETE', MARKETPLACE, { marketplaceId }, owner)).toMatchObject({
      status: 409,
      body: { error: 'marketplace_in_use' },
    });
    expect((await ask('DELETE', PLUGIN, { installId: review }, owner)).status).toBe(204);
    expect((await ask('DELETE', PLUGIN, { installId: diff }, owner)).status).toBe(204);
    expect((await ask('DELETE', MARKETPLACE, { marketplaceId }, owner)).status).toBe(204);
    expect((await ask('GET', MARKETPLACE, { marketplaceId }, owner)).status).toBe(404);
  });

  it('refuses what is not a repository, and a body of the wrong shape', async () => {
    expect(
      await ask('POST', MARKETPLACES, {}, owner, { repository: 'https://gitlab.com/sprocket/x' }),
    ).toMatchObject({ status: 400, body: { error: 'invalid_marketplace' } });
    expect(await ask('POST', MARKETPLACES, {}, owner, { repository: 'sprocket/nowhere' })).toEqual({
      status: 404,
      body: { error: 'repository_not_found' },
    });
    gitHub.repository(REPOSITORY, standardFiles());
    const marketplaceId: string = (await addMarketplace()).body.marketplaceId;
    expect(
      await ask('POST', INSTALL, { marketplaceId, name: 'review-kit' }, owner, { plugins: 'all' }),
    ).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    expect(await ask('GET', PREVIEW, { marketplaceId, name: 'nowhere' }, owner)).toEqual({
      status: 404,
      body: { error: 'plugin_not_found' },
    });
  });

  it('is unavailable, and keeps nothing, when GitHub does not answer', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    gitHub.state.down = true;
    expect(await addMarketplace()).toEqual({
      status: 503,
      body: { error: 'repository_unavailable' },
    });
    expect((await ask('GET', PLUGINS, {}, owner)).body.marketplaces).toEqual([]);
  });

  it('is stored once for every workspace that adds it, and each sees its own alone', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const first: string = (await addMarketplace()).body.marketplaceId;
    const downloads = () =>
      gitHub.asked.filter((url) => url.startsWith('https://codeload.github.com')).length;
    const downloaded = downloads();
    const stranger = await harness.member('owner');
    const second: string = (await addMarketplace(stranger)).body.marketplaceId;
    expect(second).not.toBe(first);
    expect(downloads()).toBe(downloaded);
    const preview = await ask(
      'GET',
      PREVIEW,
      { marketplaceId: second, name: 'diff-tools' },
      stranger,
    );
    const installed = await ask(
      'POST',
      INSTALL,
      { marketplaceId: second, name: 'diff-tools' },
      stranger,
      approvalOf(preview.body),
    );
    expect(installed.status).toBe(201);
    expect((await ask('GET', PLUGINS, {}, owner)).body.plugins).toEqual([]);
    expect((await ask('DELETE', MARKETPLACE, { marketplaceId: first }, owner)).status).toBe(204);
    const { installId } = installed.body.installed[0];
    expect((await ask('GET', PLUGIN, { installId }, stranger)).status).toBe(200);
  });

  it('is another workspace’s to see, and to change, and none of this one’s', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const marketplaceId: string = (await addMarketplace()).body.marketplaceId;
    const stranger = await harness.member('owner');
    expect(await ask('GET', MARKETPLACE, { marketplaceId }, stranger)).toEqual({
      status: 404,
      body: { error: 'marketplace_not_found' },
    });
    expect(await ask('POST', REFRESH, { marketplaceId }, stranger)).toEqual({
      status: 404,
      body: { error: 'marketplace_not_found' },
    });
    expect((await ask('GET', PLUGINS, {}, stranger)).body.marketplaces).toEqual([]);
  });
});

describe('a member', () => {
  it('is refused every change, and GitHub is never asked', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const marketplaceId: string = (await addMarketplace()).body.marketplaceId;
    const preview = await ask('GET', PREVIEW, { marketplaceId, name: 'diff-tools' }, owner);
    const approval = approvalOf(preview.body);
    const installed = await ask(
      'POST',
      INSTALL,
      { marketplaceId, name: 'diff-tools' },
      owner,
      approval,
    );
    const installId: string = installed.body.installed[0].installId;
    const asked = gitHub.asked.length;

    const refused = { status: 403, body: { error: 'not_allowed' } };
    expect(await addMarketplace(member)).toEqual(refused);
    expect(await ask('POST', REFRESH, { marketplaceId }, member)).toEqual(refused);
    expect(
      await ask('POST', INSTALL, { marketplaceId, name: 'review-kit' }, member, approval),
    ).toEqual(refused);
    expect(await ask('POST', UPDATE, { installId }, member, approval)).toEqual(refused);
    expect(await ask('DELETE', PLUGIN, { installId }, member)).toEqual(refused);
    expect(await ask('DELETE', MARKETPLACE, { marketplaceId }, member)).toEqual(refused);
    expect(gitHub.asked).toHaveLength(asked);
  });
});

describe('every plugin the workspace could install', () => {
  it('is a path of its own, which no install’s id is taken from', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles());
    // With no marketplace too: an install of that id would be 404.
    expect(await ask('GET', AVAILABLE, {}, member)).toEqual({ status: 200, body: { plugins: [] } });

    const marketplaceId: string = (await addMarketplace()).body.marketplaceId;
    const preview = await ask('GET', PREVIEW, { marketplaceId, name: 'diff-tools' }, owner);
    const at = { marketplaceId, name: 'diff-tools' };
    const installed = await ask('POST', INSTALL, at, owner, approvalOf(preview.body));
    const installId: string = installed.body.installed[0].installId;
    const asked = gitHub.asked.length;

    const available = await ask('GET', AVAILABLE, {}, member);
    const ready = {
      marketplaceId,
      state: 'ready',
      commit: market.branches.main,
      problem: null,
      counts: { skills: 1, mcpServers: 0, agents: 0, commands: 0, hooks: 0 },
      serverHosts: [],
    };
    expect(available).toMatchObject({
      status: 200,
      body: {
        plugins: [
          { ...ready, name: 'review-kit', title: 'Review kit', installId: null },
          { ...ready, name: 'diff-tools', installId },
        ],
      },
    });
    expect(gitHub.asked).toHaveLength(asked);
    const text = JSON.stringify(available.body);
    expect(text).not.toContain(MANIFEST_MARK);
    expect(text).not.toContain(SKILL_MARK);

    // One install's own page is still where it was, and another word is no install.
    expect((await ask('GET', PLUGIN, { installId }, member)).status).toBe(200);
    expect((await ask('GET', PLUGIN, { installId: 'nowhere' }, member)).status).toBe(404);
  });

  it('is refused to a page that shows another workspace, or none, and to nobody signed in', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    await addMarketplace();
    const stranger = await harness.member('owner');
    expect(await ask('GET', AVAILABLE, {}, stranger)).toEqual({
      status: 200,
      body: { plugins: [] },
    });

    // Its page shows the other workspace, which its session does not have open.
    const asked = async (change: (headers: Headers) => void) => {
      const headers = new Headers(member.headers);
      change(headers);
      const response = await harness.app.request(AVAILABLE, { headers });
      return { status: response.status, body: (await response.json()) as unknown };
    };
    expect(
      await asked((headers) => headers.set('x-consola-workspace', stranger.workspaceId)),
    ).toEqual({ status: 409, body: { error: 'workspace_switched' } });
    expect(await asked((headers) => headers.delete('x-consola-workspace'))).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(await asked((headers) => headers.delete('cookie'))).toEqual({
      status: 401,
      body: { error: 'signed_out' },
    });
  });
});

describe('a limit for reading GitHub', () => {
  it('is said on the marketplace, with when it syncs again, and stops no one reading what is stored', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const marketplaceId: string = (await addMarketplace()).body.marketplaceId;
    const reset = Math.floor(Date.now() / 1000) + 600;
    gitHub.state.limitedUntil = reset;
    await tenMinutesLater();
    const unavailable = { status: 503, body: { error: 'repository_unavailable' } };
    expect(await ask('POST', REFRESH, { marketplaceId }, owner)).toEqual(unavailable);
    const asked = gitHub.asked.length;
    const resetsAt = new Date(reset * 1000).toISOString();
    expect(await ask('GET', MARKETPLACE, { marketplaceId }, member)).toMatchObject({
      status: 200,
      body: {
        syncState: 'failed',
        syncWaiting: true,
        syncProblem: 'GitHub’s limit for reading repositories was reached.',
        nextSyncAt: resetsAt,
        pluginCount: 2,
        readCount: 2,
      },
    });
    const preview = await ask('GET', PREVIEW, { marketplaceId, name: 'diff-tools' }, member);
    expect(preview.status).toBe(200);
    expect(
      await ask(
        'POST',
        INSTALL,
        { marketplaceId, name: 'diff-tools' },
        owner,
        approvalOf(preview.body),
      ),
    ).toMatchObject({ status: 201 });
    await tenMinutesLater();
    expect((await ask('POST', REFRESH, { marketplaceId }, owner)).status).toBe(200);
    expect(gitHub.asked).toHaveLength(asked);
  });
});

describe('a plugin no sync has stored yet', () => {
  it('is said to be pending, and is neither previewed nor installed', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const marketplaceId: string = (await addMarketplace()).body.marketplaceId;
    const preview = await ask('GET', PREVIEW, { marketplaceId, name: 'diff-tools' }, owner);
    await harness.db.catalog.execute(
      sql`delete from public_plugin_entry where name = 'diff-tools'`,
    );
    const detail = await ask('GET', MARKETPLACE, { marketplaceId }, member);
    expect(detail.body.entries[1]).toMatchObject({ state: 'pending', commit: null });
    const notSynced = { status: 409, body: { error: 'plugin_not_synced' } };
    const at = { marketplaceId, name: 'diff-tools' };
    expect(await ask('GET', PREVIEW, at, member)).toEqual(notSynced);
    expect(await ask('POST', INSTALL, at, owner, approvalOf(preview.body))).toEqual(notSynced);
  });
});
