import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { archiveOf } from './company/adapters/github/archive.test-helpers.js';
import { ROUTES } from './compose.js';
import { KEPT_LISTS } from './shared/pluginLists.js';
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
      id = 4200 + repositories.length,
    ): FakeRepository & { push: typeof push } {
      const sha = commitNamed(`${name} 1`);
      const made: FakeRepository = {
        id,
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
  const from = harness.logged.since();
  const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
  return () =>
    [
      from.text(),
      ...spies
        .flatMap((spy) => spy.mock.calls)
        .map((args) => args.map((arg) => inspect(arg, { depth: 10 })).join(' ')),
    ].join('\n');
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
const LINKS = '/api/plugin-links';
const SOURCE = '/api/plugin-sources/{sourceId}';
const SYNC = '/api/plugin-sources/{sourceId}/sync';
const READ = '/api/plugin-sources/{sourceId}/plugins/{name}/read';
const PREVIEW = '/api/plugin-sources/{sourceId}/plugins/{name}';
const INSTALL = '/api/plugin-sources/{sourceId}/plugins/{name}/install';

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

/** A link to the repository, and its source's id. */
async function linked(who = owner): Promise<string> {
  const answer = await ask('POST', LINKS, {}, who, { link: REPOSITORY });
  expect(answer.status).toBe(200);
  return answer.body.source.sourceId;
}

/** A plugin opened until it can be previewed, and its preview. */
async function opened(sourceId: string, name: string, who = owner) {
  expect(await ask('POST', READ, { sourceId, name }, who)).toEqual({
    status: 200,
    body: { state: 'ready', problem: null, resumesAt: null },
  });
  const preview = await ask('GET', PREVIEW, { sourceId, name }, who);
  expect(preview.status).toBe(200);
  return preview.body;
}

async function installed(sourceId: string, name: string, who = owner) {
  const preview = await opened(sourceId, name, who);
  const answer = await ask('POST', INSTALL, { sourceId, name }, who, approvalOf(preview));
  expect(answer.status).toBe(201);
  return answer.body.installed.map((each: { installId: string }) => each.installId) as string[];
}

/** Every public source's last sync, as long ago as a Sync now waits for. */
const tenMinutesLater = () =>
  harness.db.catalog.execute(
    sql`update public_plugin_listing set sync_started_at = sync_started_at - interval '11 minutes'`,
  );

/** The preview's approval, whole: the list's commit and every plugin's. */
const approvalOf = (preview: {
  listCommit: string;
  plugins: Array<{ name: string; commit: string; carried: { digest: string } }>;
}) => ({
  listCommit: preview.listCommit,
  plugins: Object.fromEntries(
    preview.plugins.map(({ name, commit, carried }) => [name, { commit, digest: carried.digest }]),
  ),
});

const downloads = () =>
  gitHub.asked.filter((url) => url.startsWith('https://codeload.github.com')).length;

describe('a link, and installing from it', () => {
  it('finds, reads, installs and shows plugins, every answer as the contract says', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles());
    const lines = logged();

    const view = await ask('GET', PLUGINS, {}, member);
    expect(view).toMatchObject({
      status: 200,
      body: {
        canManage: false,
        gitHub: 'not_configured',
        sources: [
          { sourceId: 'consola', kind: 'list', title: 'Consola', syncState: 'syncing' },
          { sourceId: 'claude', kind: 'list', title: 'Claude Code', syncedAt: null },
        ],
        plugins: [],
      },
    });

    const link = `https://github.com/${REPOSITORY}/tree/main`;
    const found = await ask('POST', LINKS, {}, owner, { link });
    expect(found).toMatchObject({
      status: 200,
      body: {
        canManage: true,
        source: {
          ...{ kind: 'link', repository: REPOSITORY, title: 'sprocket-tools', readCount: null },
          ...{ syncState: 'ok', syncProblem: null, pluginCount: 2 },
        },
        plugins: [
          { name: 'review-kit', state: 'not_read', commit: null, problem: null, counts: null },
          { name: 'diff-tools', state: 'not_read' },
        ],
      },
    });
    const { sourceId } = found.body.source;
    // Found again, it is the same one; and it shows nowhere else until something is installed.
    expect(await linked()).toBe(sourceId);
    expect((await ask('GET', PLUGINS, {}, member)).body.sources).toHaveLength(2);
    expect((await ask('GET', AVAILABLE, {}, member)).body.plugins).toEqual([]);

    const at = { sourceId, name: 'review-kit' };
    const notRead = { status: 409, body: { error: 'plugin_not_read' } };
    expect(await ask('GET', PREVIEW, at, member)).toEqual(notRead);
    expect(await ask('POST', INSTALL, at, owner, { listCommit: '', plugins: {} })).toMatchObject({
      status: 409,
    });
    const preview = await opened(sourceId, 'review-kit', member);

    // From here on, everything is read from what was stored.
    const askedSoFar = gitHub.asked.length;
    expect(preview.plugins.map((each: { name: string }) => each.name)).toEqual([
      'review-kit',
      'diff-tools',
    ]);
    expect(preview.plugins[0].skills[0].text).toContain(SKILL_MARK);
    expect((await ask('GET', SOURCE, { sourceId }, member)).body.plugins).toMatchObject([
      { name: 'review-kit', state: 'ready', commit: market.branches.main, counts: { skills: 1 } },
      { name: 'diff-tools', state: 'ready', commit: market.branches.main },
    ]);

    const approval = approvalOf(preview);
    const moved = { ...approval, plugins: { 'review-kit': approval.plugins['review-kit'] } };
    expect(await ask('POST', INSTALL, at, owner, moved)).toMatchObject({
      status: 409,
      body: { error: 'plugin_moved' },
    });
    const answer = await ask('POST', INSTALL, at, owner, approval);
    expect(answer).toMatchObject({ status: 201, body: { missing: [] } });
    expect(answer.body.installed.map((each: { name: string }) => each.name)).toEqual([
      'review-kit',
      'diff-tools',
    ]);
    expect(await ask('POST', INSTALL, at, owner, approval)).toMatchObject({
      status: 409,
      body: { error: 'already_installed' },
    });

    const after = await ask('GET', PLUGINS, {}, member);
    expect(after.body.plugins.map((each: { title: string }) => each.title)).toEqual([
      'diff-tools',
      'Review kit',
    ]);
    expect(after.body.sources).toHaveLength(3);
    expect(Object.keys(after.body.components).sort()).toEqual(['mcpServers', 'skills']);
    expect(after.body.components.skills).toHaveLength(2);
    const reviewKit: string = answer.body.installed[0].installId;
    const shown = await ask('GET', PLUGIN, { installId: reviewKit }, member);
    expect(shown).toMatchObject({
      status: 200,
      body: {
        ...{ name: 'review-kit', canManage: false, source: 'sprocket-tools' },
        ...{ listRepository: REPOSITORY, uncheckedCommit: null },
      },
    });
    expect(shown.body.skills[0].text).toContain(SKILL_MARK);

    expect(gitHub.asked).toHaveLength(askedSoFar);

    // What the author wrote beside an entry is never answered; a plugin's text, only as its own.
    expect(answered.join('\n')).not.toContain(MANIFEST_MARK);
    expect(lines()).not.toContain(SKILL_MARK);
    expect(lines()).not.toContain(MANIFEST_MARK);
  });

  it('updates a plugin to what a sync found, at the commit approved', async () => {
    const market = gitHub.repository(REPOSITORY, standardFiles());
    const sourceId = await linked();
    const preview = await opened(sourceId, 'diff-tools');
    const [installId = ''] = await installed(sourceId, 'diff-tools');
    const to = market.push({
      ...standardFiles(),
      ...pluginAt('diff-tools', {}, 'Diff better.'),
    });
    expect(await ask('POST', SYNC, { sourceId }, owner)).toMatchObject({
      status: 200,
      body: { syncState: 'ok' },
    });
    // Synced a moment ago: a Sync now answers what is stored, and asks nothing.
    const asked = gitHub.asked.length;
    expect((await ask('POST', SYNC, { sourceId }, owner)).status).toBe(200);
    expect(gitHub.asked).toHaveLength(asked);
    const view = await ask('GET', PLUGINS, {}, member);
    expect(view.body.plugins[0].updateAvailable).toBe(to);

    const update = await ask('GET', UPDATE, { installId }, member);
    expect(update).toMatchObject({
      status: 200,
      body: { from: preview.plugins[0].commit, to },
    });
    expect(update.body.changes.changed).toEqual([{ kind: 'skill', name: 'diff-tools' }]);
    const updated = await ask('POST', UPDATE, { installId }, owner, approvalOf(update.body));
    expect(updated).toMatchObject({
      status: 200,
      body: { updated: [{ installId, commit: to, updateAvailable: null }], added: [] },
    });
    // No page, preview or update asks GitHub.
    await ask('GET', PLUGINS, {}, member);
    await ask('GET', PLUGIN, { installId }, member);
    await ask('GET', SOURCE, { sourceId }, member);
    expect(gitHub.asked).toHaveLength(asked);
  });

  it('keeps a plugin another needs, and is never removed itself', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const sourceId = await linked();
    const [review = '', diff = ''] = await installed(sourceId, 'review-kit');
    expect(await ask('DELETE', PLUGIN, { installId: diff }, owner)).toMatchObject({
      status: 409,
      body: { error: 'plugin_needed', plugins: [{ installId: review, title: 'Review kit' }] },
    });
    const notFound = { status: 404, body: { error: 'source_not_found' } };
    for (const id of [sourceId, 'consola', 'nowhere']) {
      expect(await ask('DELETE', SOURCE, { sourceId: id }, owner)).toEqual(notFound);
    }
    expect((await ask('DELETE', PLUGIN, { installId: review }, owner)).status).toBe(204);
    expect((await ask('DELETE', PLUGIN, { installId: diff }, owner)).status).toBe(204);
  });

  it('refuses what is no link, and a body of the wrong shape', async () => {
    const link = (text: string) => ask('POST', LINKS, {}, owner, { link: text });
    for (const text of [
      'https://gitlab.com/sprocket/x',
      `https://github.com/${REPOSITORY}/blob/main/README.md`,
      `https://github.com/${REPOSITORY}/tree/refs%2Fpull%2F1%2Fhead`,
    ]) {
      expect(await link(text)).toMatchObject({
        status: 400,
        body: { error: 'invalid_source', problems: [{ path: 'link' }] },
      });
    }
    expect(gitHub.asked).toEqual([]);
    expect(await link('sprocket/nowhere')).toEqual({
      status: 404,
      body: { error: 'repository_not_found' },
    });
    expect(await link('x'.repeat(501))).toMatchObject({
      status: 400,
      body: { error: 'invalid_request' },
    });
    gitHub.repository(REPOSITORY, standardFiles());
    expect(await link(`${REPOSITORY}/plugins`)).toMatchObject({
      status: 400,
      body: { error: 'invalid_source', problems: [{ path: 'plugins' }] },
    });
    const sourceId = await linked();
    expect(
      await ask('POST', INSTALL, { sourceId, name: 'review-kit' }, owner, { plugins: 'all' }),
    ).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    const nowhere = { status: 404, body: { error: 'plugin_not_found' } };
    expect(await ask('GET', PREVIEW, { sourceId, name: 'nowhere' }, owner)).toEqual(nowhere);
    expect(await ask('POST', READ, { sourceId, name: 'nowhere' }, owner)).toEqual(nowhere);
  });

  it('to a folder is the one plugin there', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const link = `https://github.com/${REPOSITORY}/tree/main/plugins/diff-tools`;
    const found = await ask('POST', LINKS, {}, owner, { link });
    expect(found).toMatchObject({
      status: 200,
      body: {
        source: { kind: 'link', path: 'plugins/diff-tools' },
        plugins: [{ name: 'diff-tools' }],
      },
    });
    const { sourceId } = found.body.source;
    expect(await installed(sourceId, 'diff-tools')).toHaveLength(1);
  });

  it('is unavailable, and keeps nothing, when GitHub does not answer', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    gitHub.state.down = true;
    expect(await ask('POST', LINKS, {}, owner, { link: REPOSITORY })).toEqual({
      status: 503,
      body: { error: 'repository_unavailable' },
    });
    gitHub.state.down = false;
    const sourceId = await linked();
    gitHub.state.down = true;
    expect(await ask('POST', READ, { sourceId, name: 'diff-tools' }, member)).toEqual({
      status: 200,
      body: { state: 'failed', problem: null, resumesAt: null },
    });
  });

  it('is read once for every workspace, and each sees its own alone', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const first = await linked();
    await installed(first, 'diff-tools');
    const downloaded = downloads();
    const stranger = await harness.member('owner');
    const notFound = { status: 404, body: { error: 'source_not_found' } };
    expect(await ask('GET', SOURCE, { sourceId: first }, stranger)).toEqual(notFound);
    expect(await ask('POST', SYNC, { sourceId: first }, stranger)).toEqual(notFound);
    expect(await ask('POST', READ, { sourceId: first, name: 'diff-tools' }, stranger)).toEqual(
      notFound,
    );
    const second = await linked(stranger);
    expect(second).not.toBe(first);
    expect((await ask('GET', PLUGINS, {}, stranger)).body.plugins).toEqual([]);
    const [installId = ''] = await installed(second, 'diff-tools', stranger);
    expect(downloads()).toBe(downloaded);
    expect((await ask('GET', PLUGIN, { installId }, stranger)).status).toBe(200);
    expect((await ask('GET', PLUGIN, { installId }, owner)).status).toBe(404);
  });
});

