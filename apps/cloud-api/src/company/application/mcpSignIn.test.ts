import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemWaits } from '../adapters/clock/systemWaits.js';
import { createConnectionStore } from '../adapters/persistence/connections.js';
import {
  connectionRefreshes,
  connectionSecrets,
  connectionSignIns,
} from '../adapters/persistence/connectionTables.js';
import type { Database } from '../adapters/persistence/database.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import { createSignInStateSigner, signInRandom } from '../adapters/relay/signInSecrets.js';
import { sameSite } from '../adapters/relay/sites.js';
import { createBoundSealer } from '../adapters/sealing/secretSealer.js';
import { sealBinding } from '../domain/mcpConnections.js';
import type { StoredConnection } from '../domain/mcpConnections.js';
import { RUN_WAITS_MS, STARTS_PER_PERSON, STARTS_WINDOW_SECONDS } from '../domain/mcpSignIn.js';
import type { SignInOffer } from '../domain/mcpSignIn.js';
import type {
  BoundSealer,
  ClientCredentialsAnswer,
  ConnectionStore,
  DiscoverAnswer,
  RelaySignIn,
  TokensAnswer,
  Waits,
} from './connectionPorts.js';
import { createMcpConnections } from './mcpConnections.js';
import { createMcpCredentials } from './mcpCredentials.js';
import type { McpCredentialPorts } from './mcpCredentials.js';
import { SignInNotKept, createMcpSignIn } from './mcpSignIn.js';
import type { McpSignInPorts } from './mcpSignIn.js';
import { shownConnections, shownSignIn } from './mcpShown.test-helpers.js';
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
let reported: MemoryLog;
/** Connections made so far in a test: each gets the next id. */
let made: number;
/** Refreshes made so far, each with an id of its own. */
let refreshIds: number;
/** What ran after an answer, so a test can wait for it. */
let after: Array<Promise<void>>;
const later = (task: () => Promise<void>) => void after.push(task());
const afterAnswers = () => Promise.all(after);

const eli = () => callerAs('person-eli', 'admin', W);
const fay = () => callerAs('person-fay', 'member', W);
/** Eli's own session, as the callback's cookie reads it. */
const eliAsking = { personId: 'person-eli', sessionId: 'session-of-person-eli' };

type FakeRelay = {
  discovered: DiscoverAnswer;
  /** Whether the server takes a client id and secret. */
  clientCredentials: ClientCredentialsAnswer;
  registered: Awaited<ReturnType<RelaySignIn['register']>>;
  /** What the next exchange or refresh answers, by the number of tokens issued so far. */
  tokens: (n: number) => TokensAnswer;
  /** How long a refresh takes, so refreshes asked together overlap. */
  refreshMs: number;
  /** What happens while the service is asked for tokens, before it answers. */
  meanwhile: (route: 'exchange' | 'refresh') => Promise<void>;
  asked: Array<{ route: string; input: unknown }>;
  port: RelaySignIn;
};

