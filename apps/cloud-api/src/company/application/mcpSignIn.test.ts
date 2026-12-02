import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createConnectionStore } from '../adapters/persistence/connections.js';
import { connectionSecrets, connectionSignIns } from '../adapters/persistence/connectionTables.js';
import type { Database } from '../adapters/persistence/database.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import { createSignInStateSigner, signInRandom } from '../adapters/relay/signInSecrets.js';
import { createBoundSealer } from '../adapters/sealing/secretSealer.js';
import { sealBinding } from '../domain/mcpConnections.js';
import type { SignInOffer } from '../domain/mcpSignIn.js';
import type {
  BoundSealer,
  ConnectionStore,
  DiscoverAnswer,
  RelaySignIn,
  TokensAnswer,
} from './connectionPorts.js';
import { createMcpConnections } from './mcpConnections.js';
import { createMcpCredentials } from './mcpCredentials.js';
import { createMcpSignIn } from './mcpSignIn.js';
import type { McpSignInPorts } from './mcpSignIn.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';

/**
 * Signing in to an MCP server, on the real stores and a real sealer, with the relay's sign-in
 * routes stood in for (`fakeRelay`): nothing connects. Sprocket's tracker and its issuer are made
 * up; every token is a test's.
 */

const W = 'sprocket';
const KEY = Buffer.alloc(32, 7).toString('base64');
const PUBLIC_URL = 'https://consola.sprocket.example';
const CALLBACK = `${PUBLIC_URL}/api/mcp-connections/oauth/callback`;
const SERVER = 'https://mcp.tracker.example/mcp';
const ISSUER = 'https://auth.tracker.example';
const START = 1_796_000_000;

const OFFER: SignInOffer = {
  resource: SERVER,
  issuer: ISSUER,
  authorizationEndpoint: `${ISSUER}/authorize`,
  tokenEndpoint: `${ISSUER}/token`,
  registrationEndpoint: `${ISSUER}/register`,
  revocationEndpoint: `${ISSUER}/revoke`,
  scope: 'tickets:read offline_access',
  clientIdMetadataDocument: false,
  issPromised: true,
  authMethods: ['client_secret_basic'],
};

let db: Database;
let close: () => Promise<void>;
let store: ConnectionStore;
let membership: FakeMembership;
let sealer: BoundSealer;
let now: number;
let reported: string[];
/** Connections made so far in a test: each gets the next id. */
let made: number;

const eli = () => callerAs('person-eli', 'admin', W);
const fay = () => callerAs('person-fay', 'member', W);
/** Eli's own session, as the callback's cookie reads it. */
const eliAsking = { personId: 'person-eli', sessionId: 'session-of-person-eli' };

type FakeRelay = {
  discovered: DiscoverAnswer;
  registered: Awaited<ReturnType<RelaySignIn['register']>>;
  /** What the next exchange or refresh answers, by the number of tokens issued so far. */
  tokens: (n: number) => TokensAnswer;
  /** How long a refresh takes, so refreshes asked together overlap. */
  refreshMs: number;
  asked: Array<{ route: string; input: unknown }>;
  port: RelaySignIn;
};

/** The relay's sign-in routes, answering as a test sets them, and recording every ask. */
function fakeRelay(): FakeRelay {
  const asked: Array<{ route: string; input: unknown }> = [];
  let issued = 0;
  const relay: FakeRelay = {
    discovered: { kind: 'sign_in', ...OFFER },
    registered: {
      kind: 'registered',
      clientId: 'client-registered',
      clientSecret: 'client-secret-registered',
      authMethod: 'client_secret_basic',
    },
    /** What the next exchange or refresh answers, by the number of tokens issued so far. */
    tokens: (n: number): TokensAnswer => ({
      kind: 'tokens',
      accessToken: `at-${n}`,
      refreshToken: `rt-${n}`,
      expiresIn: 3600,
    }),
    /** How long a refresh takes, so refreshes asked together overlap. */
    refreshMs: 0,
    asked,
    port: {
      async discover(url) {
        asked.push({ route: 'discover', input: url });
        return relay.discovered;
      },
      async register(input) {
        asked.push({ route: 'register', input });
        return relay.registered;
      },
      async exchange(input) {
        asked.push({ route: 'exchange', input });
        issued += 1;
        return relay.tokens(issued);
      },
      async refresh(input) {
        asked.push({ route: 'refresh', input });
        await new Promise((done) => setTimeout(done, relay.refreshMs));
        issued += 1;
        return relay.tokens(issued);
      },
      async revoke(input) {
        asked.push({ route: 'revoke', input });
        return true;
      },
    },
  };
  return relay;
}