describe('a list Consola keeps', () => {
  const [LIST] = KEPT_LISTS;
  const listed = async (files = standardFiles()) => {
    const made = gitHub.repository(LIST?.repository ?? '', files, LIST?.repositoryId);
    expect(await ask('POST', SYNC, { sourceId: 'consola' }, owner)).toMatchObject({
      status: 200,
      body: { sourceId: 'consola', kind: 'list', syncState: 'ok', pluginCount: 2 },
    });
    return made;
  };

  it('is everyone’s to see and install from, on a path no install’s id is taken from', async () => {
    const list = await listed();
    const stranger = await harness.member('owner');
    const asked = gitHub.asked.length;
    for (const who of [member, stranger]) {
      const available = await ask('GET', AVAILABLE, {}, who);
      const ready = {
        ...{ sourceId: 'consola', state: 'ready', commit: list.branches.main, problem: null },
        counts: { skills: 1, mcpServers: 0, agents: 0, commands: 0, hooks: 0 },
        ...{ serverHosts: [], installId: null },
      };
      // Its own plugins came with it.
      expect(available).toMatchObject({
        status: 200,
        body: {
          plugins: [
            { ...ready, name: 'review-kit', title: 'Review kit' },
            { ...ready, name: 'diff-tools', place: { kind: 'path', path: 'plugins/diff-tools' } },
          ],
        },
      });
      const text = JSON.stringify(available.body);
      expect(text).not.toContain(MANIFEST_MARK);
      expect(text).not.toContain(SKILL_MARK);
    }
    const [installId = ''] = await installed('consola', 'diff-tools');
    expect(gitHub.asked).toHaveLength(asked);
    const shown = (await ask('GET', AVAILABLE, {}, member)).body.plugins;
    expect(shown[1]).toMatchObject({ name: 'diff-tools', installId });
    expect((await ask('GET', AVAILABLE, {}, stranger)).body.plugins[1].installId).toBeNull();

    // One install's own page is still where it was, and another word is no install.
    expect((await ask('GET', PLUGIN, { installId }, member)).body).toMatchObject({
      ...{ sourceId: 'consola', source: 'Consola', listRepository: LIST?.repository },
    });
    expect((await ask('GET', PLUGIN, { installId: 'nowhere' }, member)).status).toBe(404);
  });

  it('is refused to a page that shows another workspace, or none, and to nobody signed in', async () => {
    const stranger = await harness.member('owner');
    const asked = async (path: string, method: string, change: (headers: Headers) => void) => {
      const headers = new Headers(member.headers);
      change(headers);
      const response = await harness.app.request(path, { method, headers });
      return { status: response.status, body: (await response.json()) as unknown };
    };
    const read = filled(READ, { sourceId: 'consola', name: 'notes' });
    for (const [path, method] of [
      [AVAILABLE, 'GET'],
      [read, 'POST'],
    ] as const) {
      expect(
        await asked(path, method, (headers) =>
          headers.set('x-consola-workspace', stranger.workspaceId),
        ),
      ).toEqual({ status: 409, body: { error: 'workspace_switched' } });
      expect(await asked(path, method, (headers) => headers.delete('x-consola-workspace'))).toEqual(
        { status: 400, body: { error: 'invalid_request' } },
      );
      expect(await asked(path, method, (headers) => headers.delete('cookie'))).toEqual({
        status: 401,
        body: { error: 'signed_out' },
      });
    }
    // Opening a plugin changes what is stored, so it is a change, behind the origin check.
    expect(
      await asked(read, 'POST', (headers) => headers.set('origin', 'https://umbrella.example')),
    ).toEqual({ status: 403, body: { error: 'bad_origin' } });
  });
});

