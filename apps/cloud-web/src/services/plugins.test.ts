import { describe, expect, it } from 'vitest';
import type {
  AvailablePlugin,
  MarketplaceDetail,
  MarketplaceView,
  PluginApproval,
  PluginCarried,
  PluginDetail,
  PluginInstalled,
  PluginPreview,
  PluginSummary,
  PluginsView,
  PluginUpdated,
  PluginUpdatePreview,
  PreviewedPlugin,
} from '../domain/plugins';
import { createPluginsService } from './plugins';

const SPROCKET = { id: 'ws-sprocket' };
const COMMIT = '4f1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c';
const REPOSITORY = 'sprocket/claude-code-marketplace';

const counts = { skills: 1, mcpServers: 1, agents: 1, commands: 1, hooks: 1 };
const summary: PluginSummary = {
  installId: 'i-1',
  name: 'review-kit',
  title: 'Review kit',
  description: 'Reviews a pull request.',
  version: '1.2.0',
  marketplaceId: 'm-1',
  repository: REPOSITORY,
  commit: COMMIT,
  installedAt: '2026-12-01T10:00:00.000Z',
  installedBy: 'p-1',
  updateAvailable: null,
  counts,
  problems: 0,
};
const marketplace: MarketplaceView = {
  marketplaceId: 'm-1',
  repository: REPOSITORY,
  title: 'Sprocket',
  description: 'Sprocket’s plugins.',
  visibility: 'private',
  commit: COMMIT,
  readAt: '2026-12-01T10:00:00.000Z',
  pluginCount: 1,
  readCount: 1,
  problems: [{ path: 'plugins/x', message: 'No such folder.' }],
  syncState: 'failed',
  syncWaiting: false,
  syncedAt: '2026-12-01T10:00:00.000Z',
  syncedCommit: COMMIT,
  syncProblem: 'GitHub didn’t answer.',
  nextSyncAt: '2026-12-02T14:00:00.000Z',
};
const detail: MarketplaceDetail = {
  ...marketplace,
  canManage: true,
  entries: [
    {
      name: 'review-kit',
      title: 'Review kit',
      description: '',
      keywords: ['review'],
      source: { kind: 'path', path: 'plugins/review-kit' },
      installId: null,
      state: 'ready',
      commit: COMMIT,
      problem: null,
    },
    {
      name: 'far',
      title: 'Far',
      description: '',
      keywords: [],
      source: { kind: 'unsupported', message: 'npm' },
      installId: null,
      state: 'refused',
      commit: null,
      problem: 'It comes from npm, which Consola does not read from.',
    },
  ],
};
const skill = {
  name: 'review',
  description: 'How to review.',
  path: 'skills/review',
  personOnly: false,
  files: ['skills/review/SKILL.md'],
  text: '# Review',
};
const server = {
  name: 'tracker',
  transport: 'http' as const,
  url: 'https://mcp.sprocket.example/mcp',
  headers: { Authorization: 'Bearer ${TOKEN}' },
  args: [],
  needs: ['TOKEN'],
  connectable: true,
};
const part = { name: 'reader', description: '', path: 'agents/reader.md', text: 'Read.' };
const hook = { event: 'Stop', type: 'command', command: 'true' };
const parts = {
  skills: [skill],
  mcpServers: [server],
  agents: [{ ...part, model: 'sonnet' }],
  commands: [part],
  hooks: [hook],
  unused: ['themes'],
};
const file = (path: string, text: string) => ({
  path,
  sha256: 'a'.repeat(64),
  characters: text.length,
  text,
});
const carried: PluginCarried = {
  digest: 'd'.repeat(64),
  refused: null,
  characters: 16,
  skills: [
    {
      name: 'review-kit:review',
      description: 'How to review.',
      path: 'skills/review/SKILL.md',
      binaries: 1,
      withheld: 0,
      files: [file('skills/review/SKILL.md', '# Review')],
    },
  ],
  shared: [file('README.md', 'Read me.')],
};
const previewed: PreviewedPlugin = {
  name: 'review-kit',
  title: 'Review kit',
  description: '',
  keywords: [],
  neededBy: null,
  repository: REPOSITORY,
  path: 'plugins/review-kit',
  visibility: 'private',
  commit: COMMIT,
  uncheckedCommit: null,
  dependencies: [{ name: 'base', status: 'available', installId: null }],
  counts,
  carried,
  ...parts,
  problems: [],
};
const whole = {
  marketplaceId: 'm-1',
  marketplace: 'Sprocket',
  marketplaceRepository: REPOSITORY,
  marketplaceCommit: COMMIT,
  canManage: true,
  name: 'review-kit',
  title: 'Review kit',
  missing: [{ name: 'gone', neededBy: 'review-kit', message: 'Not listed.' }],
  plugins: [previewed, { ...previewed, name: 'base', neededBy: 'review-kit' }],
};
const preview: PluginPreview = { ...whole, installId: null, installedCommit: null };
const updatePreview: PluginUpdatePreview = {
  ...whole,
  installId: 'i-1',
  from: COMMIT,
  to: COMMIT,
  changes: {
    added: [{ kind: 'skill', name: 'new' }],
    removed: [],
    changed: [],
    carried: {
      unchanged: false,
      beforeUnknown: null,
      facts: [{ what: 'version', from: '1.0.0', to: '1.1.0' }],
      skills: [
        {
          path: 'skills/review',
          from: null,
          to: {
            name: 'review',
            description: '',
            personOnly: false,
            given: { name: 'review-kit:review', description: '', binaries: 0, withheld: 0 },
          },
        },
      ],
      files: {
        added: ['README.md'],
        removed: [file('OLD.md', 'Old.')],
        changed: [
          { path: 'skills/review/SKILL.md', was: file('skills/review/SKILL.md', '# Before') },
        ],
      },
    },
  },
};
const approval: PluginApproval = {
  marketplaceCommit: COMMIT,
  plugins: { 'review-kit': { commit: COMMIT, digest: carried.digest } },
};
const updated: PluginUpdated = { updated: [summary], added: [], missing: [] };
const plugin: PluginDetail = {
  ...summary,
  canManage: true,
  keywords: [],
  marketplace: 'Sprocket',
  path: 'plugins/review-kit',
  marketplaceRepository: REPOSITORY,
  uncheckedCommit: null,
  given: 'given',
  notGiven: null,
  dependencies: [],
  neededBy: [],
  ...parts,
  problemList: [],
};
const row = { installId: 'i-1', plugin: 'Review kit', marketplace: 'Sprocket' };
const { files: _files, text: _text, ...skillRow } = skill;
const { text: _partText, ...partRow } = part;
const available: AvailablePlugin = {
  marketplaceId: 'm-1',
  name: 'review-kit',
  title: 'Review kit',
  description: 'Reviews a pull request.',
  keywords: ['review'],
  source: { kind: 'path', path: 'plugins/review-kit' },
  installId: null,
  state: 'ready',
  commit: COMMIT,
  problem: null,
  counts: summary.counts,
  serverHosts: ['mcp.sprocket.example'],
};
const view: PluginsView = {
  canManage: true,
  gitHub: 'connected',
  marketplaces: [marketplace],
  suggested: [{ repository: 'sprocket/more', title: 'More', description: '' }],
  plugins: [summary],
  components: {
    skills: [{ ...row, ...skillRow }],
    mcpServers: [{ ...row, ...server }],
    agents: [{ ...row, ...partRow }],
    commands: [{ ...row, ...partRow }],
    hooks: [{ ...row, ...hook }],
  },
};
const installed: PluginInstalled = { installed: [summary], missing: [] };