let relay: ReturnType<typeof fakeRelay>;

function credentialsWith(configured: McpSignInPorts['configured'] = []) {
  return createMcpCredentials({
    store,
    sealer,
    relay: relay.port,
    configured,
    clock: { nowSeconds: () => now },
    report: (line) => reported.push(line),
  });
}

function connections(configured: McpSignInPorts['configured'] = []) {
  return createMcpConnections({
    store,
    sealer,
    credentials: credentialsWith(configured),
    probe: {
      probe: async () => ({
        kind: 'tools',
        tools: [{ name: 'list_tickets', inputSchema: {}, readOnly: true }],
        toolsHash: 'a'.repeat(64),
      }),
    },
    ...createDrizzleStores(db),
    clock: { nowSeconds: () => now },
    ids: { newId: () => `conn-${++made}` },
    loopback: false,
    report: (line) => reported.push(line),
  });
}

function signInWith(overrides: Partial<McpSignInPorts> = {}) {
  const mcp = connections(overrides.configured);
  return createMcpSignIn({
    store,
    sealer,
    relay: relay.port,
    states: createSignInStateSigner('sprocket-auth-secret-that-is-long-enough-to-derive'),
    random: signInRandom,
    membership,
    clock: { nowSeconds: () => now },
    publicUrl: PUBLIC_URL,
    configured: [],
    loopback: false,
    afterSignIn: (target) => mcp.afterSignIn(target),
    report: (line) => reported.push(line),
    ...overrides,
  });
}

/** A workspace connection to sprocket's tracker that signs in, added by Eli. */
async function tracker(url = SERVER, name = 'tracker'): Promise<string> {
  const added = await connections().add(eli(), {
    name,
    displayName: 'Tracker',
    url,
    auth: 'oauth',
    apiKey: '',
    owner: { kind: 'workspace' },
    grants: [],
  });
  if (added.kind !== 'added') throw new Error(`not added: ${added.kind}`);
  return added.connection.connectionId;
}

/** Starts a sign-in to `connectionId` as Eli, and answers its address's parameters. */
async function started(connectionId: string, signIn = signInWith()) {
  const answer = await signIn.start(eli(), connectionId);
  if (answer.kind !== 'started') throw new Error(`not started: ${answer.kind}`);
  const url = new URL(answer.url);
  return { url, params: Object.fromEntries(url.searchParams), signIn };
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  store = createConnectionStore(db);
  membership = fakeMembership();
  await makeTestWorkspace(db, membership, W, [
    ['person-eli', 'admin'],
    ['person-fay', 'member'],
  ]);
  sealer = createBoundSealer(KEY);
  now = START;
  reported = [];
  made = 0;
  relay = fakeRelay();
});

afterEach(async () => {
  await close();
});

describe('whether a server offers a sign-in', () => {
  it('is asked of the relay by an owner or admin alone', async () => {
    expect(await signInWith().options(fay(), SERVER)).toEqual({ kind: 'not-allowed' });
    expect(relay.asked).toEqual([]);
    expect(await signInWith().options(eli(), SERVER)).toEqual({
      kind: 'options',
      offered: true,
      signInHost: 'auth.tracker.example',
    });
  });

  it('says why not: the relay’s reason, or no client Consola can be', async () => {
    relay.discovered = { kind: 'none', reason: 'resource_mismatch' };
    expect(await signInWith().options(eli(), SERVER)).toEqual({
      kind: 'options',
      offered: false,
      reason: 'resource_mismatch',
    });
    relay.discovered = { kind: 'sign_in', ...OFFER, registrationEndpoint: null };
    expect(await signInWith().options(eli(), SERVER)).toEqual({
      kind: 'options',
      offered: false,
      reason: 'no_client',
    });
  });

  it('refuses an address a connection could not be saved with, before asking (SSRF)', async () => {
    for (const url of [
      'http://mcp.tracker.example/mcp',
      'https://10.0.0.5/mcp',
      'https://localhost/mcp',
    ]) {
      expect((await signInWith().options(eli(), url)).kind).toBe('invalid');
    }
    expect(relay.asked).toEqual([]);
  });

  it('is off with no relay or no key', async () => {
    expect(await signInWith({ relay: null }).options(eli(), SERVER)).toEqual({
      kind: 'relay-not-configured',
    });
    expect(await signInWith({ sealer: null }).options(eli(), SERVER)).toEqual({
      kind: 'not-configured',
    });
  });
});

