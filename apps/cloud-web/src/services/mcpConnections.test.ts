import { describe, expect, it } from 'vitest';
import type {
  FactoryMcpConnections,
  McpConnection,
  McpConnections,
} from '../domain/mcpConnections';
import type { McpDraft } from '../domain/mcpConnections';
import { createMcpConnectionsService } from './mcpConnections';

const SPROCKET = { id: 'ws-sprocket' };

const tracker: McpConnection = {
  connectionId: 'c-1',
  name: 'tracker',
  displayName: 'Tracker',
  url: 'https://mcp.sprocket.example/mcp',
  header: 'authorization',
  scheme: 'bearer',
  auth: 'api_key',
  actsAs: null,
  owner: { kind: 'workspace' },
  health: 'ok',
  reconnectReason: null,
  tools: {
    names: [{ name: 'list', readOnly: true }],
    checkedAt: '2026-11-29T10:00:00.000Z',
    changed: false,
  },
  grants: [{ factoryId: 'f-1', access: 'read' }],
};
const list: McpConnections = { canManage: true, relayConfigured: true, connections: [tracker] };
const view: FactoryMcpConnections = {
  canManage: true,
  connections: [{ ...tracker, access: 'read', shadowed: false }],
  agents: [],
};
const draft: McpDraft = {
  name: 'tracker',
  displayName: 'Tracker',
  url: 'https://mcp.sprocket.example/mcp',
  header: '',
  scheme: 'bearer',
  auth: 'api_key',
  apiKey: 'sk-secret-1',
  owner: { kind: 'workspace' },
  grants: [{ factoryId: 'f-1', access: 'read' }],
};

type Reply = { status: number; body?: unknown };
type Seen = { method: string; path: string; workspace: string | null; body: string };

const json = ({ status, body }: Reply) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });

function harness(routes: Record<string, Reply> = {}) {
  const seen: Seen[] = [];
  const service = createMcpConnectionsService({
    baseUrl: 'http://web.test',
    fetch: async (incoming) => {
      const entry = {
        method: incoming.method,
        path: new URL(incoming.url).pathname,
        workspace: incoming.headers.get('x-consola-workspace'),
        body: await incoming.text(),
      };
      seen.push(entry);
      return json(
        routes[`${entry.method} ${entry.path}`] ?? { status: 404, body: { error: 'not_found' } },
      );
    },
  });
  return { service, seen };
}

describe('load', () => {
  it('loads the workspace’s connections for the workspace the page shows', async () => {
    const { service, seen } = harness({ 'GET /api/mcp-connections': { status: 200, body: list } });
    expect(await service.load(SPROCKET)).toEqual({ kind: 'loaded', connections: list });
    expect(seen[0]?.workspace).toBe('ws-sprocket');
  });

  it('reads the caller’s refusals and an unexpected answer', async () => {
    expect(
      await harness({
        'GET /api/mcp-connections': { status: 409, body: { error: 'workspace_switched' } },
      }).service.load(SPROCKET),
    ).toEqual({ kind: 'switched' });
    expect(
      await harness({
        'GET /api/mcp-connections': { status: 200, body: { nope: 1 } },
      }).service.load(SPROCKET),
    ).toEqual({ kind: 'unavailable' });
  });
});

describe('add', () => {
  it('adds one and never keeps its key', async () => {
    const { service, seen } = harness({
      'POST /api/mcp-connections': { status: 201, body: tracker },
    });
    const answer = await service.add(SPROCKET, draft);
    expect(answer).toEqual({ kind: 'added', connection: tracker });
    expect(JSON.stringify(answer)).not.toContain('sk-secret-1');
    const sent = JSON.parse(seen[0]?.body ?? '{}');
    expect(sent.apiKey).toBe('sk-secret-1');
    expect(sent.header).toBeUndefined();
    expect(sent.grants).toEqual([{ factoryId: 'f-1', access: 'read' }]);
  });

  it('maps 409 name_taken', async () => {
    const { service } = harness({
      'POST /api/mcp-connections': { status: 409, body: { error: 'name_taken' } },
    });
    expect(await service.add(SPROCKET, draft)).toEqual({ kind: 'name-taken' });
  });

  it('maps 400 invalid_connection problems onto fields', async () => {
    const { service } = harness({
      'POST /api/mcp-connections': {
        status: 400,
        body: {
          error: 'invalid_connection',
          problems: [{ field: 'url', message: 'Use an `https` address.' }],
        },
      },
    });
    expect(await service.add(SPROCKET, draft)).toEqual({
      kind: 'invalid',
      messages: { url: 'Use an `https` address.' },
    });
  });

  it('says who may not, and that connections are off', async () => {
    expect(
      await harness({
        'POST /api/mcp-connections': { status: 403, body: { error: 'not_allowed' } },
      }).service.add(SPROCKET, draft),
    ).toEqual({ kind: 'not-allowed' });
    expect(
      await harness({
        'POST /api/mcp-connections': { status: 503, body: { error: 'connections_not_configured' } },
      }).service.add(SPROCKET, draft),
    ).toEqual({ kind: 'not-configured' });
  });
});

