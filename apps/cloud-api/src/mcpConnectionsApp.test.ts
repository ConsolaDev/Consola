import { afterEach, describe, expect, it } from 'vitest';
import { ROUTES } from './compose.js';
import { startApi } from './testing/harness.js';
import type { Harness, Member } from './testing/harness.js';

// MCP connections' routes on the app as `main.ts` composes it (`startApi`, through `composeApi`):
// connect, list, change, grant, check and remove a server, and a factory's page of them.

/** 32 bytes in base64, for these tests only. */
const SECRETS_KEY = 'c3Byb2NrZXQtY29ubmVjdGlvbi1zZWNyZXRzLWtleSE=';
/** A stand-in for a customer's API key: never a real one. */
const API_KEY = 'sprocket-mcp-key-7f3a91c2';

let harness: Harness;

afterEach(async () => {
  await harness.close();
});

async function start(on = true) {
  harness = await startApi({ environment: on ? { CONNECTION_SECRETS_KEY: SECRETS_KEY } : {} });
}

type ContractResponse = {
  content: { 'application/json': { schema: { safeParse(value: unknown): { error?: unknown } } } };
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
    const parsed = declared?.content['application/json'].schema.safeParse(body);
    expect(parsed?.error, `${method} ${path} ${response.status} matches`).toBeUndefined();
  }
  // The validator's own 400 (a body of the wrong shape) is the front door's, and holds no key.
  if ((body as { error?: string } | null)?.error !== 'invalid_request') {
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  // `any`: the tests read bodies by their fields.
  return { status: response.status, body: body as any };
}

const LIST = '/api/mcp-connections';
const ONE = '/api/mcp-connections/{connectionId}';
const FACTORY_LIST = '/api/factories/{factoryId}/mcp-connections';