describe('a sign-in’s start', () => {
  it('registers a client, keeps PKCE’s verifier sealed, and sends the person to the sign-in page', async () => {
    const connectionId = await tracker();
    const { url, params } = await started(connectionId);
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    expect(params).toMatchObject({
      response_type: 'code',
      client_id: 'client-registered',
      redirect_uri: CALLBACK,
      code_challenge_method: 'S256',
      resource: SERVER,
      scope: 'tickets:read offline_access',
    });
    expect(relay.asked.find((each) => each.route === 'register')?.input).toEqual({
      registrationEndpoint: `${ISSUER}/register`,
      redirectUri: CALLBACK,
      clientName: 'Consola',
      clientUri: PUBLIC_URL,
      authMethod: 'client_secret_basic',
      scope: 'tickets:read offline_access',
    });
    const [row] = await db.select().from(connectionSignIns);
    // The verifier and the client's secret are kept sealed, never as they are.
    expect(JSON.stringify(row)).not.toContain('client-secret-registered');
    expect(row?.personId).toBe('person-eli');
    expect(row?.authSessionId).toBe('session-of-person-eli');
    expect(params.state).not.toContain('person-eli');
  });

  it('uses Consola’s metadata document where the issuer takes one, then a client registered by hand', async () => {
    const connectionId = await tracker();
    relay.discovered = { kind: 'sign_in', ...OFFER, clientIdMetadataDocument: true };
    const document = await started(connectionId);
    expect(document.params.client_id).toBe(
      `${PUBLIC_URL}/api/mcp-connections/oauth/client-metadata.json`,
    );
    relay.discovered = { kind: 'sign_in', ...OFFER };
    const configured = [
      {
        issuer: ISSUER,
        clientId: 'by-hand',
        clientSecret: 'by-hand-secret',
        authMethod: 'client_secret_post' as const,
      },
    ];
    const byHand = await started(connectionId, signInWith({ configured }));
    expect(byHand.params.client_id).toBe('by-hand');
    expect(relay.asked.filter((each) => each.route === 'register')).toEqual([]);
    // The hand-registered client's secret is the configuration's: it is never kept.
    const rows = await db.select().from(connectionSignIns);
    expect(rows.every((row) => row.clientSecret === null)).toBe(true);
  });

  it('is refused for an API key’s connection, another workspace’s, a member, and an unsafe sign-in page', async () => {
    const keyed = await connections().add(eli(), {
      name: 'keyed',
      displayName: 'Keyed',
      url: SERVER,
      apiKey: 'key-1',
      owner: { kind: 'workspace' },
      grants: [],
    });
    if (keyed.kind !== 'added') throw new Error('not added');
    expect(await signInWith().start(eli(), keyed.connection.connectionId)).toEqual({
      kind: 'not-oauth',
    });
    const connectionId = await tracker();
    // Confused deputy: a connection is found in the caller's own workspace alone.
    await makeTestWorkspace(db, membership, 'cobalt', [['person-eli', 'admin']]);
    expect(
      await signInWith().start(callerAs('person-eli', 'admin', 'cobalt'), connectionId),
    ).toEqual({ kind: 'not-found' });
    expect(await signInWith().start(fay(), connectionId)).toEqual({ kind: 'not-allowed' });
    relay.discovered = {
      kind: 'sign_in',
      ...OFFER,
      authorizationEndpoint: 'https://192.168.1.1/authorize',
    };
    expect(await signInWith().start(eli(), connectionId)).toEqual({
      kind: 'no-sign-in',
      reason: 'unsafe_address',
    });
    expect(await db.select().from(connectionSignIns)).toEqual([]);
  });
});