describe('edit, grants, check and remove', () => {
  it('edits only what changed, and keeps the key when none is given', async () => {
    const { service, seen } = harness({
      'PATCH /api/mcp-connections/c-1': { status: 200, body: tracker },
    });
    await service.edit(SPROCKET, 'c-1', { displayName: 'Tracker 2', apiKey: '', url: undefined });
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual({ displayName: 'Tracker 2' });
  });

  it('never sends a blank header', async () => {
    const { service, seen } = harness({
      'PATCH /api/mcp-connections/c-1': { status: 200, body: tracker },
    });
    await service.edit(SPROCKET, 'c-1', { header: '  ', displayName: 'T' });
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual({ displayName: 'T' });
  });

  it('puts a form message in when no field matched', async () => {
    const { service } = harness({
      'PATCH /api/mcp-connections/c-1': {
        status: 400,
        body: { error: 'invalid_connection', problems: [] },
      },
    });
    const answer = await service.edit(SPROCKET, 'c-1', { url: 'https://x.example' });
    expect(answer.kind).toBe('invalid');
    expect('messages' in answer && answer.messages.form).toContain('Check');
  });

  it('sets grants', async () => {
    const { service, seen } = harness({
      'PUT /api/mcp-connections/c-1/grants': { status: 200, body: tracker },
    });
    expect(
      await service.setGrants(SPROCKET, 'c-1', [{ factoryId: 'f-1', access: 'write' }]),
    ).toEqual({
      kind: 'granted',
      connection: tracker,
    });
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual({
      grants: [{ factoryId: 'f-1', access: 'write' }],
    });
  });

  it('checks, and maps the relay’s 503s', async () => {
    const check = (status: number, body: unknown) =>
      harness({ 'POST /api/mcp-connections/c-1/check': { status, body } }).service.check(
        SPROCKET,
        'c-1',
      );
    expect(await check(200, tracker)).toEqual({ kind: 'checked', connection: tracker });
    expect(await check(503, { error: 'relay_not_configured' })).toEqual({
      kind: 'relay-not-configured',
    });
    expect(await check(503, { error: 'relay_unavailable' })).toEqual({ kind: 'relay-unavailable' });
    expect(await check(503, { error: 'connections_not_configured' })).toEqual({
      kind: 'not-configured',
    });
    expect(await check(404, { error: 'connection_not_found' })).toEqual({ kind: 'not-found' });
  });

  it('removes', async () => {
    const { service } = harness({ 'DELETE /api/mcp-connections/c-1': { status: 204 } });
    expect(await service.remove(SPROCKET, 'c-1')).toEqual({ kind: 'removed' });
  });
});

describe('loadForFactory', () => {
  it('reads the factory’s view', async () => {
    const { service, seen } = harness({
      'GET /api/factories/f-1/mcp-connections': { status: 200, body: view },
    });
    expect(await service.loadForFactory(SPROCKET, 'f-1')).toEqual({ kind: 'found', view });
    expect(seen[0]?.workspace).toBe('ws-sprocket');
  });

  it('says a factory is gone', async () => {
    const { service } = harness({
      'GET /api/factories/f-1/mcp-connections': {
        status: 404,
        body: { error: 'factory_not_found' },
      },
    });
    expect(await service.loadForFactory(SPROCKET, 'f-1')).toEqual({ kind: 'not-found' });
  });
});

