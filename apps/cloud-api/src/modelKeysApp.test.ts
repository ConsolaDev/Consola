import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROUTES } from './compose.js';
import { startApi } from './testing/harness.js';
import type { Harness, Member } from './testing/harness.js';

// Model keys' routes on the app as `main.ts` composes it (`startApi`, through `composeApi`):
// read, set and remove a workspace's key for a harness, and that no answer or log line holds one.

/** 32 bytes in base64, for these tests only. */
const SECRETS_KEY = 'c3Byb2NrZXQtY29ubmVjdGlvbi1zZWNyZXRzLWtleSE=';
/** A stand-in for a customer's key: never a real one. */
const KEY = 'sk-ant-sprocket-0123456789';

let harness: Harness;

/** Every line the app logged, whatever the level, as `console` would print it. */
let logged: string[];

beforeEach(() => {
  logged = [];
  answered.length = 0;
  for (const level of ['error', 'warn', 'log', 'info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(format(...args));
    });
  }
});

afterEach(async () => {
  // No answer and no logged line, in any test, holds the key.
  for (const text of answered) expect(text).not.toContain(KEY);
  for (const line of logged) expect(line).not.toContain(KEY);
  expect(harness.logged.text()).not.toContain(KEY);
  vi.restoreAllMocks();
  await harness.close();
});

async function start(on = true) {
  harness = await startApi({ environment: on ? { CONNECTION_SECRETS_KEY: SECRETS_KEY } : {} });
}

type ContractResponse = {
  content?: { 'application/json': { schema: { safeParse(value: unknown): { error?: unknown } } } };
};

/** Every body answered, as text, so a test can search them for a key. */
const answered: string[] = [];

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
    const parsed = declared?.content?.['application/json'].schema.safeParse(body);
    expect(parsed?.error, `${method} ${path} ${response.status} matches`).toBeUndefined();
  }
  expect(response.headers.get('cache-control')).toBe('no-store');
  // `any`: the tests read bodies by their fields.
  return { status: response.status, body: body as any };
}

const LIST = '/api/model-keys';
const ONE = '/api/model-keys/{harness}';

async function ask(
  method: 'GET' | 'PUT' | 'DELETE',
  route: string,
  path: string,
  who: Member,
  body?: unknown,
) {
  const response = await harness.app.request(path, {
    method,
    headers: who.headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return answerOf(method, route, response);
}

const put = (who: Member, name: string, body: unknown) =>
  ask('PUT', ONE, `/api/model-keys/${name}`, who, body);

describe('model keys routes', () => {
  it('sets, lists and removes a key, and never answers it', async () => {
    await start();
    const owner = await harness.member('owner');

    const before = await ask('GET', LIST, LIST, owner);
    expect(before.status).toBe(200);
    expect(before.body).toEqual({
      configured: true,
      canManage: true,
      keys: [
        { harness: 'claude', state: 'not_set', setAt: null },
        { harness: 'codex', state: 'not_set', setAt: null },
      ],
    });

    const set = await put(owner, 'claude', { key: KEY });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ harness: 'claude', state: 'set' });
    expect(typeof set.body.setAt).toBe('number');

    const after = await ask('GET', LIST, LIST, owner);
    expect(after.body.keys[0]).toEqual(set.body);

    const gone = await ask('DELETE', ONE, '/api/model-keys/claude', owner);
    expect(gone.status).toBe(204);
    const again = await ask('DELETE', ONE, '/api/model-keys/claude', owner);
    expect(again.status).toBe(204);
    expect((await ask('GET', LIST, LIST, owner)).body.keys[0].state).toBe('not_set');
  });

  it('says no-store to a request the caller check refuses', async () => {
    await start();
    const owner = await harness.member('owner');
    const signedOut = await harness.app.request(LIST);
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get('cache-control')).toBe('no-store');
    const withoutWorkspace = new Headers(owner.headers);
    withoutWorkspace.delete('x-consola-workspace');
    const noWorkspace = await harness.app.request(LIST, { headers: withoutWorkspace });
    expect(noWorkspace.status).toBe(400);
    expect(noWorkspace.headers.get('cache-control')).toBe('no-store');
  });

  it('lets a member read and refuses their changes', async () => {
    await start();
    const owner = await harness.member('owner');
    const member = await harness.member('member', { workspace: owner.workspaceId });
    await put(owner, 'codex', { key: KEY });

    const read = await ask('GET', LIST, LIST, member);
    expect(read.body).toMatchObject({ canManage: false });
    expect(read.body.keys[1].state).toBe('set');

    const refused = await put(member, 'claude', { key: KEY });
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ error: 'not_allowed' });
    expect((await ask('DELETE', ONE, '/api/model-keys/codex', member)).status).toBe(403);
    const left = await ask('GET', LIST, LIST, owner);
    expect(left.body.keys.map((key: { state: string }) => key.state)).toEqual(['not_set', 'set']);
  });

  it('names what is wrong with a key, and refuses what is not a key body', async () => {
    await start();
    const owner = await harness.member('owner');

    const short = await put(owner, 'claude', { key: 'x' });
    expect(short.status).toBe(400);
    expect(short.body).toEqual({ error: 'invalid_key', problem: 'too_short' });

    const spaced = await put(owner, 'claude', { key: 'has a space in it' });
    expect(spaced.body).toEqual({ error: 'invalid_key', problem: 'not_text' });

    for (const bad of [{}, { key: 5 }]) {
      const refused = await put(owner, 'claude', bad);
      expect(refused.status).toBe(400);
    }
    expect((await put(owner, 'claude', { key: 5 })).body).toEqual({ error: 'invalid_request' });
    expect((await put(owner, 'gemini', { key: KEY })).body).toEqual({ error: 'invalid_request' });
    expect((await ask('DELETE', ONE, '/api/model-keys/gemini', owner)).status).toBe(400);
  });

  it('answers 503 to a change when the deployment has no secrets key', async () => {
    await start(false);
    const owner = await harness.member('owner');
    const read = await ask('GET', LIST, LIST, owner);
    expect(read.body.configured).toBe(false);
    const refused = await put(owner, 'claude', { key: KEY });
    expect(refused.status).toBe(503);
    expect(refused.body).toEqual({ error: 'keys_not_configured' });
    expect((await ask('DELETE', ONE, '/api/model-keys/claude', owner)).status).toBe(503);
  });
});