/** The relay's sign-in routes, answering as a test sets them, and recording every ask. */
function fakeRelay(): FakeRelay {
  const asked: Array<{ route: string; input: unknown }> = [];
  let issued = 0;
  const relay: FakeRelay = {
    discovered: { kind: 'sign_in', ...OFFER },
    clientCredentials: { kind: 'none', reason: 'not_offered' },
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
    meanwhile: async () => {},
    asked,
    port: {
      async discover(url) {
        asked.push({ route: 'discover', input: url });
        return relay.discovered;
      },
      async options(url) {
        asked.push({ route: 'options', input: url });
        const { discovered: signIn, clientCredentials } = relay;
        return signIn.kind === 'relay_unavailable'
          ? signIn
          : { kind: 'options', signIn, clientCredentials };
      },
      async register(input) {
        asked.push({ route: 'register', input });
        return relay.registered;
      },
      async exchange(input) {
        asked.push({ route: 'exchange', input });
        await relay.meanwhile('exchange');
        issued += 1;
        return relay.tokens(issued);
      },
      async refresh(input) {
        asked.push({ route: 'refresh', input });
        await new Promise((done) => setTimeout(done, relay.refreshMs));
        await relay.meanwhile('refresh');
        issued += 1;
        return relay.tokens(issued);
      },
      async clientCredentials(input) {
        asked.push({ route: 'clientCredentials', input });
        issued += 1;
        const answer = relay.tokens(issued);
        return answer.kind === 'tokens' ? { ...answer, refreshToken: null } : answer;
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

function credentialsWith(
  configured: McpSignInPorts['configured'] = [],
  overrides: Partial<McpCredentialPorts> = {},
) {
  return createMcpCredentials({
    store,
    sealer,
    relay: relay.port,
    configured,
    clock: { nowSeconds: () => now },
    ids: { newId: () => `refresh-${++refreshIds}` },
    waits: systemWaits,
    log: reported.log,
    ...overrides,
  });
}

function connections(
  configured: McpSignInPorts['configured'] = [],
  overrides: Partial<Parameters<typeof createMcpConnections>[0]> = {},
) {
  return shownConnections(
    createMcpConnections({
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
      relay: relay.port,
      membership,
      sameSite,
      ...createDrizzleStores(db),
      clock: { nowSeconds: () => now },
      ids: { newId: () => `conn-${++made}` },
      loopback: false,
      later,
      log: reported.log,
      ...overrides,
    }),
    { store: () => store },
  );
}

function signInWith(overrides: Partial<McpSignInPorts> = {}) {
  const mcp = connections(overrides.configured);
  return shownSignIn(
    createMcpSignIn({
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
      sameSite,
      credentials: credentialsWith(overrides.configured),
      later,
      trySignIn: (...asked) => mcp.trySignIn(...asked),
      afterSignIn: (target) => mcp.afterSignIn(target),
      log: reported.log,
      ...overrides,
    }),
    { store: () => store },
  );
}

/** The other ways in, of a server that takes no client id and secret and is not a known one. */
const OTHER_WAYS = {
  clientCredentials: { offered: false, reason: 'not_offered' },
  apiKey: { header: 'authorization', scheme: 'bearer', known: null },
};

/** What a person is shown of a connection at the tracker before they sign in. */
const SHOWN = { url: SERVER, signInHost: 'auth.tracker.example' };

/** The tokens the relay was asked to revoke, in order. */
const revoked = () =>
  relay.asked
    .filter((each) => each.route === 'revoke')
    .map((each) => (each.input as { token: string }).token);
const refreshesAsked = () => relay.asked.filter((each) => each.route === 'refresh');

/** A connection's sealed tokens as they are now. */
async function secretsNow(connectionId: string) {
  const now = await store.signInNow(W, connectionId);
  if (now === null) throw new Error('gone');
  return now.secrets;
}

/** A connection's refresh token, opened, or null when it holds none. */
async function refreshTokenOf(connectionId: string): Promise<string | null> {
  const { refresh } = await secretsNow(connectionId);
  return refresh && sealer.open(refresh.sealed, sealBinding(W, connectionId, 'refresh_token'));
}

async function found(connectionId: string): Promise<StoredConnection> {
  const connection = await store.findMcp(W, connectionId);
  if (connection === null) throw new Error('gone');
  return connection;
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
  const { settings } = await found(connectionId);
  const answer = await signIn.start(eli(), connectionId, { ...SHOWN, url: settings.url });
  if (answer.kind !== 'started') throw new Error(`not started: ${answer.kind}`);
  const url = new URL(answer.url);
  return {
    url,
    params: Object.fromEntries(url.searchParams),
    /** The sign-in, its callback answering only how it ended. */
    signIn: {
      ...signIn,
      finish: async (...args: Parameters<typeof signIn.finish>) =>
        (await signIn.finish(...args)).result,
    },
    /** The callback, answering how it ended and for which connection. */
    end: signIn.finish,
  };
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
  reported = memoryLog();
  made = 0;
  refreshIds = 0;
  after = [];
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
      sameSite: true,
      ...OTHER_WAYS,
    });
  });

  it('says, beside it, where a client id and secret would go, and what is known of its keys', async () => {
    const offered = (host: string): ClientCredentialsAnswer => ({
      kind: 'offered',
      issuer: ISSUER,
      tokenEndpoint: `https://${host}/token`,
      revocationEndpoint: null,
      resource: SERVER,
      authMethod: 'client_secret_basic',
    });
    const optionsAt = async (url: string) => {
      const answer = await signInWith().options(eli(), url);
      if (answer.kind !== 'options') throw new Error(answer.kind);
      return { clientCredentials: answer.clientCredentials, apiKey: answer.apiKey };
    };
    relay.clientCredentials = offered('auth.tracker.example');
    expect((await optionsAt(SERVER)).clientCredentials).toEqual({
      offered: true,
      tokenHost: 'auth.tracker.example',
      sameSite: true,
    });
    relay.clientCredentials = offered('login.cobalt.example');
    expect((await optionsAt(SERVER)).clientCredentials).toEqual({
      offered: true,
      tokenHost: 'login.cobalt.example',
      sameSite: false,
    });
    // Each is its own answer: no sign-in says nothing of client credentials.
    relay.discovered = { kind: 'none', reason: 'no_pkce' };
    expect(await signInWith().options(eli(), SERVER)).toMatchObject({
      offered: false,
      reason: 'no_pkce',
      clientCredentials: { offered: true },
    });
    const known = async (url: string) => (await optionsAt(url)).apiKey.known?.key ?? null;
    expect(await known('https://mcp.atlassian.com/v2/mcp')).toBe('service_account_key');
    expect(await known('https://mcp.atlassian.com/v1/mcp')).toBeNull();
    expect(await known('https://mcp.notion.com/mcp')).toBe('mcp_token');
    expect(await known('https://mcp.miro.com')).toBe('none_documented');
    expect(await known('https://api.eu2.coralogix.com/mgmt/api/v1/mcp')).toBe('team_key');
  });

  it('says whether the sign-in page and the server are one site, by the Public Suffix List', async () => {
    const pages: Array<[string, boolean]> = [
      ['https://login.accounts.example/authorize', false],
      ['https://tracker.example/authorize', true],
      ['https://mcp.tracker.example/authorize', true],
    ];
    for (const [authorizationEndpoint, same] of pages) {
      relay.discovered = { kind: 'sign_in', ...OFFER, authorizationEndpoint };
      expect(await signInWith().options(eli(), SERVER)).toMatchObject({ sameSite: same });
    }
    // Two customers of one hosting service are two sites.
    expect(sameSite('sprocket.github.io', 'cobalt.github.io')).toBe(false);
    expect(sameSite('a.sprocket.co.uk', 'b.sprocket.co.uk')).toBe(true);
    expect(sameSite('sprocket.co.uk', 'cobalt.co.uk')).toBe(false);
    expect(sameSite('localhost', 'localhost')).toBe(true);
    expect(sameSite('localhost', 'tracker')).toBe(false);
  });

  it('says why not: the relay’s reason, or no client Consola can be', async () => {
    relay.discovered = { kind: 'none', reason: 'resource_mismatch' };
    expect(await signInWith().options(eli(), SERVER)).toEqual({
      kind: 'options',
      offered: false,
      reason: 'resource_mismatch',
      ...OTHER_WAYS,
    });
    relay.discovered = { kind: 'sign_in', ...OFFER, registrationEndpoint: null };
    expect(await signInWith().options(eli(), SERVER)).toEqual({
      kind: 'options',
      offered: false,
      reason: 'no_client',
      ...OTHER_WAYS,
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
  });

  it('sends the service a state that names the pending sign-in alone', async () => {
    const connectionId = await tracker();
    const { params } = await started(connectionId);
    const [row] = await db.select().from(connectionSignIns);
    const parts = (params.state ?? '').split('.');
    expect(parts.slice(0, 2)).toEqual([row?.signInId, String(START + 600)]);
    expect(parts).toHaveLength(3);
    const read = parts.map((part) => Buffer.from(part, 'base64url').toString('latin1')).join(' ');
    for (const id of ['person-eli', 'session-of-person-eli', W, connectionId]) {
      expect(`${params.state} ${read}`).not.toContain(id);
    }
  });

  it('is refused when the address or the sign-in page is not the one the person was shown', async () => {
    const connectionId = await tracker();
    const signIn = signInWith();
    // The server signs people in elsewhere than it said as the person was asked.
    relay.discovered = {
      kind: 'sign_in',
      ...OFFER,
      authorizationEndpoint: 'https://login.accounts.example/authorize',
    };
    expect(await signIn.start(eli(), connectionId, SHOWN)).toEqual({ kind: 'sign-in-moved' });
    await connections().edit(eli(), connectionId, { url: 'https://mcp.other.example/mcp' });
    relay.asked.length = 0;
    expect(await signIn.start(eli(), connectionId, SHOWN)).toEqual({ kind: 'address-changed' });
    // Nothing was asked of the new address, and no client was registered anywhere.
    expect(relay.asked).toEqual([]);
    expect(await db.select().from(connectionSignIns)).toEqual([]);
  });

  it('says a service that takes only apps at a public address, where this deployment has none', async () => {
    const connectionId = await tracker();
    relay.discovered = {
      kind: 'sign_in',
      ...OFFER,
      clientIdMetadataDocument: true,
      registrationEndpoint: null,
    };
    const signIn = signInWith({ publicUrl: 'http://localhost:5215', loopback: true });
    expect(await signIn.options(eli(), SERVER)).toEqual({
      kind: 'options',
      offered: false,
      reason: 'needs_public_address',
      ...OTHER_WAYS,
    });
    expect(await signIn.start(eli(), connectionId, SHOWN)).toEqual({
      kind: 'no-sign-in',
      reason: 'needs_public_address',
    });
  });

  it('says a service that will not send people back to this address, from any other refusal', async () => {
    const connectionId = await tracker();
    relay.registered = { kind: 'refused', code: 'invalid_redirect_uri' };
    expect(await signInWith().start(eli(), connectionId, SHOWN)).toEqual({
      kind: 'registration-refused',
      reason: 'redirect',
    });
    relay.registered = { kind: 'refused', code: 'invalid_client_metadata' };
    expect(await signInWith().start(eli(), connectionId, SHOWN)).toEqual({
      kind: 'registration-refused',
      reason: 'other',
    });
  });

  it('is begun a few times by one person in ten minutes, and no more', async () => {
    const connectionId = await tracker();
    const signIn = signInWith();
    for (let n = 0; n < STARTS_PER_PERSON; n++) {
      expect((await signIn.start(eli(), connectionId, SHOWN)).kind).toBe('started');
    }
    relay.asked.length = 0;
    expect(await signIn.start(eli(), connectionId, SHOWN)).toEqual({ kind: 'too-many' });
    expect(relay.asked).toEqual([]);
    // Another person has their own, and Eli's come back as time passes.
    membership.put(W, 'person-gus', 'owner');
    const gus = callerAs('person-gus', 'owner', W);
    expect((await signIn.start(gus, connectionId, SHOWN)).kind).toBe('started');
    now += STARTS_WINDOW_SECONDS;
    expect((await signIn.start(eli(), connectionId, SHOWN)).kind).toBe('started');
    // Each start replaced the one before: one is pending for each of them.
    expect(await db.select().from(connectionSignIns)).toHaveLength(2);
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

  it('is refused for another workspace’s connection, a member, and an unsafe sign-in page', async () => {
    const connectionId = await tracker();
    // Confused deputy: a connection is found in the caller's own workspace alone.
    await makeTestWorkspace(db, membership, 'cobalt', [['person-eli', 'admin']]);
    expect(
      await signInWith().start(callerAs('person-eli', 'admin', 'cobalt'), connectionId, SHOWN),
    ).toEqual({ kind: 'not-found' });
    expect(await signInWith().start(fay(), connectionId, SHOWN)).toEqual({ kind: 'not-allowed' });
    relay.discovered = {
      kind: 'sign_in',
      ...OFFER,
      authorizationEndpoint: 'https://192.168.1.1/authorize',
    };
    const there = { ...SHOWN, signInHost: '192.168.1.1' };
    expect(await signInWith().start(eli(), connectionId, there)).toEqual({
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

  it('says which connection it was for, once the sign-in is this person’s and session’s own', async () => {
    const connectionId = await tracker();
    const { params, end } = await started(connectionId);
    const elsewhere = { personId: 'person-eli', sessionId: 'session-elsewhere' };
    const response = { code: 'c', state: params.state, iss: ISSUER };
    expect(await end(eliAsking, { code: 'c' })).toEqual({
      result: 'bad_state',
      connectionId: null,
    });
    expect(await end(null, response)).toEqual({ result: 'signed_out', connectionId: null });
    expect(await end(elsewhere, response)).toEqual({ result: 'bad_state', connectionId: null });
    expect(await end(eliAsking, response)).toEqual({ result: 'connected', connectionId });

    const denied = await started(connectionId);
    const { state } = denied.params;
    expect(await denied.end(eliAsking, { error: 'access_denied', state, iss: ISSUER })).toEqual({
      result: 'denied',
      connectionId,
    });

    // One that took too long is still theirs to try again, from its connection.
    const late = await started(connectionId);
    now += 601;
    const tooLate = { code: 'c', state: late.params.state, iss: ISSUER };
    expect(await late.end(elsewhere, tooLate)).toEqual({ result: 'expired', connectionId: null });
    expect(await late.end(eliAsking, tooLate)).toEqual({ result: 'expired', connectionId });

    const gone = await started(connectionId);
    await connections().remove(eli(), connectionId);
    expect(
      await gone.end(eliAsking, { code: 'c', state: gone.params.state, iss: ISSUER }),
    ).toMatchObject({ connectionId: null });
  });

  it('says which connection it was for when the app could not keep what the service gave', async () => {
    const connectionId = await tracker();
    const failing: ConnectionStore = {
      ...store,
      saveSignIn: () => Promise.reject(new Error('the database went')),
    };
    const { params, end } = await started(connectionId, signInWith({ store: failing }));
    const failed = end(eliAsking, { code: 'c', state: params.state, iss: ISSUER });
    await expect(failed).rejects.toBeInstanceOf(SignInNotKept);
    await expect(failed).rejects.toMatchObject({ connectionId, cause: expect.any(Error) });
  });

  it('reports a registration and a code the service refused, by ids and the error’s code alone', async () => {
    const connectionId = await tracker();
    relay.tokens = () => ({ kind: 'refused', code: 'unauthorized_client' });
    const refused = await started(connectionId);
    await refused.end(eliAsking, {
      code: 'code-sprocket',
      state: refused.params.state,
      iss: ISSUER,
    });
    relay.registered = { kind: 'refused', code: 'invalid_redirect_uri' };
    await signInWith().start(eli(), connectionId, SHOWN);
    expect(reported.messages()).toEqual([
      `A sign-in to MCP connection ${connectionId} (workspace ${W}) was refused by its service as its code was exchanged (unauthorized_client).`,
      `A sign-in to MCP connection ${connectionId} (workspace ${W}) was refused by its service as Consola registered there (invalid_redirect_uri).`,
    ]);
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
    expect((await secretsNow(connectionId)).access).toBeNull();
  });

  it('keeps nothing for someone who left while the service answered, and gives up what it gave', async () => {
    const connectionId = await tracker();
    const { params, signIn } = await started(connectionId);
    relay.meanwhile = async () => membership.remove(W, 'person-eli');
    expect(await signIn.finish(eliAsking, { code: 'c', state: params.state, iss: ISSUER })).toBe(
      'not_allowed',
    );
    await afterAnswers();
    expect((await secretsNow(connectionId)).access).toBeNull();
    expect(revoked()).toEqual(['rt-1', 'at-1']);
  });

  it('forgets a sign-in saved just as its person left', async () => {
    const connectionId = await tracker();
    // They leave between the last question and the save.
    const leaving: ConnectionStore = {
      ...store,
      saveSignIn: async (...args) => {
        membership.remove(W, 'person-eli');
        await store.forgetPerson(W, 'person-eli');
        return store.saveSignIn(...args);
      },
    };
    const { params, signIn } = await started(connectionId, signInWith({ store: leaving }));
    expect(await signIn.finish(eliAsking, { code: 'c', state: params.state, iss: ISSUER })).toBe(
      'not_allowed',
    );
    await afterAnswers();
    expect((await secretsNow(connectionId)).access).toBeNull();
    expect(await found(connectionId)).toMatchObject({
      health: 'needs_reconnect',
      reconnectReason: 'person_left',
    });
    expect(revoked()).toEqual(['rt-1', 'at-1']);
  });

  it('gives up the tokens it cannot keep: the connection moved or went, or the save failed', async () => {
    const connectionId = await tracker();
    const moved = await started(connectionId);
    relay.meanwhile = async () => {
      relay.meanwhile = async () => {};
      await connections().edit(eli(), connectionId, { url: 'https://mcp.other.example/mcp' });
    };
    expect(
      await moved.signIn.finish(eliAsking, { code: 'c', state: moved.params.state, iss: ISSUER }),
    ).toBe('connection_changed');
    await afterAnswers();
    expect(revoked()).toEqual(['rt-1', 'at-1']);

    relay.asked.length = 0;
    const failing: ConnectionStore = {
      ...store,
      saveSignIn: async () => {
        throw new Error('deadlock detected');
      },
    };
    const lost = await started(connectionId, signInWith({ store: failing }));
    await expect(
      lost.signIn.finish(eliAsking, { code: 'c', state: lost.params.state, iss: ISSUER }),
    ).rejects.toMatchObject({ connectionId, cause: new Error('deadlock detected') });
    await afterAnswers();
    expect(revoked()).toEqual(['rt-2', 'at-2']);
  });

  it('gives up the tokens a new sign-in replaced, but for one the service gave again', async () => {
    const connectionId = await tracker();
    const first = await started(connectionId);
    await first.signIn.finish(eliAsking, { code: 'c', state: first.params.state, iss: ISSUER });
    await afterAnswers();
    expect(revoked()).toEqual([]);
    relay.tokens = (n) => ({
      kind: 'tokens',
      accessToken: `at-${n}`,
      refreshToken: 'rt-1',
      expiresIn: 3600,
    });
    const again = await started(connectionId);
    expect(
      await again.signIn.finish(eliAsking, { code: 'c', state: again.params.state, iss: ISSUER }),
    ).toBe('connected');
    await afterAnswers();
    expect(revoked()).toEqual(['at-1']);
    expect(await refreshTokenOf(connectionId)).toBe('rt-1');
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
    expect(await credentialsWith().secretFor(connection)).toMatchObject({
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
    expect(answers).toMatchObject(
      Array.from({ length: 6 }, () => ({ kind: 'secret', secret: 'at-2' })),
    );
    const refreshes = relay.asked.filter((each) => each.route === 'refresh');
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]?.input).toMatchObject({
      refreshToken: 'rt-1',
      resource: SERVER,
      clientSecret: 'client-secret-registered',
    });
    expect(await refreshTokenOf(connectionId)).toBe('rt-1');
    expect((await secretsNow(connectionId)).access?.grantedBy).toBe('person-eli');
  });

  it('share one refresh in a process: its callers claim the lease once between them', async () => {
    const connectionId = await signedIn();
    const connection = await found(connectionId);
    now += 3600;
    relay.refreshMs = 50;
    let claims = 0;
    const counting: ConnectionStore = {
      ...store,
      claimRefresh: (...args) => {
        claims += 1;
        return store.claimRefresh(...args);
      },
    };
    const credentials = credentialsWith([], { store: counting });
    await Promise.all(Array.from({ length: 6 }, () => credentials.secretFor(connection)));
    expect(claims).toBe(1);
  });

  it('refresh once across processes: another waits out the lease and uses what was saved', async () => {
    const connectionId = await signedIn();
    const connection = await found(connectionId);
    now += 3600;
    relay.refreshMs = 300;
    const answers = await Promise.all([
      credentialsWith().secretFor(connection),
      credentialsWith().secretFor(connection),
    ]);
    expect(answers).toMatchObject(
      Array.from({ length: 2 }, () => ({ kind: 'secret', secret: 'at-2' })),
    );
    expect(refreshesAsked()).toHaveLength(1);
    expect(await db.select().from(connectionRefreshes)).toEqual([]);
  });

  it('wait a bounded time for a slow service, whose answer is saved all the same', async () => {
    const connectionId = await signedIn();
    const connection = await found(connectionId);
    now += 3600;
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    relay.meanwhile = () => answered;
    const waited: number[] = [];
    const waits: Waits = {
      wait: async (ms) => {
        waited.push(ms);
      },
    };
    const credentials = credentialsWith([], { waits });
    // The caller gives up, and the refresh goes on: the relay gave up on the ask by then.
    expect(await credentials.secretFor(connection)).toEqual({ kind: 'unavailable' });
    expect(waited).toEqual([RUN_WAITS_MS]);
    answer();
    await credentials.settled();
    expect(await refreshTokenOf(connectionId)).toBe('rt-2');
    expect(await credentials.secretFor(connection)).toMatchObject({
      kind: 'secret',
      secret: 'at-2',
    });
    expect(refreshesAsked()).toHaveLength(1);
  });

  it('hold no lock or connection while the service answers', async () => {
    const connectionId = await signedIn();
    const connection = await found(connectionId);
    now += 3600;
    // PGlite runs one transaction at a time, so a refresh that held one would wait here for good.
    relay.meanwhile = async () => {
      await store.listMcp('another-workspace');
      await store.setHealth(W, connectionId, 'unreachable');
    };
    expect(await credentialsWith().secretFor(connection)).toMatchObject({
      kind: 'secret',
      secret: 'at-2',
    });
  });

  it('ask a service that could not be reached once in a few seconds, not once per call', async () => {
    const connectionId = await signedIn();
    const connection = await found(connectionId);
    now += 3600;
    relay.tokens = () => ({ kind: 'relay_unavailable' });
    const credentials = credentialsWith();
    for (let n = 0; n < 4; n++) {
      expect(await credentials.secretFor(connection)).toEqual({ kind: 'unavailable' });
    }
    expect(refreshesAsked()).toHaveLength(1);
    now += 6;
    relay.tokens = (n) => ({
      kind: 'tokens',
      accessToken: `at-${n}`,
      refreshToken: `rt-${n}`,
      expiresIn: 3600,
    });
    expect((await credentials.secretFor(connection)).kind).toBe('secret');
    expect(refreshesAsked()).toHaveLength(2);
  });

  it('save a refresh again when the database fails, and use no token that was not saved', async () => {
    const connectionId = await signedIn();
    const connection = await found(connectionId);
    now += 3600;
    let failures = 2;
    const flaky: ConnectionStore = {
      ...store,
      saveRefresh: async (...args) => {
        if (failures-- > 0) throw new Error('timeout exceeded when trying to connect');
        return store.saveRefresh(...args);
      },
    };
    const waits: Waits = { wait: (ms, signal) => systemWaits.wait(Math.min(ms, 5), signal) };
    const patient: Waits = {
      wait: (ms, signal) => (ms === RUN_WAITS_MS ? systemWaits.wait(ms, signal) : waits.wait(ms)),
    };
    expect(
      await credentialsWith([], { store: flaky, waits: patient }).secretFor(connection),
    ).toMatchObject({ kind: 'secret', secret: 'at-2' });
    expect(await refreshTokenOf(connectionId)).toBe('rt-2');

    now += 3600;
    failures = 99;
    expect(
      await credentialsWith([], { store: flaky, waits: patient }).secretFor(
        await found(connectionId),
      ),
    ).toEqual({ kind: 'unavailable' });
    expect(reported.messages().join('\n')).toContain('could not be saved');
    expect(reported.messages().join('\n')).not.toMatch(/at-3|rt-3/);
  });

  it('lose no new refresh token to a lease taken over, and need no reconnecting for it', async () => {
    const connectionId = await signedIn();
    const connection = await found(connectionId);
    now += 3600;
    relay.meanwhile = async () => {
      relay.meanwhile = async () => {};
      // The first holder stalls past its lease: another process takes it over, sends the same
      // token, and the service, which has spent it, refuses.
      await db.execute(sql`update connection_refresh set until = now() - interval '1 second'`);
      const issue = relay.tokens;
      relay.tokens = () => ({ kind: 'refused', code: 'invalid_grant' });
      expect((await credentialsWith().secretFor(connection)).kind).toBe('needs_reconnect');
      relay.tokens = issue;
    };
    const slow = await credentialsWith().secretFor(connection);
    expect(slow.kind).toBe('secret');
    expect(await refreshTokenOf(connectionId)).toMatch(/^rt-/);
    // What the first holder saved works, so the connection does.
    expect((await found(connectionId)).health).toBe('unchecked');
    expect(await credentialsWith().secretFor(await found(connectionId))).toEqual(slow);
  });

  it('refresh with the settings the claim read, never those read before it', async () => {
    const connectionId = await signedIn();
    const before = await found(connectionId);
    now += 3600;
    const elsewhere = 'https://auth.elsewhere.example';
    // Signed in to again, at another issuer, after the caller read the connection.
    const again: ConnectionStore = {
      ...store,
      claimRefresh: async (...args) => {
        const { access, refresh } = await secretsNow(connectionId);
        if (!access || !refresh || !before.settings.oauth) throw new Error('no sign-in');
        await store.saveSignIn(W, connectionId, {
          version: before.credentialVersion,
          settings: {
            ...before.settings,
            oauth: {
              ...before.settings.oauth,
              issuer: elsewhere,
              tokenEndpoint: `${elsewhere}/token`,
              client: { kind: 'registered', clientId: 'client-elsewhere', authMethod: 'none' },
            },
          },
          tokens: { access, refresh, grantedBy: 'person-eli' },
          clientSecret: null,
        });
        return store.claimRefresh(...args);
      },
    };
    // What came back is the new sign-in's, so it is saved, and the caller that read the old gets none.
    expect((await credentialsWith([], { store: again }).secretFor(before)).kind).toBe(
      'unavailable',
    );
    expect((await credentialsWith().secretFor(await found(connectionId))).kind).toBe('secret');
    expect(refreshesAsked().map((each) => each.input)).toMatchObject([
      { tokenEndpoint: `${elsewhere}/token`, clientId: 'client-elsewhere', clientSecret: null },
    ]);
  });

  it('hand no token to a call made to another address than its own', async () => {
    const connectionId = await signedIn();
    const before = await found(connectionId);
    const there = 'https://mcp.tracker.example/v2/mcp';
    await connections().edit(eli(), connectionId, { url: there });
    const { params, signIn } = await started(connectionId);
    await signIn.finish(eliAsking, { code: 'c', state: params.state, iss: ISSUER });
    expect(await credentialsWith().secretFor(before)).toEqual({ kind: 'unavailable' });
    expect((await credentialsWith().secretFor(await found(connectionId))).kind).toBe('secret');
  });

  it('save no refresh over a sign-in forgotten meanwhile, and give up what came back', async () => {
    const connectionId = await signedIn();
    const connection = await found(connectionId);
    now += 3600;
    relay.meanwhile = async () => {
      await connections().edit(eli(), connectionId, { url: 'https://mcp.tracker.example/v2/mcp' });
    };
    expect(await credentialsWith().secretFor(connection)).toEqual({ kind: 'unavailable' });
    await afterAnswers();
    expect((await secretsNow(connectionId)).access).toBeNull();
    expect((await found(connectionId)).health).toBe('unchecked');
    expect(revoked().sort()).toEqual(['at-1', 'at-2', 'rt-1', 'rt-2']);
  });

  it('carry nothing while it needs reconnecting, until a Check finds its sign-in works or it is signed in again', async () => {
    const connectionId = await signedIn();
    await store.setHealth(W, connectionId, 'needs_reconnect');
    expect((await credentialsWith().secretFor(await found(connectionId))).kind).toBe(
      'needs_reconnect',
    );
    expect(reported.messages()).toEqual([]);
    expect(await connections().check(eli(), connectionId)).toMatchObject({
      kind: 'checked',
      connection: { health: 'ok' },
    });
    expect((await credentialsWith().secretFor(await found(connectionId))).kind).toBe('secret');
    // Found so since the caller read the connection.
    const before = await found(connectionId);
    await store.setHealth(W, connectionId, 'needs_reconnect');
    expect((await credentialsWith().secretFor(before)).kind).toBe('needs_reconnect');
  });

  it('need signing in again once the server takes their token no more, and only then', async () => {
    const connectionId = await signedIn();
    const answering = (kind: 'unauthorized' | 'refused') =>
      connections([], { probe: { probe: async () => ({ kind, message: 'The server said no.' }) } });
    expect(await answering('refused').check(eli(), connectionId)).toMatchObject({
      connection: { health: 'refused', actsAs: 'person-eli' },
    });
    expect(await answering('unauthorized').check(eli(), connectionId)).toMatchObject({
      connection: { health: 'needs_reconnect', actsAs: 'person-eli' },
    });
    expect(reported.messages().at(-1)).toBe(
      `MCP connection ${connectionId} (workspace ${W}) needs reconnecting: its server refused its token.`,
    );
    // Signing in again works, and so would the server taking the token after all.
    expect(await connections().check(eli(), connectionId)).toMatchObject({
      connection: { health: 'ok' },
    });
  });

  /** The tracker as a Check asks it: it takes each token `takes` does, and answers 401 to the rest. */
  function checking(
    takes: (token: string) => boolean,
    overrides: Partial<Parameters<typeof createMcpConnections>[0]> = {},
  ) {
    const sent: string[] = [];
    const mcp = connections([], {
      probe: {
        probe: async ({ headers }) => {
          const token = (headers.authorization ?? '').replace('Bearer ', '');
          sent.push(token);
          return takes(token)
            ? {
                kind: 'tools',
                tools: [{ name: 'list_tickets', inputSchema: {}, readOnly: true }],
                toolsHash: 'a'.repeat(64),
              }
            : { kind: 'unauthorized', message: 'The server said 401.' };
        },
      },
      ...overrides,
    });
    return { mcp, sent };
  }

  it('are refreshed once, and asked once more, when the server takes their token no more', async () => {
    const connectionId = await signedIn();
    const { mcp, sent } = checking((token) => token === 'at-2');
    expect(await mcp.check(eli(), connectionId)).toMatchObject({
      kind: 'checked',
      connection: { health: 'ok' },
    });
    expect(sent).toEqual(['at-1', 'at-2']);
    expect(refreshesAsked()).toHaveLength(1);
    expect(await refreshTokenOf(connectionId)).toBe('rt-2');
    expect(reported.messages()).toEqual([]);
    expect(await credentialsWith().secretFor(await found(connectionId))).toMatchObject({
      secret: 'at-2',
    });
  });

  it('need signing in again once the server takes neither their token nor its renewal', async () => {
    const connectionId = await signedIn();
    const { mcp, sent } = checking(() => false);
    expect(await mcp.check(eli(), connectionId)).toMatchObject({
      connection: { health: 'needs_reconnect' },
    });
    expect(sent).toEqual(['at-1', 'at-2']);
    expect(refreshesAsked()).toHaveLength(1);
    expect(reported.messages()).toEqual([
      `MCP connection ${connectionId} (workspace ${W}) needs reconnecting: its server refused its token.`,
    ]);
  });

  it('need signing in again at a 401 with no way to renew their token, or one the service refuses', async () => {
    relay.tokens = (n) => ({
      kind: 'tokens',
      accessToken: `at-${n}`,
      refreshToken: null,
      expiresIn: 3600,
    });
    const without = await signedIn();
    const one = checking(() => false);
    expect(await one.mcp.check(eli(), without)).toMatchObject({
      connection: { health: 'needs_reconnect' },
    });
    expect(one.sent).toEqual(['at-1']);
    expect(refreshesAsked()).toEqual([]);

    relay.tokens = (n) => ({
      kind: 'tokens',
      accessToken: `at-${n}`,
      refreshToken: `rt-${n}`,
      expiresIn: 3600,
    });
    const withOne = await signedIn([], 'tracker-two');
    relay.tokens = () => ({ kind: 'refused', code: 'invalid_grant' });
    const two = checking(() => false);
    expect(await two.mcp.check(eli(), withOne)).toMatchObject({
      connection: { health: 'needs_reconnect' },
    });
    expect(two.sent).toEqual(['at-2']);
    expect(refreshesAsked()).toHaveLength(1);
  });

  it('are left as they are at a 401 while the service that would renew their token does not answer', async () => {
    const connectionId = await signedIn();
    relay.tokens = () => ({ kind: 'unavailable' });
    const { mcp, sent } = checking(() => false);
    expect(await mcp.check(eli(), connectionId)).toEqual({
      kind: 'check-failed',
      reason: 'token_unreachable',
    });
    expect(sent).toEqual(['at-1']);
    expect((await found(connectionId)).health).toBe('ok');
  });

  it('are not called bad for an old token when someone signs in again as it is checked', async () => {
    const connectionId = await signedIn();
    const real = credentialsWith();
    let first = true;
    const { mcp, sent } = checking((token) => token === 'at-2', {
      credentials: {
        ...real,
        // The new sign-in is saved between the token's reading and the server's answer to it.
        secretFor: async (...args) => {
          const credential = await real.secretFor(...args);
          if (first) {
            first = false;
            const again = await started(connectionId);
            const { state } = again.params;
            await again.signIn.finish(eliAsking, { code: 'c', state, iss: ISSUER });
          }
          return credential;
        },
      },
    });
    expect(await mcp.check(eli(), connectionId)).toMatchObject({ connection: { health: 'ok' } });
    expect(sent).toEqual(['at-1', 'at-2']);
    expect(refreshesAsked()).toEqual([]);
    expect(reported.messages()).toEqual([]);
  });

  it('are left as they are by a refusal of a token someone has replaced meanwhile', async () => {
    const connectionId = await signedIn();
    const replaced = connections([], {
      probe: {
        probe: async () => {
          const again = await started(connectionId);
          const { state } = again.params;
          await again.signIn.finish(eliAsking, { code: 'c', state, iss: ISSUER });
          return { kind: 'unauthorized', message: 'The server said no.' };
        },
      },
    });
    expect(await replaced.check(eli(), connectionId)).toMatchObject({
      connection: { health: 'ok' },
    });
  });

  it('are no one’s once the person they acted as left, whatever a Check says', async () => {
    const connectionId = await signedIn();
    const before = await found(connectionId);
    await store.forgetPerson(W, 'person-eli');
    membership.put(W, 'person-gus', 'owner');
    const gus = callerAs('person-gus', 'owner', W);
    expect((await credentialsWith().secretFor(before)).kind).toBe('needs_reconnect');
    expect(await connections().check(gus, connectionId)).toMatchObject({
      connection: { health: 'needs_reconnect', reconnectReason: 'person_left', actsAs: null },
    });
    const signIn = signInWith();
    const answer = await signIn.start(gus, connectionId, SHOWN);
    if (answer.kind !== 'started') throw new Error(answer.kind);
    const state = new URL(answer.url).searchParams.get('state') ?? '';
    const asking = { personId: 'person-gus', sessionId: 'session-of-person-gus' };
    expect(await signIn.finish(asking, { code: 'c', state, iss: ISSUER })).toEqual({
      result: 'connected',
      connectionId,
    });
    expect(await found(connectionId)).toMatchObject({ health: 'ok', reconnectReason: null });
  });

  it('need reconnecting once the service refuses a refresh, and change nothing when it did not answer', async () => {
    const connectionId = await signedIn();
    const connection = await store.findMcp(W, connectionId);
    if (!connection) throw new Error('gone');
    now += 3600;
    relay.tokens = () => ({ kind: 'unavailable' });
    expect(await credentialsWith().secretFor(connection)).toEqual({
      kind: 'unavailable',
      at: 'token_address',
    });
    expect((await store.findMcp(W, connectionId))?.health).toBe('ok');
    relay.tokens = () => ({ kind: 'refused', code: 'invalid_grant' });
    expect((await credentialsWith().secretFor(connection)).kind).toBe('needs_reconnect');
    expect((await store.findMcp(W, connectionId))?.health).toBe('needs_reconnect');
    expect(reported.messages().join('\n')).not.toMatch(/at-1|rt-1/);
  });

  it('open no token moved to another row or another connection (token substitution)', async () => {
    const connectionId = await signedIn();
    const other = await tracker('https://mcp.tracker.example/other', 'tracker-other');
    const held = await secretsNow(connectionId);
    if (!held.access || !held.refresh) throw new Error('no tokens');
    // The access token sealed for one connection, copied as another's, and as a refresh token.
    await store.saveSignIn(W, other, {
      version: (await found(other)).credentialVersion,
      settings: {
        ...(await store.findMcp(W, connectionId))!.settings,
        url: 'https://mcp.tracker.example/other',
      },
      tokens: {
        access: { ...held.access, issuedAt: null, expiresAt: null },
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
    await afterAnswers();
    expect(await secretsNow(connectionId)).toEqual({
      key: null,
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
    await afterAnswers();
    expect(
      relay.asked.map((each) => [each.route, (each.input as { tokenKind: string }).tokenKind]),
    ).toEqual([
      ['revoke', 'refresh_token'],
      ['revoke', 'access_token'],
    ]);
  });

  it('revoke, as it is removed, the very tokens that went: one refreshed just before', async () => {
    const connectionId = await signedIn();
    now += 3600;
    const refreshing: ConnectionStore = {
      ...store,
      remove: async (...args) => {
        await credentialsWith().secretFor(await found(connectionId));
        return store.remove(...args);
      },
    };
    await connections([], { store: refreshing }).remove(eli(), connectionId);
    await afterAnswers();
    expect(revoked()).toEqual(['rt-2', 'at-2']);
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