describe('signing in (CON-270)', () => {
  it('adds a connection that signs in with no key and no header', async () => {
    const { service, seen } = harness({
      'POST /api/mcp-connections': { status: 201, body: { ...tracker, auth: 'oauth' } },
    });
    await service.add(SPROCKET, {
      ...draft,
      auth: 'oauth',
      apiKey: 'typed-then-dropped',
      header: 'x-key',
    });
    const sent = JSON.parse(seen[0]?.body ?? '{}');
    expect(sent).toMatchObject({ auth: 'oauth', apiKey: '' });
    expect(sent.header).toBeUndefined();
    expect(sent.scheme).toBeUndefined();
    expect(seen[0]?.body).not.toContain('typed-then-dropped');
  });

  it('asks whether a server offers a sign-in, and reads why not', async () => {
    const offered = harness({
      'POST /api/mcp-connections/sign-in-options': {
        status: 200,
        body: { offered: true, signInHost: 'auth.sprocket.example', sameSite: false },
      },
    });
    expect(await offered.service.signInOptions(SPROCKET, tracker.url)).toEqual({
      kind: 'offered',
      signInHost: 'auth.sprocket.example',
      sameSite: false,
    });
    expect(JSON.parse(offered.seen[0]?.body ?? '{}')).toEqual({ url: tracker.url });
    expect(offered.seen[0]?.workspace).toBe('ws-sprocket');
    const none = harness({
      'POST /api/mcp-connections/sign-in-options': {
        status: 200,
        body: { offered: false, reason: 'no_pkce' },
      },
    });
    expect(await none.service.signInOptions(SPROCKET, tracker.url)).toEqual({
      kind: 'not-offered',
      reason: 'no_pkce',
    });
    const odd = harness({
      'POST /api/mcp-connections/sign-in-options': {
        status: 200,
        body: { offered: false, reason: 'whatever' },
      },
    });
    expect(await odd.service.signInOptions(SPROCKET, tracker.url)).toEqual({ kind: 'unavailable' });
    const invalid = harness({
      'POST /api/mcp-connections/sign-in-options': {
        status: 400,
        body: { error: 'invalid_address', message: 'Use an `https` address.' },
      },
    });
    expect(await invalid.service.signInOptions(SPROCKET, 'http://x')).toEqual({
      kind: 'invalid',
      message: 'Use an `https` address.',
    });
  });

  it('starts a sign-in with what the person was shown, and reads every way it cannot', async () => {
    const path = 'POST /api/mcp-connections/c-1/sign-in';
    const shown = { url: tracker.url, signInHost: 'auth.sprocket.example', sameSite: true };
    const { service, seen } = harness({
      [path]: { status: 200, body: { url: 'https://auth.sprocket.example/authorize?state=s' } },
    });
    expect(await service.startSignIn(SPROCKET, 'c-1', shown)).toEqual({
      kind: 'started',
      url: 'https://auth.sprocket.example/authorize?state=s',
    });
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual({
      url: tracker.url,
      signInHost: 'auth.sprocket.example',
    });
    for (const [status, body, kind] of [
      [409, { error: 'address_changed' }, { kind: 'address-changed' }],
      [409, { error: 'sign_in_moved' }, { kind: 'sign-in-moved' }],
      [409, { error: 'not_oauth' }, { kind: 'not-oauth' }],
      [
        409,
        { error: 'registration_refused', reason: 'redirect' },
        { kind: 'registration-refused', reason: 'redirect' },
      ],
      [
        409,
        { error: 'no_sign_in', reason: 'needs_public_address' },
        { kind: 'no-sign-in', reason: 'needs_public_address' },
      ],
      [
        409,
        { error: 'no_sign_in', reason: 'unreachable' },
        { kind: 'no-sign-in', reason: 'unreachable' },
      ],
      [409, { error: 'workspace_switched' }, { kind: 'switched' }],
      [429, { error: 'too_many_sign_ins' }, { kind: 'too-many' }],
      [503, { error: 'relay_unavailable' }, { kind: 'relay-unavailable' }],
    ] as const) {
      expect(
        await harness({ [path]: { status, body } }).service.startSignIn(SPROCKET, 'c-1', shown),
      ).toEqual(kind);
    }
  });
});