type Reply = { status: number; body?: unknown };
type Seen = { method: string; path: string; workspace: string | null; body: string };

const json = ({ status, body }: Reply) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });

function harness(reply: Reply) {
  const seen: Seen[] = [];
  const service = createPluginsService({
    baseUrl: 'http://web.test',
    fetch: async (incoming) => {
      seen.push({
        method: incoming.method,
        path: new URL(incoming.url).pathname,
        workspace: incoming.headers.get('x-consola-workspace'),
        body: await incoming.text(),
      });
      return json(reply);
    },
  });
  return { service, seen };
}

describe('every call', () => {
  const calls: Array<{
    name: string;
    run: (service: ReturnType<typeof createPluginsService>) => Promise<unknown>;
    sends: { method: string; path: string; body?: unknown };
    reply: Reply;
    answers: unknown;
  }> = [
    {
      name: 'load',
      run: (service) => service.load(SPROCKET),
      sends: { method: 'GET', path: '/api/plugins' },
      reply: { status: 200, body: view },
      answers: { kind: 'loaded', plugins: view },
    },
    {
      name: 'available',
      run: (service) => service.available(SPROCKET),
      sends: { method: 'GET', path: '/api/plugins/available' },
      reply: { status: 200, body: { plugins: [available] } },
      answers: { kind: 'loaded', plugins: [available] },
    },
    {
      name: 'addMarketplace',
      run: (service) => service.addMarketplace(SPROCKET, { repository: REPOSITORY, ref: ' ' }),
      sends: {
        method: 'POST',
        path: '/api/plugin-marketplaces',
        body: { repository: REPOSITORY },
      },
      reply: { status: 201, body: marketplace },
      answers: { kind: 'added', marketplace },
    },
    {
      name: 'addMarketplace at a branch',
      run: (service) => service.addMarketplace(SPROCKET, { repository: REPOSITORY, ref: ' next' }),
      sends: {
        method: 'POST',
        path: '/api/plugin-marketplaces',
        body: { repository: REPOSITORY, ref: 'next' },
      },
      reply: { status: 201, body: marketplace },
      answers: { kind: 'added', marketplace },
    },
    {
      name: 'loadMarketplace',
      run: (service) => service.loadMarketplace(SPROCKET, 'm-1'),
      sends: { method: 'GET', path: '/api/plugin-marketplaces/m-1' },
      reply: { status: 200, body: detail },
      answers: { kind: 'loaded', marketplace: detail },
    },
    {
      name: 'refreshMarketplace',
      run: (service) => service.refreshMarketplace(SPROCKET, 'm-1'),
      sends: { method: 'POST', path: '/api/plugin-marketplaces/m-1/refresh' },
      reply: { status: 200, body: detail },
      answers: { kind: 'refreshed', marketplace: detail },
    },
    {
      name: 'removeMarketplace',
      run: (service) => service.removeMarketplace(SPROCKET, 'm-1'),
      sends: { method: 'DELETE', path: '/api/plugin-marketplaces/m-1' },
      reply: { status: 204 },
      answers: { kind: 'removed' },
    },
    {
      name: 'preview',
      run: (service) => service.preview(SPROCKET, 'm-1', 'review-kit'),
      sends: { method: 'GET', path: '/api/plugin-marketplaces/m-1/plugins/review-kit' },
      reply: { status: 200, body: preview },
      answers: { kind: 'loaded', preview },
    },
    {
      name: 'install',
      run: (service) => service.install(SPROCKET, 'm-1', 'review-kit', approval),
      sends: {
        method: 'POST',
        path: '/api/plugin-marketplaces/m-1/plugins/review-kit/install',
        body: approval,
      },
      reply: { status: 201, body: installed },
      answers: { kind: 'installed', answer: installed },
    },
    {
      name: 'loadPlugin',
      run: (service) => service.loadPlugin(SPROCKET, 'i-1'),
      sends: { method: 'GET', path: '/api/plugins/i-1' },
      reply: { status: 200, body: plugin },
      answers: { kind: 'loaded', plugin },
    },
    {
      name: 'previewUpdate',
      run: (service) => service.previewUpdate(SPROCKET, 'i-1'),
      sends: { method: 'GET', path: '/api/plugins/i-1/update' },
      reply: { status: 200, body: updatePreview },
      answers: { kind: 'loaded', preview: updatePreview },
    },
    {
      name: 'update',
      run: (service) => service.update(SPROCKET, 'i-1', approval),
      sends: { method: 'POST', path: '/api/plugins/i-1/update', body: approval },
      reply: { status: 200, body: updated },
      answers: { kind: 'updated', answer: updated },
    },
    {
      name: 'remove',
      run: (service) => service.remove(SPROCKET, 'i-1'),
      sends: { method: 'DELETE', path: '/api/plugins/i-1' },
      reply: { status: 204 },
      answers: { kind: 'removed' },
    },
  ];

  it.each(calls)('$name names the workspace and answers what it read', async (call) => {
    const { service, seen } = harness(call.reply);
    expect(await call.run(service)).toEqual(call.answers);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      method: call.sends.method,
      path: call.sends.path,
      workspace: 'ws-sprocket',
    });
    expect(seen[0]?.body).toBe(
      call.sends.body === undefined ? '' : JSON.stringify(call.sends.body),
    );
  });

  it.each(calls)('$name is unavailable when it is not answered, or not in shape', async (call) => {
    const service = createPluginsService({
      baseUrl: 'http://web.test',
      fetch: async () => {
        throw new TypeError('offline');
      },
    });
    expect(await call.run(service)).toEqual({ kind: 'unavailable' });
    expect(await call.run(harness({ status: 500, body: { error: 'x' } }).service)).toEqual({
      kind: 'unavailable',
    });
    if (call.reply.status === 204) return;
    expect(
      await call.run(harness({ status: call.reply.status, body: { canManage: true } }).service),
    ).toEqual({ kind: 'unavailable' });
  });

  it.each(calls)('$name says the caller’s refusals as every call does', async (call) => {
    expect(await call.run(harness({ status: 401, body: { error: 'signed_out' } }).service)).toEqual(
      { kind: 'signed-out' },
    );
    expect(
      await call.run(harness({ status: 409, body: { error: 'workspace_switched' } }).service),
    ).toEqual({ kind: 'switched' });
  });
});

