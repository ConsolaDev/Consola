import { describe, expect, it } from 'vitest';
import type {
  AvailablePlugin,
  PluginApproval,
  PluginCarried,
  PluginDetail,
  PluginInstalled,
  PluginPreview,
  PluginReading,
  PluginSource,
  PluginSourceDetail,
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
  sourceId: 'm-1',
  repository: REPOSITORY,
  commit: COMMIT,
  installedAt: '2026-12-01T10:00:00.000Z',
  installedBy: 'p-1',
  updateAvailable: null,
  counts,
  problems: 0,
};
const source: PluginSource = {
  sourceId: 'm-1',
  kind: 'private',
  repository: REPOSITORY,
  title: 'Sprocket',
  description: 'Sprocket’s plugins.',
  pluginCount: 1,
  readCount: 1,
  problems: [{ path: 'plugins/x', message: 'No such folder.' }],
  syncState: 'failed',
  syncWaiting: false,
  syncedAt: '2026-12-01T10:00:00.000Z',
  syncProblem: 'GitHub didn’t answer.',
  nextSyncAt: '2026-12-02T14:00:00.000Z',
};
const list: PluginSource = {
  ...source,
  sourceId: 'claude',
  kind: 'list',
  readCount: null,
  syncState: 'syncing',
  syncedAt: null,
};
const reading: PluginReading = {
  state: 'waiting',
  problem: null,
  resumesAt: '2026-12-02T14:05:00.000Z',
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
  sourceId: 'm-1',
  source: 'Sprocket',
  listRepository: REPOSITORY,
  listCommit: COMMIT,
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
  listCommit: COMMIT,
  plugins: { 'review-kit': { commit: COMMIT, digest: carried.digest } },
};
const updated: PluginUpdated = { updated: [summary], added: [], missing: [] };
const plugin: PluginDetail = {
  ...summary,
  canManage: true,
  keywords: [],
  source: 'Sprocket',
  path: 'plugins/review-kit',
  listRepository: REPOSITORY,
  uncheckedCommit: null,
  given: 'given',
  notGiven: null,
  dependencies: [],
  neededBy: [],
  ...parts,
  problemList: [],
};
const row = { installId: 'i-1', plugin: 'Review kit', source: 'Sprocket' };
const { files: _files, text: _text, ...skillRow } = skill;
const available: AvailablePlugin = {
  sourceId: 'm-1',
  name: 'review-kit',
  title: 'Review kit',
  description: 'Reviews a pull request.',
  keywords: ['review'],
  place: { kind: 'path', path: 'plugins/review-kit' },
  installId: null,
  state: 'ready',
  commit: COMMIT,
  problem: null,
  counts: summary.counts,
  serverHosts: ['mcp.sprocket.example'],
};
const detail: PluginSourceDetail = {
  canManage: true,
  source: { ...list, kind: 'link', path: 'plugins/review-kit', ref: 'v2' },
  plugins: [available, { ...available, name: 'far', state: 'not_read', commit: null }],
};
const view: PluginsView = {
  canManage: true,
  gitHub: 'connected',
  sources: [list, source],
  plugins: [summary],
  components: {
    skills: [{ ...row, ...skillRow }],
    mcpServers: [{ ...row, ...server }],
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
      name: 'lookUpLink',
      run: (service) => service.lookUpLink(SPROCKET, ` ${REPOSITORY} `),
      sends: { method: 'POST', path: '/api/plugin-links', body: { link: REPOSITORY } },
      reply: { status: 200, body: detail },
      answers: { kind: 'found', found: detail },
    },
    {
      name: 'source',
      run: (service) => service.source(SPROCKET, 'm-1'),
      sends: { method: 'GET', path: '/api/plugin-sources/m-1' },
      reply: { status: 200, body: detail },
      answers: { kind: 'loaded', detail },
    },
    {
      name: 'read',
      run: (service) => service.read(SPROCKET, 'm-1', 'review-kit'),
      sends: { method: 'POST', path: '/api/plugin-sources/m-1/plugins/review-kit/read' },
      reply: { status: 200, body: reading },
      answers: { kind: 'asked', reading },
    },
    {
      name: 'sync',
      run: (service) => service.sync(SPROCKET, 'm-1'),
      sends: { method: 'POST', path: '/api/plugin-sources/m-1/sync' },
      reply: { status: 200, body: source },
      answers: { kind: 'synced', source },
    },
    {
      name: 'removeSource',
      run: (service) => service.removeSource(SPROCKET, 'm-1'),
      sends: { method: 'DELETE', path: '/api/plugin-sources/m-1' },
      reply: { status: 204 },
      answers: { kind: 'removed' },
    },
    {
      name: 'preview',
      run: (service) => service.preview(SPROCKET, 'm-1', 'review-kit'),
      sends: { method: 'GET', path: '/api/plugin-sources/m-1/plugins/review-kit' },
      reply: { status: 200, body: preview },
      answers: { kind: 'loaded', preview },
    },
    {
      name: 'install',
      run: (service) => service.install(SPROCKET, 'm-1', 'review-kit', approval),
      sends: {
        method: 'POST',
        path: '/api/plugin-sources/m-1/plugins/review-kit/install',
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
    [404, { error: 'source_not_found' }, { kind: 'source-not-found' }],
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
    [400, { error: 'invalid_source', problems }, { kind: 'invalid-source', problems }],
    [422, { error: 'invalid_plugin', problems }, { kind: 'invalid-plugin', problems }],
    [409, { error: 'plugin_moved' }, { kind: 'plugin-moved' }],
    [409, { error: 'already_installed' }, { kind: 'already-installed' }],
    [409, { error: 'plugin_unlisted' }, { kind: 'plugin-unlisted' }],
    [409, { error: 'plugin_not_read' }, { kind: 'plugin-not-read' }],
    [409, { error: 'source_in_use', plugins }, { kind: 'source-in-use', plugins }],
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
      { ...available, place: { kind: 'npm' } },
      { ...available, place: { kind: 'github', repository: REPOSITORY, path: 7 } },
      { ...available, state: 'maybe' },
      { ...available, sourceId: null },
      { ...available, state: 'pending' },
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
      { ...view, sources: undefined },
      { ...view, sources: [{ ...source, kind: 'other' }] },
      { ...view, sources: [{ ...source, problems: null }] },
      { ...view, sources: [{ ...source, syncState: 'stuck' }] },
      { ...view, sources: [{ ...source, nextSyncAt: 7 }] },
      { ...view, sources: [{ ...source, syncWaiting: undefined }] },
      { ...view, sources: [{ ...source, readCount: 'all' }] },
      { ...view, sources: [{ ...source, path: 7 }] },
      { ...view, components: { ...view.components, mcpServers: [{ ...row, name: 'x' }] } },
    ]) {
      expect(await harness({ status: 200, body }).service.load(SPROCKET)).toEqual({
        kind: 'unavailable',
      });
    }
    for (const body of [
      { ...detail, plugins: [{ ...available, place: { kind: 'npm' } }] },
      { ...detail, plugins: [{ ...available, state: 'maybe' }] },
      { ...detail, source: { ...source, kind: 'other' } },
    ]) {
      const { service } = harness({ status: 200, body });
      expect(await service.source(SPROCKET, 'm-1')).toEqual({ kind: 'unavailable' });
      expect(await service.lookUpLink(SPROCKET, REPOSITORY)).toEqual({ kind: 'unavailable' });
    }
    for (const body of [
      { ...reading, state: 'perhaps' },
      { ...reading, resumesAt: 5 },
      { state: 'ready' },
    ]) {
      expect(
        await harness({ status: 200, body }).service.read(SPROCKET, 'm-1', 'review-kit'),
      ).toEqual({ kind: 'unavailable' });
    }
    for (const body of [
      { ...preview, plugins: [] },
      { ...preview, plugins: [{ ...previewed, commit: null }] },
      { ...preview, missing: undefined },
      { ...preview, listRepository: undefined },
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
