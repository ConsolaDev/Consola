import { describe, expect, it } from 'vitest';
import type { ModelKeys } from '../domain/modelKeys';
import { createModelKeysService } from './modelKeys';

const SPROCKET = { id: 'ws-sprocket' };
const KEY = 'sk-ant-sprocket-0123456789';

const list: ModelKeys = {
  configured: true,
  canManage: true,
  keys: [
    { harness: 'claude', state: 'set', setAt: 1_796_472_000 },
    { harness: 'codex', state: 'not_set', setAt: null },
  ],
};

type Reply = { status: number; body?: unknown };
type Seen = {
  method: string;
  path: string;
  url: string;
  workspace: string | null;
  headers: string;
  body: string;
};

const json = ({ status, body }: Reply) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });

function harness(routes: Record<string, Reply> = {}) {
  const seen: Seen[] = [];
  const service = createModelKeysService({
    baseUrl: 'http://web.test',
    fetch: async (incoming) => {
      const entry = {
        method: incoming.method,
        path: new URL(incoming.url).pathname,
        url: incoming.url,
        workspace: incoming.headers.get('x-consola-workspace'),
        headers: JSON.stringify([...incoming.headers.entries()]),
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
  it('loads the keys’ states for the workspace the page shows', async () => {
    const { service, seen } = harness({ 'GET /api/model-keys': { status: 200, body: list } });
    expect(await service.load(SPROCKET)).toEqual({ kind: 'loaded', keys: list });
    expect(seen[0]?.workspace).toBe('ws-sprocket');
  });

  it('skips an entry of a harness or state it does not know, and keeps the rest', async () => {
    const newer = {
      ...list,
      keys: [
        ...list.keys,
        { harness: 'gemini', state: 'set', setAt: 1 },
        { harness: 'claude', state: 'revoked', setAt: null },
      ],
    };
    const { service } = harness({ 'GET /api/model-keys': { status: 200, body: newer } });
    expect(await service.load(SPROCKET)).toEqual({ kind: 'loaded', keys: list });
    const bad = harness({
      'GET /api/model-keys': {
        status: 200,
        body: { ...list, keys: [{ harness: 'claude', state: 'set', setAt: 'x' }] },
      },
    });
    expect(await bad.service.load(SPROCKET)).toEqual({ kind: 'unavailable' });
  });

  it('is unavailable for an answer it does not expect, and for a failed call', async () => {
    const odd = harness({ 'GET /api/model-keys': { status: 200, body: { keys: 'none' } } });
    expect(await odd.service.load(SPROCKET)).toEqual({ kind: 'unavailable' });
    const missing = harness();
    expect(await missing.service.load(SPROCKET)).toEqual({ kind: 'unavailable' });
  });

  it('says a switched workspace', async () => {
    const { service } = harness({
      'GET /api/model-keys': { status: 409, body: { error: 'workspace_switched' } },
    });
    expect(await service.load(SPROCKET)).toEqual({ kind: 'switched' });
  });
});

describe('set', () => {
  const path = 'PUT /api/model-keys/claude';

  it('sends the key once, in the body, and answers the key’s view', async () => {
    const view = { harness: 'claude', state: 'set', setAt: 1_796_472_000 };
    const { service, seen } = harness({ [path]: { status: 200, body: view } });
    expect(await service.set(SPROCKET, 'claude', KEY)).toEqual({ kind: 'saved', key: view });
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ key: KEY });
    expect(seen[0]?.workspace).toBe('ws-sprocket');
    expect(seen[0]?.url).not.toContain(KEY);
    expect(seen[0]?.headers).not.toContain(KEY);
  });

  it('maps a refused key to its problem', async () => {
    const { service } = harness({
      [path]: { status: 400, body: { error: 'invalid_key', problem: 'too_short' } },
    });
    expect(await service.set(SPROCKET, 'claude', 'short')).toEqual({
      kind: 'invalid',
      problem: 'too_short',
    });
  });

  it('maps 403, 503 and a switched workspace', async () => {
    const forbidden = harness({ [path]: { status: 403, body: { error: 'not_allowed' } } });
    expect(await forbidden.service.set(SPROCKET, 'claude', KEY)).toEqual({ kind: 'not-allowed' });
    const off = harness({ [path]: { status: 503, body: { error: 'keys_not_configured' } } });
    expect(await off.service.set(SPROCKET, 'claude', KEY)).toEqual({ kind: 'not-configured' });
    const switched = harness({ [path]: { status: 409, body: { error: 'workspace_switched' } } });
    expect(await switched.service.set(SPROCKET, 'claude', KEY)).toEqual({ kind: 'switched' });
  });

  it('is unavailable for anything else', async () => {
    const { service } = harness({ [path]: { status: 500, body: { error: 'boom' } } });
    expect(await service.set(SPROCKET, 'claude', KEY)).toEqual({ kind: 'unavailable' });
  });
});

describe('remove', () => {
  const path = 'DELETE /api/model-keys/codex';

  it('removes a key', async () => {
    const { service, seen } = harness({ [path]: { status: 204 } });
    expect(await service.remove(SPROCKET, 'codex')).toEqual({ kind: 'removed' });
    expect(seen[0]?.workspace).toBe('ws-sprocket');
  });

  it('maps 403 and 503', async () => {
    const forbidden = harness({ [path]: { status: 403, body: { error: 'not_allowed' } } });
    expect(await forbidden.service.remove(SPROCKET, 'codex')).toEqual({ kind: 'not-allowed' });
    const off = harness({ [path]: { status: 503, body: { error: 'keys_not_configured' } } });
    expect(await off.service.remove(SPROCKET, 'codex')).toEqual({ kind: 'not-configured' });
  });
});