describe('the callback', () => {
  it('finishes a sign-in: the tokens sealed for their rows, who it acts as, and its tools read', async () => {
    const connectionId = await tracker();
    const { params, signIn } = await started(connectionId);
    expect(
      await signIn.finish(eliAsking, { code: 'code-1', state: params.state, iss: ISSUER }),
    ).toBe('connected');
    const exchanged = relay.asked.find((each) => each.route === 'exchange')?.input as Record<
      string,
      unknown
    >;
    expect(exchanged).toMatchObject({
      clientId: 'client-registered',
      clientSecret: 'client-secret-registered',
      authMethod: 'client_secret_basic',
      tokenEndpoint: `${ISSUER}/token`,
      code: 'code-1',
      redirectUri: CALLBACK,
      resource: SERVER,
    });
    // The verifier sent is the one whose challenge the sign-in page got.
    const challenge = createHash('sha256')
      .update(String(exchanged.codeVerifier))
      .digest('base64url');
    expect(challenge).toBe(params.code_challenge);

    const rows = await db.select().from(connectionSecrets);
    expect(JSON.stringify(rows)).not.toMatch(/at-1|rt-1|client-secret-registered/);
    const access = rows.find((row) => row.purpose === 'access_token');
    expect(access?.grantedBy).toBe('person-eli');
    expect(access && sealer.open(access.sealed, sealBinding(W, connectionId, 'access_token'))).toBe(
      'at-1',
    );
    const listed = await connections().list(eli());
    expect(listed.connections[0]).toMatchObject({
      auth: 'oauth',
      actsAs: 'person-eli',
      health: 'ok',
      tools: { names: [{ name: 'list_tickets', readOnly: true }] },
    });
  });

  it('refuses a state it did not sign, another session’s, one used, and one expired (CSRF)', async () => {
    const connectionId = await tracker();
    const { params, signIn } = await started(connectionId);
    expect(await signIn.finish(eliAsking, { code: 'c' })).toBe('bad_state');
    expect(await signIn.finish(eliAsking, { code: 'c', state: `${params.state}x` })).toBe(
      'bad_state',
    );
    expect(await signIn.finish(null, { code: 'c', state: params.state })).toBe('signed_out');
    // Another session of Eli's, and Fay with Eli's link: neither spends Eli's sign-in.
    expect(
      await signIn.finish(
        { personId: 'person-eli', sessionId: 'session-elsewhere' },
        { code: 'c', state: params.state, iss: ISSUER },
      ),
    ).toBe('bad_state');
    expect(
      await signIn.finish(
        { personId: 'person-fay', sessionId: 'session-of-person-eli' },
        { code: 'c', state: params.state, iss: ISSUER },
      ),
    ).toBe('bad_state');
    expect(relay.asked.filter((each) => each.route === 'exchange')).toEqual([]);
    // Eli's own finishes, once: the code is spent once.
    expect(await signIn.finish(eliAsking, { code: 'c', state: params.state, iss: ISSUER })).toBe(
      'connected',
    );
    expect(await signIn.finish(eliAsking, { code: 'c', state: params.state, iss: ISSUER })).toBe(
      'bad_state',
    );
    expect(relay.asked.filter((each) => each.route === 'exchange')).toHaveLength(1);

    const late = await started(connectionId);
    now += 601;
    expect(
      await late.signIn.finish(eliAsking, { code: 'c', state: late.params.state, iss: ISSUER }),
    ).toBe('expired');
  });

  it('refuses an iss that is not the issuer it began with, before using the code or the error (mix-up)', async () => {
    const connectionId = await tracker();
    for (const iss of ['https://evil.example', `${ISSUER}/`, undefined]) {
      const { params, signIn } = await started(connectionId);
      expect(
        await signIn.finish(eliAsking, {
          code: 'c',
          state: params.state,
          ...(iss === undefined ? {} : { iss }),
        }),
      ).toBe('issuer_mismatch');
    }
    const { params, signIn } = await started(connectionId);
    expect(
      await signIn.finish(eliAsking, {
        error: 'access_denied',
        state: params.state,
        iss: 'https://evil.example',
      }),
    ).toBe('issuer_mismatch');
    expect(relay.asked.filter((each) => each.route === 'exchange')).toEqual([]);
  });

  it('takes no iss from an issuer that promised none, and says a refusal at the service as such', async () => {
    relay.discovered = { kind: 'sign_in', ...OFFER, issPromised: false };
    const connectionId = await tracker();
    const denied = await started(connectionId);
    expect(
      await denied.signIn.finish(eliAsking, { error: 'access_denied', state: denied.params.state }),
    ).toBe('denied');
    const ok = await started(connectionId);
    expect(await ok.signIn.finish(eliAsking, { code: 'c', state: ok.params.state })).toBe(
      'connected',
    );
  });

  it('refuses a person who is no longer an owner or admin, and a connection that moved (confused deputy, token substitution)', async () => {
    const connectionId = await tracker();
    const demoted = await started(connectionId);
    membership.put(W, 'person-eli', 'member');
    expect(
      await demoted.signIn.finish(eliAsking, {
        code: 'c',
        state: demoted.params.state,
        iss: ISSUER,
      }),
    ).toBe('not_allowed');
    membership.put(W, 'person-eli', 'admin');
    const moved = await started(connectionId);
    await connections().edit(eli(), connectionId, { url: 'https://mcp.other.example/mcp' });
    expect(
      await moved.signIn.finish(eliAsking, { code: 'c', state: moved.params.state, iss: ISSUER }),
    ).toBe('connection_changed');
    expect(relay.asked.filter((each) => each.route === 'exchange')).toEqual([]);
  });

  it('says a code the service refused, and a relay that did not answer', async () => {
    const connectionId = await tracker();
    relay.tokens = () => ({ kind: 'refused', code: 'invalid_grant' });
    const refused = await started(connectionId);
    expect(
      await refused.signIn.finish(eliAsking, {
        code: 'c',
        state: refused.params.state,
        iss: ISSUER,
      }),
    ).toBe('refused');
    relay.tokens = () => ({ kind: 'relay_unavailable' });
    const down = await started(connectionId);
    expect(
      await down.signIn.finish(eliAsking, { code: 'c', state: down.params.state, iss: ISSUER }),
    ).toBe('unavailable');
    expect((await store.signInSecrets(W, connectionId)).access).toBeNull();
  });
});