describe('a member', () => {
  it('reads, and is refused every change, for which GitHub is never asked', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const sourceId = await linked();
    const [installId = ''] = await installed(sourceId, 'diff-tools');
    const approval = approvalOf(await opened(sourceId, 'diff-tools', member));
    const asked = gitHub.asked.length;

    const refused = { status: 403, body: { error: 'not_allowed' } };
    const name = 'review-kit';
    expect(await ask('POST', LINKS, {}, member, { link: REPOSITORY })).toEqual(refused);
    expect(await ask('POST', SYNC, { sourceId }, member)).toEqual(refused);
    expect(await ask('POST', INSTALL, { sourceId, name }, member, approval)).toEqual(refused);
    expect(await ask('POST', UPDATE, { installId }, member, approval)).toEqual(refused);
    expect(await ask('DELETE', PLUGIN, { installId }, member)).toEqual(refused);
    expect(await ask('DELETE', SOURCE, { sourceId }, member)).toEqual(refused);
    expect(gitHub.asked).toHaveLength(asked);
  });
});

describe('a limit for reading GitHub', () => {
  it('is said with when it ends, and stops no one reading what is stored', async () => {
    gitHub.repository(REPOSITORY, standardFiles());
    const sourceId = await linked();
    for (const name of ['diff-tools', 'review-kit']) await opened(sourceId, name);
    // A link syncs by itself once something of it is installed.
    await installed(sourceId, 'diff-tools');
    const reset = Math.floor(Date.now() / 1000) + 600;
    gitHub.state.limitedUntil = reset;
    const resetsAt = new Date(reset * 1000).toISOString();
    const limited = { status: 503, body: { error: 'github_rate_limited', resetsAt } };
    expect(await ask('POST', SYNC, { sourceId }, owner)).toMatchObject(limited);
    const asked = gitHub.asked.length;
    expect(await ask('POST', LINKS, {}, owner, { link: 'sprocket/another' })).toMatchObject(
      limited,
    );
    expect(await ask('GET', SOURCE, { sourceId }, member)).toMatchObject({
      status: 200,
      body: {
        source: {
          ...{ syncState: 'failed', syncWaiting: true, nextSyncAt: resetsAt, pluginCount: 2 },
          syncProblem: 'GitHub’s limit for reading repositories was reached.',
        },
      },
    });
    expect(await installed(sourceId, 'review-kit')).toHaveLength(1);
    // Just after a sync began, it is as it was. Later, the limit is what stops it.
    expect((await ask('POST', SYNC, { sourceId }, owner)).status).toBe(200);
    await tenMinutesLater();
    expect(await ask('POST', SYNC, { sourceId }, owner)).toMatchObject(limited);
    expect(gitHub.asked).toHaveLength(asked);
  });
});