async function ask(
  method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE',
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

const draft = (overrides: Record<string, unknown> = {}) => ({
  name: 'tracker',
  displayName: 'Tracker',
  url: 'https://mcp.sprocket.test/mcp',
  apiKey: API_KEY,
  ...overrides,
});

async function add(who: Member, overrides: Record<string, unknown> = {}) {
  const made = await ask('POST', LIST, LIST, who, draft(overrides));
  expect(made.status).toBe(201);
  return made.body as { connectionId: string };
}

async function factoryOf(owner: Member, teamId?: string, name = 'Code review') {
  let team = teamId;
  if (team === undefined) {
    const teams = await harness.app.request('/api/teams', { headers: owner.headers });
    const { teams: list } = (await teams.json()) as {
      teams: Array<{ id: string; first: boolean }>;
    };
    team = list.find((t) => t.first)?.id ?? '';
  }
  const made = await harness.app.request('/api/factories', {
    method: 'POST',
    headers: owner.headers,
    body: JSON.stringify({ name, teamId: team }),
  });
  expect(made.status).toBe(201);
  return { ...((await made.json()) as { id: string }), teamId: team };
}

describe('MCP connections', () => {
  it('an admin adds a workspace connection and sees it unchecked', async () => {
    await start();
    const owner = await harness.member('owner');
    const admin = await harness.member('admin', { workspace: owner.workspaceId });
    const made = await ask('POST', LIST, LIST, admin, draft());
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      name: 'tracker',
      displayName: 'Tracker',
      url: 'https://mcp.sprocket.test/mcp',
      header: 'authorization',
      scheme: 'bearer',
      owner: { kind: 'workspace' },
      health: 'unchecked',
      tools: null,
      grants: [],
    });
    const list = await ask('GET', LIST, LIST, admin);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ canManage: true, relayConfigured: false });
    expect(list.body.connections.map((c: { name: string }) => c.name)).toEqual(['tracker']);
  });

  it('a member sees it without a key and cannot add one', async () => {
    await start();
    const owner = await harness.member('owner');
    await add(owner);
    const member = await harness.member('member', { workspace: owner.workspaceId });
    const list = await ask('GET', LIST, LIST, member);
    expect(list.body.canManage).toBe(false);
    expect(list.body.connections).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(API_KEY);
    expect(await ask('POST', LIST, LIST, member, draft({ name: 'other' }))).toEqual({
      status: 403,
      body: { error: 'not_allowed' },
    });
  });

  it('a second connection of that name is 409 name_taken', async () => {
    await start();
    const owner = await harness.member('owner');
    await add(owner);
    expect(await ask('POST', LIST, LIST, owner, draft())).toEqual({
      status: 409,
      body: { error: 'name_taken' },
    });
  });

  it('names each problem of a draft, and refuses a body of the wrong shape', async () => {
    await start();
    const owner = await harness.member('owner');
    const invalid = await ask('POST', LIST, LIST, owner, draft({ url: 'ftp://x', apiKey: '' }));
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('invalid_connection');
    expect(invalid.body.problems.map((p: { field: string }) => p.field)).toEqual(['url', 'apiKey']);
    for (const bad of [
      draft({ scheme: 'basic' }),
      draft({ extra: 1 }),
      draft({ apiKey: 'k'.repeat(5000) }),
    ]) {
      expect(await ask('POST', LIST, LIST, owner, bad)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
  });

  it('changes a connection, and its key never comes back', async () => {
    await start();
    const owner = await harness.member('owner');
    const { connectionId } = await add(owner);
    const path = `/api/mcp-connections/${connectionId}`;
    const edited = await ask('PATCH', ONE, path, owner, {
      credentialVersion: 0,
      displayName: 'Issue tracker',
      apiKey: 'sprocket-mcp-key-new-0001',
      shownUrl: draft().url,
    });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ displayName: 'Issue tracker', credentialVersion: 1 });
    // Another admin's form, opened before that edit, changes nothing of it; nor does one that does
    // not say what it saw.
    expect(
      await ask('PATCH', ONE, path, owner, { credentialVersion: 0, displayName: 'A' }),
    ).toEqual({ status: 409, body: { error: 'connection_changed' } });
    expect(await ask('PATCH', ONE, path, owner, { displayName: 'A' })).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(
      await ask('PATCH', ONE, path, owner, {
        credentialVersion: 1,
        apiKey: 'sprocket-mcp-key-new-0002',
        shownUrl: 'https://mcp.cobalt.test/mcp',
      }),
    ).toEqual({ status: 409, body: { error: 'address_changed' } });
    for (const change of [
      { credentialVersion: 1, apiKey: 'sprocket-mcp-key-new-0002' },
      { credentialVersion: 1, url: 'https://mcp.cobalt.test/mcp' },
    ]) {
      expect(await ask('PATCH', ONE, path, owner, change)).toMatchObject({
        status: 400,
        body: { error: 'invalid_connection', problems: [{ field: 'apiKey' }] },
      });
    }
    const gone = { credentialVersion: 1, displayName: 'A' };
    expect((await ask('PATCH', ONE, `${path}x`, owner, gone)).body).toEqual({
      error: 'connection_not_found',
    });
    const renamed = { credentialVersion: 1, name: 'renamed' };
    expect(await ask('PATCH', ONE, path, owner, renamed)).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    const bad = await ask('PATCH', ONE, path, owner, {
      credentialVersion: 1,
      url: 'http://mcp.sprocket.test',
    });
    expect([bad.status, bad.body.error]).toEqual([400, 'invalid_connection']);
  });

  it('grants a connection to a factory and the factory page lists it', async () => {
    await start();
    const owner = await harness.member('owner');
    const factory = await factoryOf(owner);
    const { connectionId } = await add(owner);
    const granted = await ask(
      'PUT',
      `${ONE}/grants`,
      `/api/mcp-connections/${connectionId}/grants`,
      owner,
      { grants: [{ factoryId: factory.id, access: 'write' }] },
    );
    expect(granted.status).toBe(200);
    expect(granted.body.grants).toEqual([{ factoryId: factory.id, access: 'write' }]);

    const page = await ask(
      'GET',
      FACTORY_LIST,
      `/api/factories/${factory.id}/mcp-connections`,
      owner,
    );
    expect(page.status).toBe(200);
    expect(page.body.connections.map((c: any) => [c.name, c.access, c.shadowed])).toEqual([
      ['tracker', 'write', false],
    ]);
    expect(page.body.agents).toEqual([]);

    expect(
      await ask('PUT', `${ONE}/grants`, `/api/mcp-connections/${connectionId}/grants`, owner, {
        grants: [{ factoryId: 'nope', access: 'read' }],
      }),
    ).toEqual({ status: 404, body: { error: 'factory_not_found' } });
    expect(await ask('GET', FACTORY_LIST, '/api/factories/nope/mcp-connections', owner)).toEqual({
      status: 404,
      body: { error: 'factory_not_found' },
    });
  });

  it('a factory’s own connection is granted to that factory alone', async () => {
    await start();
    const owner = await harness.member('owner');
    const factory = await factoryOf(owner);
    const made = await add(owner, { owner: { kind: 'factory', factoryId: factory.id } });
    const list = await ask('GET', LIST, LIST, owner);
    expect(list.body.connections[0]).toMatchObject({
      connectionId: made.connectionId,
      owner: { kind: 'factory', factoryId: factory.id },
      grants: [{ factoryId: factory.id, access: 'read' }],
    });
    const missing = await ask('POST', LIST, LIST, owner, {
      ...draft({ name: 'x' }),
      owner: { kind: 'factory', factoryId: 'nope' },
    });
    expect(missing).toEqual({ status: 404, body: { error: 'factory_not_found' } });
  });

  it('a member never sees a grant to another team’s factory', async () => {
    await start();
    const owner = await harness.member('owner');
    const member = await harness.member('member', { workspace: owner.workspaceId });
    const mine = await factoryOf(owner);
    await harness.app.request(`/api/teams/${mine.teamId}/members/${member.personId}`, {
      method: 'PUT',
      headers: owner.headers,
    });
    const team = await harness.app.request('/api/teams', {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({ name: 'Platform' }),
    });
    const { id: otherTeam } = (await team.json()) as { id: string };
    const theirs = await factoryOf(owner, otherTeam, 'Deploys');
    const { connectionId } = await add(owner);
    await ask('PUT', `${ONE}/grants`, `/api/mcp-connections/${connectionId}/grants`, owner, {
      grants: [
        { factoryId: mine.id, access: 'read' },
        { factoryId: theirs.id, access: 'write' },
      ],
    });
    const own = await add(owner, {
      name: 'deploys',
      owner: { kind: 'factory', factoryId: theirs.id },
    });

    const seen = await ask('GET', LIST, LIST, member);
    expect(seen.body.connections.map((c: any) => c.name)).toEqual(['tracker']);
    expect(seen.body.connections[0].grants).toEqual([{ factoryId: mine.id, access: 'read' }]);
    expect(
      await ask('GET', FACTORY_LIST, `/api/factories/${theirs.id}/mcp-connections`, member),
    ).toEqual({ status: 404, body: { error: 'factory_not_found' } });
    expect(own.connectionId).toBeDefined();
  });

  it('check is 503 relay_not_configured', async () => {
    await start();
    const owner = await harness.member('owner');
    const { connectionId } = await add(owner);
    const path = `/api/mcp-connections/${connectionId}/check`;
    expect(await ask('POST', `${ONE}/check`, path, owner)).toEqual({
      status: 503,
      body: { error: 'relay_not_configured' },
    });
    expect(
      (await ask('POST', `${ONE}/check`, '/api/mcp-connections/nope/check', owner)).status,
    ).toBe(503);
  });

  it('deleting removes it', async () => {
    await start();
    const owner = await harness.member('owner');
    const { connectionId } = await add(owner);
    const path = `/api/mcp-connections/${connectionId}`;
    const member = await harness.member('member', { workspace: owner.workspaceId });
    expect((await ask('DELETE', ONE, path, member)).status).toBe(403);
    expect((await ask('DELETE', ONE, path, owner)).status).toBe(204);
    expect(await ask('DELETE', ONE, path, owner)).toEqual({
      status: 404,
      body: { error: 'connection_not_found' },
    });
    expect((await ask('GET', LIST, LIST, owner)).body.connections).toEqual([]);
  });

  it('without CONNECTION_SECRETS_KEY adding is 503', async () => {
    await start(false);
    const owner = await harness.member('owner');
    expect(await ask('POST', LIST, LIST, owner, draft())).toEqual({
      status: 503,
      body: { error: 'connections_not_configured' },
    });
    const list = await ask('GET', LIST, LIST, owner);
    expect([list.status, list.body.connections]).toEqual([200, []]);
  });

  it('no answer ever holds the key', async () => {
    await start();
    const owner = await harness.member('owner');
    const factory = await factoryOf(owner);
    const { connectionId } = await add(owner);
    const path = `/api/mcp-connections/${connectionId}`;
    await ask('PATCH', ONE, path, owner, {
      credentialVersion: 0,
      apiKey: `${API_KEY}-2`,
      shownUrl: draft().url,
      header: 'x-api-key',
      scheme: 'raw',
    });
    await ask('PUT', `${ONE}/grants`, `${path}/grants`, owner, {
      grants: [{ factoryId: factory.id, access: 'read' }],
    });
    await ask('POST', `${ONE}/check`, `${path}/check`, owner);
    await ask('GET', LIST, LIST, owner);
    await ask('GET', FACTORY_LIST, `/api/factories/${factory.id}/mcp-connections`, owner);
    await ask('POST', LIST, LIST, owner, draft({ apiKey: '' }));
    expect(answered.length).toBeGreaterThan(5);
    for (const text of answered) expect(text).not.toContain('sprocket-mcp-key');
  });
});