describe('a signed-in connection’s calls', () => {
  async function signedIn(
    configured: McpSignInPorts['configured'] = [],
    name = 'tracker',
  ): Promise<string> {
    const connectionId = await tracker(SERVER, name);
    const { params, signIn } = await started(connectionId, signInWith({ configured }));
    expect(await signIn.finish(eliAsking, { code: 'c', state: params.state, iss: ISSUER })).toBe(
      'connected',
    );
    return connectionId;
  }

  it('carry its access token until two minutes before its end', async () => {
    const connectionId = await signedIn();
    const connection = await store.findMcp(W, connectionId);
    if (!connection) throw new Error('gone');
    expect(await credentialsWith().secretFor(connection)).toEqual({
      kind: 'secret',
      secret: 'at-1',
    });
    expect(relay.asked.filter((each) => each.route === 'refresh')).toEqual([]);
  });

  it('refresh once when many ask at once, save before use, and keep the refresh token the service kept', async () => {
    const connectionId = await signedIn();
    const connection = await store.findMcp(W, connectionId);
    if (!connection) throw new Error('gone');
    now += 3600 - 60;
    relay.refreshMs = 50;
    relay.tokens = (n) => ({
      kind: 'tokens',
      accessToken: `at-${n}`,
      refreshToken: null,
      expiresIn: 3600,
    });
    const credentials = credentialsWith();
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => credentials.secretFor(connection)),
    );
    expect(answers).toEqual(Array.from({ length: 6 }, () => ({ kind: 'secret', secret: 'at-2' })));
    const refreshes = relay.asked.filter((each) => each.route === 'refresh');
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]?.input).toMatchObject({
      refreshToken: 'rt-1',
      resource: SERVER,
      clientSecret: 'client-secret-registered',
    });
    const held = await store.signInSecrets(W, connectionId);
    expect(
      held.refresh &&
        sealer.open(held.refresh.sealed, sealBinding(W, connectionId, 'refresh_token')),
    ).toBe('rt-1');
    expect(held.access?.grantedBy).toBe('person-eli');
  });

  it('need reconnecting once the service refuses a refresh, and change nothing when it did not answer', async () => {
    const connectionId = await signedIn();
    const connection = await store.findMcp(W, connectionId);
    if (!connection) throw new Error('gone');
    now += 3600;
    relay.tokens = () => ({ kind: 'unavailable' });
    expect(await credentialsWith().secretFor(connection)).toEqual({ kind: 'unavailable' });
    expect((await store.findMcp(W, connectionId))?.health).toBe('ok');
    relay.tokens = () => ({ kind: 'refused', code: 'invalid_grant' });
    expect((await credentialsWith().secretFor(connection)).kind).toBe('needs_reconnect');
    expect((await store.findMcp(W, connectionId))?.health).toBe('needs_reconnect');
    expect(reported.join('\n')).not.toMatch(/at-1|rt-1/);
  });

  it('open no token moved to another row or another connection (token substitution)', async () => {
    const connectionId = await signedIn();
    const other = await tracker('https://mcp.tracker.example/other', 'tracker-other');
    const held = await store.signInSecrets(W, connectionId);
    if (!held.access || !held.refresh) throw new Error('no tokens');
    // The access token sealed for one connection, copied as another's, and as a refresh token.
    await store.saveSignIn(W, other, {
      settings: {
        ...(await store.findMcp(W, connectionId))!.settings,
        url: 'https://mcp.tracker.example/other',
      },
      tokens: {
        access: held.access,
        accessExpiresAt: null,
        refresh: held.access,
        grantedBy: 'person-eli',
      },
      clientSecret: null,
    });
    const copied = await store.findMcp(W, other);
    if (!copied) throw new Error('gone');
    expect((await credentialsWith().secretFor(copied)).kind).toBe('needs_reconnect');
    expect(
      sealer.open(held.access.sealed, sealBinding(W, connectionId, 'refresh_token')),
    ).toBeNull();
  });

  it('forget its sign-in when its address changes, and revoke its tokens as it is removed', async () => {
    const connectionId = await signedIn();
    await connections().edit(eli(), connectionId, { url: 'https://mcp.tracker.example/v2/mcp' });
    expect(await store.signInSecrets(W, connectionId)).toEqual({
      access: null,
      refresh: null,
      clientSecret: null,
    });
    expect((await connections().list(eli())).connections[0]).toMatchObject({
      actsAs: null,
      tools: null,
    });
    expect(
      relay.asked
        .filter((each) => each.route === 'revoke')
        .map((each) => (each.input as { token: string }).token),
    ).toEqual(['rt-1', 'at-1']);

    const again = await signedIn([], 'tracker-again');
    relay.asked.length = 0;
    expect(await connections().remove(eli(), again)).toEqual({ kind: 'removed' });
    expect(
      relay.asked.map((each) => [each.route, (each.input as { tokenKind: string }).tokenKind]),
    ).toEqual([
      ['revoke', 'refresh_token'],
      ['revoke', 'access_token'],
    ]);
  });

  it('take a key and another header from no edit', async () => {
    const connectionId = await signedIn();
    const edited = await connections().edit(eli(), connectionId, {
      apiKey: 'sneaky',
      header: 'x-key',
    });
    expect(edited.kind).toBe('invalid');
  });

  it('use a client registered by hand only with its own issuer, and its secret from the configuration', async () => {
    const configured = [
      {
        issuer: ISSUER,
        clientId: 'by-hand',
        clientSecret: 'by-hand-secret',
        authMethod: 'client_secret_post' as const,
      },
    ];
    const connectionId = await signedIn(configured);
    expect(relay.asked.find((each) => each.route === 'exchange')?.input).toMatchObject({
      clientId: 'by-hand',
      clientSecret: 'by-hand-secret',
    });
    const connection = await store.findMcp(W, connectionId);
    if (!connection) throw new Error('gone');
    now += 3600;
    // The configuration no longer holds it for this issuer: nothing is sent to anyone.
    const moved = configured.map((client) => ({ ...client, issuer: 'https://auth.other.example' }));
    expect((await credentialsWith(moved).secretFor(connection)).kind).toBe('needs_reconnect');
    expect(relay.asked.filter((each) => each.route === 'refresh')).toEqual([]);
  });
});
