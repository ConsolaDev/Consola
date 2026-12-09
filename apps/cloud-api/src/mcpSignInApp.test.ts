import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import { connectionSignIns } from './company/adapters/persistence/connectionTables.js';
import type { ROUTES } from './compose.js';
import { startApi } from './testing/harness.js';
import type { Harness, Member } from './testing/harness.js';

// Signing in to an MCP server through the app as `main.ts` composes it (`startApi`), with the
// relay's internal door stood in for by a `node:http` server on loopback that answers as the relay
// would: a server whose sign-in is sprocket's tracker's, made up. No test reaches a service.

const SECRETS_KEY = 'c3Byb2NrZXQtY29ubmVjdGlvbi1zZWNyZXRzLWtleSE=';
const RELAY_SECRET = 'sprocket-relay-secret-0123456789abcdef';
const SERVER_URL = 'https://mcp.tracker.example/mcp';
const ISSUER = 'https://auth.tracker.example';
const MCPS = 'http://localhost:5175/?mcp=';

type ContractRoute = (typeof ROUTES)[number];
type DeclaredAnswer = { content?: Record<string, { schema: ZodType }> };

let harness: Harness;
let relay: Server;
/** What the stand-in was asked, by path. */
let asked: Array<{
  path: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}>;

/** The body of `response`, read with the schema the route at `path` declares for its status. */
async function answerOf(method: string, path: string, response: Response): Promise<unknown> {
  const { ROUTES: routes } = await import('./compose.js');
  const route = (routes as readonly ContractRoute[]).find(
    (each) => each.method === method.toLowerCase() && each.path === path,
  );
  if (route === undefined) throw new Error(`${method} ${path} is in no part's contract`);
  const declared = (route.responses as Record<number, DeclaredAnswer>)[response.status];
  expect(declared, `${method} ${path} declares ${response.status}`).toBeDefined();
  const schema = declared?.content?.['application/json']?.schema;
  if (!schema) return undefined;
  return schema.parse(await response.json());
}