describe('a failure', () => {
  const problems = [{ path: 'plugin.json', message: 'It is not JSON.' }];
  const plugins = [{ installId: 'i-2', title: 'Release kit' }];

  it.each([
    [403, { error: 'not_allowed' }, { kind: 'not-allowed' }],
    [404, { error: 'marketplace_not_found' }, { kind: 'marketplace-not-found' }],
    [404, { error: 'plugin_not_found' }, { kind: 'plugin-not-found' }],
    [404, { error: 'repository_not_found' }, { kind: 'repository-not-found' }],
    [503, { error: 'repository_unavailable' }, { kind: 'repository-unavailable' }],
    [
      503,
      {
        error: 'github_rate_limited',
        message: 'GitHub’s limit for reading public repositories was reached. It resets at 09:42.',
        resetsAt: '2026-12-02T09:42:00.000Z',
      },
      {
        kind: 'github-rate-limited',
        message: 'GitHub’s limit for reading public repositories was reached. It resets at 09:42.',
        resetsAt: '2026-12-02T09:42:00.000Z',
      },
    ],
    [
      503,
      {
        error: 'github_rate_limited',
        message: 'Sprocket’s members read GitHub often.',
        resetsAt: null,
      },
      {
        kind: 'github-rate-limited',
        message: 'Sprocket’s members read GitHub often.',
        resetsAt: null,
      },
    ],
    // Words or a time that are not text are none: the page says its own and offers Try again.
    [
      503,
      { error: 'github_rate_limited', message: 7, resetsAt: 9 },
      { kind: 'github-rate-limited', message: null, resetsAt: null },
    ],
    [409, { error: 'marketplace_exists' }, { kind: 'marketplace-exists' }],
    [400, { error: 'invalid_marketplace', problems }, { kind: 'invalid-marketplace', problems }],
    [422, { error: 'invalid_plugin', problems }, { kind: 'invalid-plugin', problems }],
    [409, { error: 'plugin_moved' }, { kind: 'plugin-moved' }],
    [409, { error: 'already_installed' }, { kind: 'already-installed' }],
    [409, { error: 'plugin_unlisted' }, { kind: 'plugin-unlisted' }],
    [409, { error: 'plugin_not_synced' }, { kind: 'plugin-not-synced' }],
    [409, { error: 'marketplace_in_use', plugins }, { kind: 'marketplace-in-use', plugins }],
    [409, { error: 'plugin_needed', plugins }, { kind: 'plugin-needed', plugins }],
    [400, { error: 'invalid_request' }, { kind: 'unavailable' }],
    [422, { error: 'invalid_plugin', problems: 'x' }, { kind: 'invalid-plugin', problems: [] }],
    [409, { error: 'plugin_needed', plugins: [1] }, { kind: 'plugin-needed', plugins: [] }],
  ])('%d %j', async (status, body, failure) => {
    expect(
      await harness({ status, body }).service.install(SPROCKET, 'm-1', 'review-kit', approval),
    ).toEqual(failure);
  });
});