/** Every line the app logged from when it is called, and anything a library said on the console. */
function captureLogs(): () => string {
  const from = harness.logged.since();
  const spies = (['log', 'error', 'warn', 'info', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  return () =>
    [from.text(), ...spies.flatMap((spy) => spy.mock.calls.flat().map(String))].join('\n');
}

const DISCOVERED = {
  kind: 'sign_in',
  resource: SERVER_URL,
  issuer: ISSUER,
  authorizationEndpoint: `${ISSUER}/authorize`,
  tokenEndpoint: `${ISSUER}/token`,
  registrationEndpoint: `${ISSUER}/register`,
  revocationEndpoint: `${ISSUER}/revoke`,
  scope: 'tickets:read',
  clientIdMetadataDocument: false,
  issPromised: true,
  authMethods: ['none'],
};

const OFFERED_TOKEN = `${ISSUER}/token`;
/** Where the server has a client id and secret exchanged: a test may move it. */
let offered = OFFERED_TOKEN;

const ANSWERS: Record<string, unknown> = {
  '/internal/probe': {
    kind: 'tools',
    tools: [{ name: 'list_tickets', inputSchema: { type: 'object' }, readOnly: true }],
    toolsHash: 'a'.repeat(64),
  },
  '/internal/oauth/discover': DISCOVERED,
  '/internal/oauth/options': {
    kind: 'options',
    signIn: DISCOVERED,
    clientCredentials: {
      kind: 'offered',
      issuer: ISSUER,
      get tokenEndpoint() {
        return offered;
      },
      revocationEndpoint: `${ISSUER}/revoke`,
      resource: SERVER_URL,
      authMethod: 'client_secret_basic',
    },
  },
  '/internal/oauth/client-credentials': {
    kind: 'tokens',
    accessToken: 'at-service-1',
    refreshToken: null,
    expiresIn: 3600,
  },
  '/internal/oauth/register': {
    kind: 'registered',
    clientId: 'client-sprocket',
    clientSecret: null,
    authMethod: 'none',
    secretExpiresAt: null,
  },
  '/internal/oauth/exchange': {
    kind: 'tokens',
    accessToken: 'at-sprocket-1',
    refreshToken: 'rt-sprocket-1',
    expiresIn: 3600,
  },
  '/internal/oauth/revoke': { kind: 'revoked' },
};

beforeEach(async () => {
  asked = [];
  relay = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const path = request.url ?? '';
      const answer = ANSWERS[path];
      if (request.method !== 'POST' || answer === undefined) {
        response.writeHead(404).end();
        return;
      }
      asked.push({
        path,
        authorization: request.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
      });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  const { port } = relay.address() as AddressInfo;
  harness = await startApi({
    environment: {
      CONNECTION_SECRETS_KEY: SECRETS_KEY,
      RELAY_SECRET,
      RELAY_URL: 'http://127.0.0.1:3300',
      LOCAL_SANDBOXES: 'true',
      RELAY_INTERNAL_URL: `http://127.0.0.1:${port}`,
    },
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await harness.close();
  relay.closeAllConnections();
  await new Promise<void>((resolve) => relay.close(() => resolve()));
});

/** What the relay was asked to revoke, in order. */
const revokedKinds = () =>
  asked.filter((each) => each.path === '/internal/oauth/revoke').map((each) => each.body.tokenKind);

/** The cookie alone, as a browser sends it on a service's redirect back. */
const cookieOf = (headers: Headers): Headers =>
  new Headers({ cookie: headers.get('cookie') ?? '' });

async function addSigningIn(owner: Member): Promise<string> {
  const response = await harness.app.request('/api/mcp-connections', {
    method: 'POST',
    headers: owner.headers,
    body: JSON.stringify({
      name: 'tracker',
      displayName: 'Tracker',
      url: SERVER_URL,
      auth: 'oauth',
    }),
  });
  expect(response.status).toBe(201);
  const added = (await answerOf('POST', '/api/mcp-connections', response)) as {
    connectionId: string;
    auth: string;
    actsAs: string | null;
  };
  expect(added).toMatchObject({ auth: 'oauth', actsAs: null, health: 'unchecked' });
  return added.connectionId;
}

/** What a person is shown of sprocket's tracker before they sign in. */
const SHOWN = { url: SERVER_URL, signInHost: 'auth.tracker.example' };

/** A connection's `credentialVersion`, as the page shows it to `who` now. */
async function versionFor(who: Member, connectionId: string): Promise<number> {
  const listed = await harness.app.request('/api/mcp-connections', { headers: who.headers });
  const { connections = [] } = JSON.parse(await listed.text()) as {
    connections?: Array<{ connectionId: string; credentialVersion: number }>;
  };
  return connections.find((each) => each.connectionId === connectionId)?.credentialVersion ?? 0;
}

async function startAs(
  who: Member,
  connectionId: string,
  shown: Record<string, unknown> = SHOWN,
): Promise<Response> {
  const credentialVersion = await versionFor(who, connectionId);
  return harness.app.request(`/api/mcp-connections/${connectionId}/sign-in`, {
    method: 'POST',
    headers: who.headers,
    body: JSON.stringify({ credentialVersion, ...shown }),
  });
}

/** Starts a sign-in as `who`, and answers the state the sign-in page was sent. */
async function stateFor(who: Member, connectionId: string): Promise<string> {
  const response = await startAs(who, connectionId);
  expect(response.status).toBe(200);
  const { url } = (await answerOf(
    'POST',
    '/api/mcp-connections/{connectionId}/sign-in',
    response,
  )) as {
    url: string;
  };
  expect(new URL(url).origin).toBe(ISSUER);
  return new URL(url).searchParams.get('state') ?? '';
}

/** The service sending the browser back with `query`, the cookie of `who`. */
async function returnFrom(who: Member | null, query: Record<string, string>) {
  const response = await harness.app.request(
    `/api/mcp-connections/oauth/callback?${new URLSearchParams(query).toString()}`,
    { headers: who === null ? new Headers() : cookieOf(who.headers) },
  );
  expect(response.status).toBe(302);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  return response.headers.get('location') ?? '';
}

describe('signing in to an MCP server', () => {
  it('a member is refused, and an owner learns where the server is signed in to', async () => {
    const owner = await harness.member('owner');
    const member = await harness.member('member', { workspace: owner.workspaceId });
    const ask = (who: Member) =>
      harness.app.request('/api/mcp-connections/sign-in-options', {
        method: 'POST',
        headers: who.headers,
        body: JSON.stringify({ url: SERVER_URL }),
      });
    const refused = await ask(member);
    expect(refused.status).toBe(403);
    expect(asked).toEqual([]);
    const answered = await ask(owner);
    expect(await answerOf('POST', '/api/mcp-connections/sign-in-options', answered)).toEqual({
      offered: true,
      signInHost: 'auth.tracker.example',
      sameSite: true,
      clientCredentials: { offered: true, tokenHost: 'auth.tracker.example', sameSite: true },
      apiKey: { header: 'authorization', scheme: 'bearer', known: null },
    });
    expect(asked.map((each) => [each.path, each.authorization])).toEqual([
      ['/internal/oauth/options', `Bearer ${RELAY_SECRET}`],
    ]);
  });

  it('an owner moves a signed-in connection to a service account, and no answer or line holds its secret', async () => {
    const logs = captureLogs();
    const owner = await harness.member('owner');
    const member = await harness.member('member', { workspace: owner.workspaceId });
    const connectionId = await addSigningIn(owner);
    const state = await stateFor(owner, connectionId);
    await returnFrom(owner, { code: 'code-sprocket-1', state, iss: ISSUER });
    const path = '/api/mcp-connections/{connectionId}/credentials';
    const credentialVersion = await versionFor(owner, connectionId);
    const replace = (who: Member, body: Record<string, unknown>) =>
      harness.app.request(`/api/mcp-connections/${connectionId}/credentials`, {
        method: 'PUT',
        headers: who.headers,
        body: JSON.stringify(body),
      });
    const service = {
      auth: 'client_credentials',
      credentialVersion,
      url: SERVER_URL,
      tokenHost: 'auth.tracker.example',
      clientId: 'sprocket-agent',
      clientSecret: 'cs-sprocket-0123456789',
    };
    expect((await replace(member, service)).status).toBe(403);
    const stranger = new Headers(owner.headers);
    stranger.set('origin', 'https://cobalt.example');
    expect((await replace({ ...owner, headers: stranger }, service)).status).toBe(403);
    expect((await replace(owner, { ...service, extra: 1 })).status).toBe(400);
    expect((await replace(owner, { ...service, credentialVersion: undefined })).status).toBe(400);
    const unseen = await replace(owner, { ...service, credentialVersion: credentialVersion - 1 });
    expect(unseen.status).toBe(409);
    expect(await answerOf('PUT', path, unseen)).toEqual({ error: 'connection_changed' });
    const moved = await replace(owner, { ...service, tokenHost: 'auth.cobalt.example' });
    expect(moved.status).toBe(409);
    expect(await answerOf('PUT', path, moved)).toEqual({ error: 'token_host_moved' });
    expect(asked.map((each) => each.path)).not.toContain('/internal/oauth/client-credentials');

    offered = 'https://auth.cobalt.example/token';
    const elsewhere = { ...service, tokenHost: 'auth.cobalt.example', saveAnyway: true };
    const another = await replace(owner, elsewhere);
    expect(another.status).toBe(409);
    expect(await answerOf('PUT', path, another)).toEqual({
      error: 'other_site',
      serverHost: new URL(SERVER_URL).host,
      tokenHost: 'auth.cobalt.example',
    });
    for (const accepts of [false, 'yes', null]) {
      const odd = await replace(owner, { ...elsewhere, acceptsOtherSite: accepts });
      expect(odd.status).toBe(400);
    }
    const addPath = '/api/mcp-connections';
    const add = await harness.app.request(addPath, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        ...{ name: 'tracker-two', displayName: 'Tracker two', url: SERVER_URL },
        ...{ auth: 'client_credentials', clientId: 'sprocket-agent', clientSecret: 'cs-2' },
        tokenHost: 'auth.cobalt.example',
      }),
    });
    expect(add.status).toBe(409);
    expect(await answerOf('POST', addPath, add)).toMatchObject({ error: 'other_site' });
    expect(asked.map((each) => each.path)).not.toContain('/internal/oauth/client-credentials');
    offered = OFFERED_TOKEN;

    const replaced = await replace(owner, service);
    expect(replaced.status).toBe(200);
    expect(replaced.headers.get('cache-control')).toBe('no-store');
    expect(await answerOf('PUT', path, replaced)).toMatchObject({
      connectionId,
      auth: 'client_credentials',
      actsAs: null,
      serviceAccount: {
        clientId: 'sprocket-agent',
        tokenHost: 'auth.tracker.example',
        scope: null,
      },
      health: 'ok',
    });
    await vi.waitFor(() => expect(revokedKinds()).toEqual(['refresh_token', 'access_token']));
    const listed = await harness.app.request('/api/mcp-connections', { headers: owner.headers });
    expect(await listed.text()).not.toMatch(/cs-sprocket|at-service/);
    expect(logs()).not.toMatch(/cs-sprocket|at-service/);
  });

  it('adding and checking say that the token address did not answer', async () => {
    const owner = await harness.member('owner');
    const answers = ANSWERS['/internal/oauth/client-credentials'];
    ANSWERS['/internal/oauth/client-credentials'] = { kind: 'unavailable' };
    try {
      const addPath = '/api/mcp-connections';
      const added = await harness.app.request(addPath, {
        method: 'POST',
        headers: owner.headers,
        body: JSON.stringify({
          name: 'tracker',
          displayName: 'Tracker',
          url: SERVER_URL,
          auth: 'client_credentials',
          tokenHost: 'auth.tracker.example',
          clientId: 'sprocket-agent',
          clientSecret: 'cs-sprocket-0123456789',
        }),
      });
      expect(added.status).toBe(201);
      const connection = (await answerOf('POST', addPath, added)) as { connectionId: string };
      expect(connection).toMatchObject({
        health: 'unreachable',
        reconnectReason: 'token_unreachable',
      });
      const checked = await harness.app.request(
        `/api/mcp-connections/${connection.connectionId}/check`,
        { method: 'POST', headers: owner.headers },
      );
      expect(checked.status).toBe(409);
      expect(await answerOf('POST', '/api/mcp-connections/{connectionId}/check', checked)).toEqual({
        error: 'check_failed',
        reason: 'token_unreachable',
      });
    } finally {
      ANSWERS['/internal/oauth/client-credentials'] = answers;
    }
  });

  it('the eleventh credential tried in ten minutes is refused, and nothing is asked', async () => {
    const owner = await harness.member('owner');
    const connectionId = await addSigningIn(owner);
    const path = '/api/mcp-connections/{connectionId}/credentials';
    const replace = async (apiKey: string) => {
      const answer = await harness.app.request(`/api/mcp-connections/${connectionId}/credentials`, {
        method: 'PUT',
        headers: owner.headers,
        body: JSON.stringify({
          auth: 'api_key',
          credentialVersion: await versionFor(owner, connectionId),
          url: SERVER_URL,
          apiKey,
        }),
      });
      return { status: answer.status, body: await answerOf('PUT', path, answer) };
    };
    for (let tried = 1; tried <= 10; tried += 1) {
      expect((await replace(`sk-sprocket-${tried}`)).status).toBe(200);
    }
    const before = asked.length;
    expect(await replace('sk-sprocket-11')).toEqual({
      status: 429,
      body: { error: 'too_many_tries' },
    });
    expect(asked).toHaveLength(before);
  });

  it('an edit that has a key sent is refused once the address is not the one shown, and asks nothing', async () => {
    const owner = await harness.member('owner');
    const admin = await harness.member('admin', { workspace: owner.workspaceId });
    const moved = 'https://mcp.tracker.example/v2/mcp';
    const addPath = '/api/mcp-connections';
    const added = await harness.app.request(addPath, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        name: 'tracker',
        displayName: 'Tracker',
        url: SERVER_URL,
        apiKey: 'sk-sprocket-1',
      }),
    });
    const { connectionId } = JSON.parse(await added.text()) as { connectionId: string };
    const path = '/api/mcp-connections/{connectionId}';
    const edit = async (who: Member, change: Record<string, unknown>) => {
      const answer = await harness.app.request(`/api/mcp-connections/${connectionId}`, {
        method: 'PATCH',
        headers: who.headers,
        body: JSON.stringify({
          credentialVersion: await versionFor(who, connectionId),
          ...change,
        }),
      });
      return { status: answer.status, body: await answerOf('PATCH', path, answer) };
    };
    // The owner's form is open at the first address as the admin moves the connection.
    const move = { url: moved, apiKey: 'sk-sprocket-2', shownUrl: SERVER_URL };
    expect((await edit(admin, move)).status).toBe(200);
    const probes = () => asked.filter((each) => each.path === '/internal/probe').length;
    const before = probes();
    for (const change of [
      { apiKey: 'sk-sprocket-3' },
      { header: 'x-api-key' },
      { scheme: 'raw' },
      { url: SERVER_URL, apiKey: 'sk-sprocket-3', header: 'x-api-key', scheme: 'raw' },
    ]) {
      expect(await edit(owner, { ...change, shownUrl: SERVER_URL })).toEqual({
        status: 409,
        body: { error: 'address_changed' },
      });
      expect(await edit(owner, change)).toMatchObject({
        status: 400,
        body: { error: 'invalid_connection' },
      });
    }
    expect(probes()).toBe(before);
    const listed = await harness.app.request(addPath, { headers: owner.headers });
    const { connections } = JSON.parse(await listed.text()) as { connections: unknown[] };
    expect(connections).toEqual([
      expect.objectContaining({ url: moved, header: 'authorization', scheme: 'bearer' }),
    ]);
    expect((await edit(owner, { header: 'x-api-key', shownUrl: moved })).status).toBe(200);
    expect(asked.at(-1)).toMatchObject({
      path: '/internal/probe',
      body: { url: moved, headers: { 'x-api-key': 'Bearer sk-sprocket-2' } },
    });
  });

  it('an owner adds a connection that signs in, signs in, and comes back connected, acting as themself', async () => {
    const logs = captureLogs();
    const owner = await harness.member('owner');
    const connectionId = await addSigningIn(owner);
    const state = await stateFor(owner, connectionId);
    expect(await returnFrom(owner, { code: 'code-sprocket-1', state, iss: ISSUER })).toBe(
      `${MCPS}connected#/mcps/${connectionId}`,
    );
    const listed = await harness.app.request('/api/mcp-connections', { headers: owner.headers });
    const body = await listed.text();
    expect(body).not.toMatch(/at-sprocket|rt-sprocket|code-sprocket/);
    expect(JSON.parse(body).connections).toEqual([
      expect.objectContaining({ auth: 'oauth', actsAs: owner.personId, health: 'ok' }),
    ]);
    // The tools were read with the new token, through the relay, as `Authorization: Bearer`.
    expect(asked.at(-1)).toEqual({
      path: '/internal/probe',
      authorization: `Bearer ${RELAY_SECRET}`,
      body: { url: SERVER_URL, headers: { authorization: 'Bearer at-sprocket-1' } },
    });
    expect(logs()).not.toMatch(/at-sprocket|rt-sprocket|code-sprocket/);
  });

  it('sends the browser back to the app’s own page alone, whatever the redirect carried (open redirect)', async () => {
    const owner = await harness.member('owner');
    const queries: Array<Record<string, string>> = [
      { state: 'forged', redirect_uri: 'https://evil.example/', return_to: '//evil.example' },
      { error: 'access_denied', error_uri: 'https://evil.example/' },
      {},
    ];
    for (const query of queries) {
      const location = await returnFrom(owner, query);
      expect(location).toBe(`${MCPS}bad_state#/mcps`);
    }
  });

  it('another person’s session cannot finish a sign-in, and the one who began it still can (CSRF)', async () => {
    const owner = await harness.member('owner');
    const admin = await harness.member('admin', { workspace: owner.workspaceId });
    const connectionId = await addSigningIn(owner);
    const state = await stateFor(owner, connectionId);
    expect(await returnFrom(admin, { code: 'c', state, iss: ISSUER })).toBe(
      `${MCPS}bad_state#/mcps`,
    );
    expect(await returnFrom(null, { code: 'c', state, iss: ISSUER })).toBe(
      `${MCPS}signed_out#/mcps`,
    );
    expect(asked.some((each) => each.path === '/internal/oauth/exchange')).toBe(false);
    expect(await returnFrom(owner, { code: 'c', state, iss: ISSUER })).toBe(
      `${MCPS}connected#/mcps/${connectionId}`,
    );
    expect(await returnFrom(owner, { code: 'c', state, iss: ISSUER })).toBe(
      `${MCPS}bad_state#/mcps`,
    );
  });

  it('a person who lost their role before the callback signs nothing in (confused deputy)', async () => {
    const owner = await harness.member('owner');
    const admin = await harness.member('admin', { workspace: owner.workspaceId });
    const connectionId = await addSigningIn(owner);
    const state = await stateFor(admin, connectionId);
    await harness.setRole(admin.personId, owner.workspaceId, 'member');
    expect(await returnFrom(admin, { code: 'c', state, iss: ISSUER })).toBe(
      `${MCPS}not_allowed#/mcps/${connectionId}`,
    );
    expect(asked.some((each) => each.path === '/internal/oauth/exchange')).toBe(false);
  });

  it('is started only for the server and sign-in page the person was shown, a few times', async () => {
    const owner = await harness.member('owner');
    const connectionId = await addSigningIn(owner);
    const path = '/api/mcp-connections/{connectionId}/sign-in';
    const moved = await startAs(owner, connectionId, {
      ...SHOWN,
      url: 'https://mcp.other.example/mcp',
    });
    expect(moved.status).toBe(409);
    expect(await answerOf('POST', path, moved)).toEqual({ error: 'address_changed' });
    const elsewhere = await startAs(owner, connectionId, {
      ...SHOWN,
      signInHost: 'login.accounts.example',
    });
    expect(elsewhere.status).toBe(409);
    expect(await answerOf('POST', path, elsewhere)).toEqual({ error: 'sign_in_moved' });
    const unseen = await startAs(owner, connectionId, { ...SHOWN, credentialVersion: 7 });
    expect(unseen.status).toBe(409);
    expect(await answerOf('POST', path, unseen)).toEqual({ error: 'connection_changed' });
    const blind = await startAs(owner, connectionId, {});
    expect(blind.status).toBe(400);
    expect(asked.some((each) => each.path === '/internal/oauth/register')).toBe(false);
    // The one refused for the sign-in page counted: the relay asked the server for it.
    for (let n = 1; n < 10; n++) expect((await startAs(owner, connectionId)).status).toBe(200);
    const one = await startAs(owner, connectionId);
    expect(one.status).toBe(429);
    expect(await answerOf('POST', path, one)).toEqual({ error: 'too_many_sign_ins' });
  });

  it('a person sent back while the database fails reads so on the page, never a raw 500', async () => {
    const logs = captureLogs();
    const owner = await harness.member('owner');
    const connectionId = await addSigningIn(owner);
    const state = await stateFor(owner, connectionId);
    await harness.close();
    expect(await returnFrom(owner, { code: 'code-sprocket-1', state, iss: ISSUER })).toBe(
      `${MCPS}not_saved#/mcps`,
    );
    expect(logs()).toContain('could not be finished');
    expect(logs()).not.toContain('code-sprocket-1');
  });

  it('a member removed takes their sign-ins with them: the connection says so, and the tokens are revoked', async () => {
    const owner = await harness.member('owner');
    const admin = await harness.member('admin', { workspace: owner.workspaceId });
    const connectionId = await addSigningIn(owner);
    const state = await stateFor(admin, connectionId);
    await returnFrom(admin, { code: 'c', state, iss: ISSUER });
    const removed = await harness.app.request(`/api/me/workspace/members/${admin.personId}`, {
      method: 'DELETE',
      headers: owner.headers,
    });
    expect(removed.status).toBe(200);
    const response = await harness.app.request('/api/mcp-connections', { headers: owner.headers });
    const listed = (await answerOf('GET', '/api/mcp-connections', response)) as {
      connections: unknown[];
    };
    expect(listed.connections).toEqual([
      expect.objectContaining({
        actsAs: null,
        health: 'needs_reconnect',
        reconnectReason: 'person_left',
      }),
    ]);
    await vi.waitFor(() => expect(revokedKinds()).toEqual(['refresh_token', 'access_token']));
  });

  it('sweeps the sign-ins that expired, and leaves the rest', async () => {
    const owner = await harness.member('owner');
    const admin = await harness.member('admin', { workspace: owner.workspaceId });
    const connectionId = await addSigningIn(owner);
    await stateFor(owner, connectionId);
    const state = await stateFor(admin, connectionId);
    await harness.db.company.execute(
      sql`update connection_sign_in set expires_at = now() - interval '1 second' where person_id = ${owner.personId}`,
    );
    await harness.api.sweep();
    const rows = await harness.db.company.select().from(connectionSignIns);
    expect(rows.map((row) => row.personId)).toEqual([admin.personId]);
    expect(await returnFrom(admin, { code: 'c', state, iss: ISSUER })).toBe(
      `${MCPS}connected#/mcps/${connectionId}`,
    );
  });

  it('serves Consola’s client metadata document only at an https origin a service can reach', async () => {
    const here = await harness.app.request('/api/mcp-connections/oauth/client-metadata.json');
    expect(await answerOf('GET', '/api/mcp-connections/oauth/client-metadata.json', here)).toEqual({
      error: 'not_found',
    });
    const { app } = await harness.restart({ PUBLIC_URL: 'https://consola.sprocket.example' });
    const served = await app.request('/api/mcp-connections/oauth/client-metadata.json');
    expect(served.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(
      await answerOf('GET', '/api/mcp-connections/oauth/client-metadata.json', served),
    ).toEqual({
      client_id: 'https://consola.sprocket.example/api/mcp-connections/oauth/client-metadata.json',
      client_name: 'Consola',
      client_uri: 'https://consola.sprocket.example',
      redirect_uris: ['https://consola.sprocket.example/api/mcp-connections/oauth/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  });

  it('removing a signed-in connection revokes its tokens through the relay', async () => {
    const owner = await harness.member('owner');
    const connectionId = await addSigningIn(owner);
    const state = await stateFor(owner, connectionId);
    await returnFrom(owner, { code: 'c', state, iss: ISSUER });
    const removed = await harness.app.request(`/api/mcp-connections/${connectionId}`, {
      method: 'DELETE',
      headers: owner.headers,
    });
    expect(removed.status).toBe(204);
    await vi.waitFor(() => expect(revokedKinds()).toEqual(['refresh_token', 'access_token']));
  });
});