describe('what the page is handed', () => {
  it('takes a plugin nobody may see inside, and none it can’t read', async () => {
    const read = (plugin: unknown) =>
      harness({ status: 200, body: { plugins: [plugin] } }).service.available(SPROCKET);
    const unseen = { ...available, counts: null, serverHosts: [] };
    expect(await read(unseen)).toEqual({ kind: 'loaded', plugins: [unseen] });
    for (const plugin of [
      { ...available, counts: { skills: 1 } },
      { ...available, counts: undefined },
      { ...available, serverHosts: [7] },
      { ...available, source: { kind: 'npm' } },
      { ...available, state: 'maybe' },
      { ...available, marketplaceId: null },
    ]) {
      expect(await read(plugin)).toEqual({ kind: 'unavailable' });
    }
  });

  it('is never half an answer', async () => {
    const { skills: _skills, ...withoutSkills } = view.components;
    for (const body of [
      { ...view, components: withoutSkills },
      { ...view, gitHub: 'perhaps' },
      { ...view, plugins: [{ ...summary, counts: { skills: 1 } }] },
      { ...view, marketplaces: [{ ...marketplace, problems: null }] },
      { ...view, marketplaces: [{ ...marketplace, syncState: 'stuck' }] },
      { ...view, marketplaces: [{ ...marketplace, nextSyncAt: 7 }] },
      { ...view, marketplaces: [{ ...marketplace, syncWaiting: undefined }] },
      { ...view, marketplaces: [{ ...marketplace, readCount: null }] },
      { ...view, components: { ...view.components, mcpServers: [{ ...row, name: 'x' }] } },
    ]) {
      expect(await harness({ status: 200, body }).service.load(SPROCKET)).toEqual({
        kind: 'unavailable',
      });
    }
    expect(
      await harness({
        status: 200,
        body: { ...detail, entries: [{ ...detail.entries[0], source: { kind: 'npm' } }] },
      }).service.loadMarketplace(SPROCKET, 'm-1'),
    ).toEqual({ kind: 'unavailable' });
    expect(
      await harness({
        status: 200,
        body: { ...detail, entries: [{ ...detail.entries[0], state: 'maybe' }] },
      }).service.loadMarketplace(SPROCKET, 'm-1'),
    ).toEqual({ kind: 'unavailable' });
    for (const body of [
      { ...preview, plugins: [] },
      { ...preview, plugins: [{ ...previewed, commit: null }] },
      { ...preview, missing: undefined },
      { ...preview, marketplaceRepository: undefined },
      { ...preview, plugins: [{ ...previewed, uncheckedCommit: undefined }] },
      ...[
        undefined,
        { ...carried, digest: '' },
        { ...carried, refused: undefined },
        { ...carried, shared: undefined },
        { ...carried, shared: [{ ...file('a.md', 'a'), text: undefined }] },
        { ...carried, skills: [{ ...carried.skills[0], files: undefined }] },
        { ...carried, skills: [{ ...carried.skills[0], withheld: '1' }] },
      ].map((other) => ({ ...preview, plugins: [{ ...previewed, carried: other }] })),
    ]) {
      expect(
        await harness({ status: 200, body }).service.preview(SPROCKET, 'm-1', 'review-kit'),
      ).toEqual({ kind: 'unavailable' });
    }
    const { changes } = updatePreview;
    for (const other of [
      { ...changes, added: [{ kind: 'theme', name: 'x' }] },
      { ...changes, carried: undefined },
      ...[
        { unchanged: undefined },
        { beforeUnknown: undefined },
        { facts: [{ what: 'colour', from: 'a', to: 'b' }] },
        { skills: [{ path: 'skills/review', from: null, to: null }] },
        { skills: [{ path: 'skills/review', from: null, to: { name: 'review' } }] },
        {
          skills: [
            {
              path: 'skills/review',
              from: null,
              to: { name: 'review', description: '', personOnly: false },
            },
          ],
        },
        { files: { added: [], removed: [] } },
        // A file listed as changed whose new text did not come: nothing to approve by.
        { files: { ...changes.carried.files, added: ['gone.md'] } },
        {
          files: {
            ...changes.carried.files,
            changed: [{ path: 'gone.md', was: file('gone.md', 'a') }],
          },
        },
      ].map((part) => ({ ...changes, carried: { ...changes.carried, ...part } })),
    ]) {
      expect(
        await harness({
          status: 200,
          body: { ...updatePreview, changes: other },
        }).service.previewUpdate(SPROCKET, 'i-1'),
      ).toEqual({ kind: 'unavailable' });
    }
    for (const other of [{ notGiven: undefined }, { given: undefined }, { given: 'perhaps' }]) {
      expect(
        await harness({
          status: 200,
          body: { ...plugin, ...other },
        }).service.loadPlugin(SPROCKET, 'i-1'),
      ).toEqual({ kind: 'unavailable' });
    }
    expect(
      await harness({
        status: 200,
        body: { ...plugin, skills: [{ ...skill, text: 1 }] },
      }).service.loadPlugin(SPROCKET, 'i-1'),
    ).toEqual({ kind: 'unavailable' });
  });
});
