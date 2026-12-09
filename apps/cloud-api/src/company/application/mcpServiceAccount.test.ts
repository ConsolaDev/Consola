import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemWaits } from '../adapters/clock/systemWaits.js';
import { createConnectionStore } from '../adapters/persistence/connections.js';
import type { Database } from '../adapters/persistence/database.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import { createSignInStateSigner, signInRandom } from '../adapters/relay/signInSecrets.js';
import { sameSite } from '../adapters/relay/sites.js';
import { createBoundSealer } from '../adapters/sealing/secretSealer.js';
import type { CloudSession } from '../domain/cloudSession.js';
import { sealBinding } from '../domain/mcpConnections.js';
import type { StoredConnection } from '../domain/mcpConnections.js';
import { REFRESH_BEFORE_SECONDS } from '../domain/mcpSignIn.js';
import type { RelayRun } from '../domain/relay.js';
import type {
  ClientCredentialsAnswer,
  ConnectionStore,
  ProbeAnswer,
  RelaySignIn,
  TokensAnswer,
  Waits,
} from './connectionPorts.js';
import { createMcpConnections } from './mcpConnections.js';
import type { McpConnectionInput } from './mcpConnections.js';
import { createMcpCredentials } from './mcpCredentials.js';
import { createMcpSignIn } from './mcpSignIn.js';
import { shownConnections, shownSignIn } from './mcpShown.test-helpers.js';
import type { ShownCredentials } from './mcpShown.test-helpers.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import { createRelayRuns } from './relayRuns.js';

/**
 * Service accounts, and changing who a connection acts as, on the real stores and a real sealer.
 * The relay is stood in for: sprocket's tracker, its issuer and every secret are made up.
 */

const W = 'sprocket';
const SERVER = 'https://mcp.tracker.example/mcp';
const ISSUER = 'https://auth.tracker.example';
const HOST = 'auth.tracker.example';
const START = 1_796_000_000;
const SECRET = 'cs-sprocket-0123456789';

const LISTED: ProbeAnswer = {
  kind: 'tools',
  tools: [{ name: 'list_tickets', inputSchema: {}, readOnly: true }],
  toolsHash: 'a'.repeat(64),
};
const OFFERED: ClientCredentialsAnswer = {
  kind: 'offered',
  issuer: ISSUER,
  tokenEndpoint: `${ISSUER}/token`,
  revocationEndpoint: `${ISSUER}/revoke`,
  resource: SERVER,
  authMethod: 'client_secret_post',
};

let db: Database;
let close: () => Promise<void>;
let store: ConnectionStore;
let membership: FakeMembership;
let sealer: ReturnType<typeof createBoundSealer>;
let now: number;
let reported: MemoryLog;
let after: Array<Promise<void>>;
let made: number;
let issued: number;
let offer: ClientCredentialsAnswer;
/** What the token address answers: by default a token of an hour, numbered. */
let token: () => TokensAnswer;
/** What the server answers a probe with this credential. */
let probe: (header: string) => ProbeAnswer;
/** What happens while a probe is under way. */
let meanwhile: () => Promise<void>;
let asked: Array<{ route: string; input: Record<string, unknown> }>;
let probed: Array<Record<string, string>>;
/** Each address a probe reached, with the credential it carried there. */
let probedAt: Array<[string, string]>;

const later = (task: () => Promise<void>) => void after.push(task());
const eli = () => callerAs('person-eli', 'admin', W);
const dana = () => callerAs('person-dana', 'owner', W);
const clock = { nowSeconds: () => now };

const given = (n: number): TokensAnswer => ({
  kind: 'tokens',
  accessToken: `at-${n}`,
  refreshToken: null,
  expiresIn: 3600,
});

const relay: RelaySignIn = {
  async discover(url) {
    asked.push({ route: 'discover', input: { url } });
    return {
      kind: 'sign_in',
      resource: SERVER,
      issuer: ISSUER,
      authorizationEndpoint: `${ISSUER}/authorize`,
      tokenEndpoint: `${ISSUER}/token`,
      registrationEndpoint: `${ISSUER}/register`,
      revocationEndpoint: `${ISSUER}/revoke`,
      scope: null,
      clientIdMetadataDocument: false,
      issPromised: true,
      authMethods: ['none'],
    };
  },
  async options(url) {
    const signIn = await this.discover(url);
    if (signIn.kind === 'relay_unavailable') return signIn;
    return { kind: 'options', signIn, clientCredentials: offer };
  },
  async register() {
    return { kind: 'registered', clientId: 'client-1', clientSecret: null, authMethod: 'none' };
  },
  async exchange() {
    return { kind: 'tokens', accessToken: 'at-person', refreshToken: 'rt-person', expiresIn: 3600 };
  },
  async refresh() {
    return { kind: 'unavailable' };
  },
  async clientCredentials(input) {
    asked.push({ route: 'clientCredentials', input });
    return token();
  },
  async revoke(input) {
    asked.push({ route: 'revoke', input });
    return true;
  },
};
const tokensAsked = () => asked.filter((each) => each.route === 'clientCredentials');
const revoked = () => asked.filter((e) => e.route === 'revoke').map((e) => e.input.token);

const credentials = (waits: Waits = systemWaits) =>
  createMcpCredentials({
    store,
    sealer,
    relay,
    configured: [],
    clock,
    ids: { newId: () => `lease-${++made}` },
    waits,
    log: reported.log,
  });

const mcp = () =>
  shownConnections(
    createMcpConnections({
      store,
      sealer,
      credentials: credentials(),
      probe: {
        async probe({ url, headers }) {
          probed.push(headers);
          probedAt.push([url, Object.values(headers)[0] ?? '']);
          await meanwhile();
          return probe(Object.values(headers)[0] ?? '');
        },
      },
      relay,
      membership,
      sameSite,
      ...createDrizzleStores(db),
      clock,
      ids: { newId: () => `conn-${++made}` },
      loopback: false,
      later,
      log: reported.log,
    }),
    { store: () => store },
  );

const signIn = () =>
  shownSignIn(
    createMcpSignIn({
      store,
      sealer,
      relay,
      states: createSignInStateSigner('sprocket-auth-secret-that-is-long-enough-to-derive'),
      random: signInRandom,
      membership,
      clock,
      publicUrl: 'https://consola.sprocket.example',
      configured: [],
      loopback: false,
      sameSite,
      credentials: credentials(),
      later,
      trySignIn: (...asked) => mcp().trySignIn(...asked),
      afterSignIn: (target) => mcp().afterSignIn(target),
      log: reported.log,
    }),
    { store: () => store },
  );

const base = { name: 'tracker', displayName: 'Tracker', url: SERVER, apiKey: '' };
const workspace = { owner: { kind: 'workspace' as const }, grants: [] };
const serviceInput: McpConnectionInput = {
  ...base,
  ...workspace,
  auth: 'client_credentials',
  clientId: 'sprocket-agent',
  clientSecret: SECRET,
  tokenHost: HOST,
};
const key: ShownCredentials = { auth: 'api_key', url: SERVER, apiKey: 'sk-sprocket-1' };
const service: ShownCredentials = {
  auth: 'client_credentials',
  url: SERVER,
  tokenHost: HOST,
  clientId: 'sprocket-agent',
  clientSecret: SECRET,
};

async function added(input: McpConnectionInput): Promise<string> {
  const answer = await mcp().add(eli(), input);
  if (answer.kind !== 'added') throw new Error(`not added: ${answer.kind}`);
  return answer.connection.connectionId;
}
const found = async (id: string): Promise<StoredConnection> => {
  const connection = await store.findMcp(W, id);
  if (connection === null) throw new Error('gone');
  return connection;
};
const viewed = async (id: string) =>
  (await mcp().list(eli())).connections.find((each) => each.connectionId === id);
const secrets = async (id: string) => (await store.signInNow(W, id))?.secrets;
/** What calls to the connection carry now, as a run's would. */
const carried = async (id: string) => credentials().secretFor(await found(id));

/** Begins a sign-in to `id` as `who`, and answers the callback that finishes it. */
async function begun(id: string, who = eli()) {
  const cases = signIn();
  const start = await cases.start(who, id, { url: SERVER, signInHost: HOST });
  if (start.kind !== 'started') throw new Error(`not started: ${start.kind}`);
  const state = new URL(start.url).searchParams.get('state') ?? '';
  return async () =>
    (
      await cases.finish(
        { personId: who.personId, sessionId: who.sessionId },
        { code: 'code-1', state, iss: ISSUER },
      )
    ).result;
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  store = createConnectionStore(db);
  membership = fakeMembership();
  await makeTestWorkspace(db, membership, W, [
    ['person-dana', 'owner'],
    ['person-eli', 'admin'],
  ]);
  sealer = createBoundSealer(Buffer.alloc(32, 7).toString('base64'));
  now = START;
  reported = memoryLog();
  after = [];
  made = 0;
  issued = 0;
  asked = [];
  probed = [];
  probedAt = [];
  offer = OFFERED;
  token = () => given(++issued);
  probe = () => LISTED;
  meanwhile = async () => {};
});
afterEach(async () => {
  await Promise.all(after);
  await close();
});

describe('a connection that acts as a service account', () => {
  it('is added with its secret sealed, its token got from the host shown, and its tools read', async () => {
    const id = await added(serviceInput);
    expect(await viewed(id)).toMatchObject({
      auth: 'client_credentials',
      actsAs: null,
      serviceAccount: { clientId: 'sprocket-agent', tokenHost: HOST, scope: null },
      health: 'ok',
      tools: { names: [{ name: 'list_tickets', readOnly: true }] },
    });
    expect(tokensAsked()).toEqual([
      {
        route: 'clientCredentials',
        input: {
          clientId: 'sprocket-agent',
          clientSecret: SECRET,
          authMethod: 'client_secret_post',
          tokenEndpoint: `${ISSUER}/token`,
          resource: SERVER,
          scope: null,
        },
      },
    ]);
    expect(probed).toEqual([{ authorization: 'Bearer at-1' }]);
    const held = await secrets(id);
    expect(held).toMatchObject({ key: null, refresh: null });
    expect(
      held?.clientSecret &&
        sealer.open(held.clientSecret.sealed, sealBinding(W, id, 'client_secret')),
    ).toBe(SECRET);
    const all = JSON.stringify([await viewed(id), await found(id), reported.text()]);
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain('at-1');
  });

  it('is not added where the server takes none, or its token address is not at the host shown', async () => {
    offer = { kind: 'none', reason: 'not_offered' };
    expect(await mcp().add(eli(), serviceInput)).toEqual({
      kind: 'no-client-credentials',
      reason: 'not_offered',
    });
    offer = { ...OFFERED, tokenEndpoint: 'https://auth.cobalt.example/token' };
    expect(await mcp().add(eli(), serviceInput)).toEqual({ kind: 'token-host-moved' });
    expect(await store.listMcp(W)).toEqual([]);
    expect(tokensAsked()).toEqual([]);
  });

  it('of another site’s token host is added only once that is accepted, and nothing is sent before', async () => {
    const url = 'https://mcp.trakcer.example/mcp';
    const lookalike = { ...serviceInput, url };
    const other = { kind: 'other-site', serverHost: 'mcp.trakcer.example', tokenHost: HOST };
    expect(await mcp().add(eli(), lookalike)).toEqual(other);
    expect(await store.listMcp(W)).toEqual([]);
    expect(tokensAsked()).toEqual([]);
    // Accepting it is for the host shown alone.
    expect(
      await mcp().add(eli(), {
        ...lookalike,
        acceptsOtherSite: true,
        tokenHost: 'auth.trakcer.example',
      }),
    ).toEqual({ kind: 'token-host-moved' });
    expect(await mcp().add(eli(), { ...lookalike, acceptsOtherSite: true })).toMatchObject({
      kind: 'added',
      connection: { url, serviceAccount: { tokenHost: HOST }, health: 'ok' },
    });
  });

  it('is refused in words without its id or secret, or with a key', async () => {
    expect(
      await mcp().add(eli(), {
        ...serviceInput,
        apiKey: 'sk-1',
        clientId: 'a b',
        clientSecret: '',
        scope: 'read  write',
      }),
    ).toMatchObject({
      kind: 'invalid',
      problems: [
        { field: 'apiKey' },
        { field: 'clientId' },
        { field: 'clientSecret' },
        { field: 'scope' },
      ],
    });
  });

  it('never sends its secret anywhere but the address it was saved with', async () => {
    const id = await added(serviceInput);
    offer = { ...OFFERED, tokenEndpoint: 'https://auth.cobalt.example/token' };
    now += 3600;
    expect(await carried(id)).toMatchObject({ kind: 'secret', secret: 'at-2' });
    expect(tokensAsked().map((each) => each.input.tokenEndpoint)).toEqual([
      `${ISSUER}/token`,
      `${ISSUER}/token`,
    ]);
  });

  it('keeps its token until it is close to its end, then gets one for every caller at once', async () => {
    const id = await added(serviceInput);
    now += 3600 - REFRESH_BEFORE_SECONDS - 1;
    expect(await carried(id)).toMatchObject({ secret: 'at-1' });
    now += 1;
    const cases = credentials();
    const connection = await found(id);
    const all = await Promise.all([1, 2, 3].map(() => cases.secretFor(connection)));
    expect(all.map((each) => each.kind === 'secret' && each.secret)).toEqual([
      'at-2',
      'at-2',
      'at-2',
    ]);
    expect(tokensAsked()).toHaveLength(2);
    // Another process reads the one that was saved.
    expect(await carried(id)).toMatchObject({ secret: 'at-2' });
    expect(tokensAsked()).toHaveLength(2);
  });

  it('needs new credentials once its token address refuses them, and a Check that works clears it', async () => {
    token = () => ({ kind: 'refused', code: 'invalid_client' });
    const id = await added(serviceInput);
    expect(await viewed(id)).toMatchObject({
      health: 'needs_reconnect',
      reconnectReason: 'credentials_refused',
    });
    expect(await carried(id)).toMatchObject({ kind: 'needs_reconnect' });
    expect(tokensAsked()).toHaveLength(1);
    expect(reported.messages().join('\n')).toContain('invalid_client');
    token = () => given(++issued);
    expect(await mcp().check(eli(), id)).toMatchObject({
      kind: 'checked',
      connection: { health: 'ok', reconnectReason: null },
    });
  });

  it('needs new credentials once its token address refuses them in words OAuth does not name', async () => {
    const id = await added(serviceInput);
    now += 3600;
    token = () => ({ kind: 'refused', code: 'other_error' });
    expect(await carried(id)).toMatchObject({ kind: 'needs_reconnect' });
    expect(await viewed(id)).toMatchObject({
      health: 'needs_reconnect',
      reconnectReason: 'credentials_refused',
    });
    expect(reported.messages().join('\n')).toContain('(other_error)');
    expect(await mcp().replaceCredentials(dana(), id, service)).toEqual({
      kind: 'check-failed',
      reason: 'credentials_refused',
    });
  });

  it('is as it was when a page in the way answers for its token address', async () => {
    const id = await added(serviceInput);
    now += 3600;
    // What the relay says of a 403 page, a 404 or HTML with a 200, and an older relay of either.
    token = () => ({ kind: 'refused', code: 'other' });
    expect(await carried(id)).toMatchObject({ kind: 'unavailable' });
    expect(await found(id)).toMatchObject({ health: 'ok', reconnectReason: null });
    token = () => given(++issued);
    expect(await carried(id)).toMatchObject({ kind: 'secret', secret: 'at-2' });
  });

  it('is as it was while its token address does not answer', async () => {
    const id = await added(serviceInput);
    now += 3600;
    token = () => ({ kind: 'unavailable' });
    expect(await carried(id)).toMatchObject({ kind: 'unavailable' });
    expect((await found(id)).health).toBe('ok');
  });

  it('carries the token it holds until that ends, while its token address does not answer', async () => {
    const id = await added(serviceInput);
    now += 3600 - REFRESH_BEFORE_SECONDS;
    for (const answer of [
      { kind: 'unavailable' },
      { kind: 'refused', code: 'other' },
      { kind: 'relay_unavailable' },
    ] satisfies TokensAnswer[]) {
      token = () => answer;
      expect(await carried(id)).toMatchObject({ kind: 'secret', secret: 'at-1' });
    }
    expect(await mcp().check(eli(), id)).toMatchObject({
      kind: 'checked',
      connection: { health: 'ok' },
    });
    // Nor does it wait for one that hangs: the ask goes on, for the next.
    const { clientCredentials } = relay;
    let answer: (value: TokensAnswer) => void = () => {};
    const hangs = new Promise<TokensAnswer>((resolve) => {
      answer = resolve;
    });
    relay.clientCredentials = () => hangs;
    try {
      const cases = credentials({ wait: async () => {} });
      expect(await cases.secretFor(await found(id))).toMatchObject({ secret: 'at-1' });
      answer({ kind: 'unavailable' });
      await cases.settled();
    } finally {
      relay.clientCredentials = clientCredentials;
    }
    token = () => ({ kind: 'unavailable' });
    // One its server refused is never sent again.
    const refused = (await secrets(id))?.access?.sealed ?? null;
    expect(await credentials().secretFor(await found(id), { refused })).toMatchObject({
      kind: 'unavailable',
    });
    now += REFRESH_BEFORE_SECONDS - 1;
    expect(await carried(id)).toMatchObject({ kind: 'secret', secret: 'at-1' });
    now += 1;
    expect(await carried(id)).toMatchObject({ kind: 'unavailable', at: 'token_address' });
  });

  it('says its token address did not answer, never the relay, on a Check and as it is added', async () => {
    const id = await added(serviceInput);
    now += 3600;
    for (const answer of [
      { kind: 'unavailable' },
      { kind: 'refused', code: 'other' },
    ] satisfies TokensAnswer[]) {
      token = () => answer;
      expect(await mcp().check(eli(), id)).toEqual({
        kind: 'check-failed',
        reason: 'token_unreachable',
      });
      expect(await found(id)).toMatchObject({ health: 'ok', reconnectReason: null });
    }
    // Nor does it end what a person has to: one refused stays refused.
    token = () => ({ kind: 'refused', code: 'invalid_client' });
    await mcp().check(eli(), id);
    token = () => ({ kind: 'unavailable' });
    expect(await mcp().check(eli(), id)).toMatchObject({ kind: 'check-failed' });
    expect(await viewed(id)).toMatchObject({
      health: 'needs_reconnect',
      reconnectReason: 'credentials_refused',
    });
    token = () => ({ kind: 'relay_unavailable' });
    expect(await mcp().check(eli(), id)).toEqual({ kind: 'relay-unavailable' });

    const said = { health: 'unreachable', reconnectReason: 'token_unreachable', tools: null };
    token = () => ({ kind: 'unavailable' });
    const other = await added({ ...serviceInput, name: 'tracker-two' });
    expect(await viewed(other)).toMatchObject(said);
    const keyed = await added({ ...base, ...workspace, name: 'keyed', apiKey: 'sk-1' });
    expect(
      await mcp().replaceCredentials(dana(), keyed, { ...service, saveAnyway: true }),
    ).toMatchObject({ kind: 'replaced', connection: { ...said, tools: expect.anything() } });
    // It is said until something works: a run's token, or a Check.
    token = () => given(++issued);
    expect(await carried(other)).toMatchObject({ kind: 'secret' });
    expect(await viewed(other)).toMatchObject({ health: 'unchecked', reconnectReason: null });
    expect(await mcp().check(eli(), keyed)).toMatchObject({
      kind: 'checked',
      connection: { health: 'ok', reconnectReason: null },
    });
  });

  it('needs reconnecting for its own reason alone, once its token address did not answer', async () => {
    token = () => ({ kind: 'unavailable' });
    const id = await added(serviceInput);
    const { version, secrets: held } = (await store.signInNow(W, id)) ?? { version: 0 };
    const seen = { version, access: held?.access?.sealed ?? null };
    expect(await store.needsReconnect(W, id, seen, null)).toBe('set');
    expect(await viewed(id)).toMatchObject({ health: 'needs_reconnect', reconnectReason: null });
  });

  it('gets one new token on a 401, and needs a person on the second', async () => {
    const id = await added(serviceInput);
    probe = (header) =>
      header === 'Bearer at-1' ? { kind: 'unauthorized', message: 'no' } : LISTED;
    expect(await mcp().check(eli(), id)).toMatchObject({ connection: { health: 'ok' } });
    expect(tokensAsked()).toHaveLength(2);
    probe = () => ({ kind: 'unauthorized', message: 'no' });
    expect(await mcp().check(eli(), id)).toMatchObject({
      connection: { health: 'needs_reconnect', reconnectReason: 'credentials_refused' },
    });
    expect(tokensAsked()).toHaveLength(3);
  });

  it('stays when the person who saved it leaves, and a person’s sign-in ends', async () => {
    const id = await added(serviceInput);
    const other = await added({ ...base, ...workspace, name: 'other', auth: 'oauth' });
    expect(await (await begun(other))()).toBe('connected');
    const gone = await store.forgetPerson(W, 'person-eli');
    expect(gone.map((each) => each.connectionId)).toEqual([other]);
    expect(await carried(id)).toMatchObject({ kind: 'secret', secret: 'at-1' });
    expect(await found(id)).toMatchObject({ health: 'ok', reconnectReason: null });
    expect(await found(other)).toMatchObject({ reconnectReason: 'person_left' });
  });

  it('never has its token revoked: another connection of the same account may hold the same one', async () => {
    token = () => ({
      kind: 'tokens',
      accessToken: 'at-shared',
      refreshToken: null,
      expiresIn: 3600,
    });
    const id = await added(serviceInput);
    const other = await added({ ...serviceInput, name: 'tracker-two' });
    expect(await mcp().remove(eli(), id)).toEqual({ kind: 'removed' });
    // Nor one a switch got and did not keep.
    const keyed = await added({ ...base, ...workspace, name: 'keyed', apiKey: 'sk-1' });
    probe = () => ({ kind: 'refused', message: '' });
    expect(await mcp().replaceCredentials(dana(), keyed, service)).toMatchObject({
      kind: 'check-failed',
    });
    await Promise.all(after);
    expect(revoked()).toEqual([]);
    expect(await carried(other)).toMatchObject({ secret: 'at-shared' });
  });

  it('holds nothing at another address, until its credentials are entered again', async () => {
    const id = await added(serviceInput);
    const moved = 'https://mcp.cobalt.example/mcp';
    expect(await mcp().edit(dana(), id, { url: moved })).toMatchObject({
      kind: 'edited',
      connection: { url: moved, auth: 'client_credentials', serviceAccount: null, tools: null },
    });
    await Promise.all(after);
    expect(revoked()).toEqual([]);
    expect(await secrets(id)).toEqual({
      key: null,
      access: null,
      refresh: null,
      clientSecret: null,
    });
    expect(await carried(id)).toMatchObject({ kind: 'needs_reconnect' });
    expect(await mcp().edit(dana(), id, { apiKey: 'sk-1' })).toMatchObject({
      kind: 'invalid',
      problems: [{ field: 'apiKey' }],
    });
  });
});

describe('a run whose server answers 401 to a service account’s token', () => {
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const refused = (secret: string) => hash(JSON.stringify({ authorization: `Bearer ${secret}` }));

  function runs(connectionId: string) {
    const run: RelayRun = {
      workspaceId: W,
      sessionId: 'session-1',
      agent: 'lead',
      factoryId: 'factory-1',
      servers: [{ name: 'tracker', connectionId, tools: ['list_tickets'], bare: false }],
      createdAt: new Date(now * 1000).toISOString(),
    };
    const session = { workspaceId: W, status: 'running' } as CloudSession;
    return createRelayRuns({
      store: {
        ...store,
        grants: async () => [
          {
            connectionId,
            factoryId: 'factory-1',
            access: 'read',
            grantedBy: 'person-eli',
            grantedAt: run.createdAt,
          },
        ],
      },
      tokens: {
        insert: async () => {},
        findByHash: async () => run,
        findForSessions: async () => [run],
      },
      tokenMaker: { mint: () => ({ token: 't', hash: 'h' }), hashOf: hash },
      sessions: { find: async () => session },
      credentials: credentials(),
      clock,
      ids: { newId: () => 'call-1' },
      log: reported.log,
    });
  }

  it('gets one new token, and the connection needs a person when that is refused too', async () => {
    const id = await added(serviceInput);
    const cases = runs(id);
    expect(await cases.resolve('h', 'tracker')).toMatchObject({
      answer: { auth: 'client_credentials', headers: { authorization: 'Bearer at-1' } },
    });
    expect(await cases.resolve('h', 'tracker', refused('at-1'))).toMatchObject({
      answer: { headers: { authorization: 'Bearer at-2' } },
    });
    // Another of the run's agents met the old one: it is answered the new, and nothing is asked.
    expect(await cases.resolve('h', 'tracker', refused('at-1'))).toMatchObject({
      answer: { headers: { authorization: 'Bearer at-2' } },
    });
    expect(tokensAsked()).toHaveLength(2);
    expect(await cases.resolve('h', 'tracker', refused('at-2'))).toEqual({ kind: 'unknown' });
    expect(await found(id)).toMatchObject({
      health: 'needs_reconnect',
      reconnectReason: 'credentials_refused',
    });
    expect(await cases.resolve('h', 'tracker')).toEqual({ kind: 'unknown' });
    expect(tokensAsked()).toHaveLength(2);
  });

  it('is answered no longer than its token lives', async () => {
    token = () => ({ kind: 'tokens', accessToken: 'at-s', refreshToken: null, expiresIn: 30 });
    const id = await added(serviceInput);
    expect(await runs(id).resolve('h', 'tracker')).toMatchObject({
      answer: { until: new Date((now + 30) * 1000).toISOString() },
    });
  });

  it('asks for a short token once for many asks, and never for one of no time at each', async () => {
    let life = 60;
    token = () => ({
      kind: 'tokens',
      accessToken: `at-${++issued}`,
      refreshToken: null,
      expiresIn: life,
    });
    const id = await added(serviceInput);
    const asks = async (count: number) => {
      const before = tokensAsked().length;
      // Each ask as another process, which knows only what is stored.
      for (let asked = 0; asked < count; asked += 1) {
        expect(await runs(id).resolve('h', 'tracker')).toMatchObject({ kind: 'resolved' });
      }
      return tokensAsked().length - before;
    };
    expect(await asks(5)).toBe(0);
    now += 29;
    expect(await asks(3)).toBe(0);
    now += 1;
    expect(await asks(3)).toBe(1);
    life = 0;
    now += 30;
    expect(await asks(4)).toBe(1);
    now += 5;
    expect(await asks(4)).toBe(1);
  });

  it('changes nothing of a key, which a run does not judge', async () => {
    const id = await added({ ...base, ...workspace, apiKey: 'sk-sprocket-1' });
    expect(await runs(id).resolve('h', 'tracker', refused('sk-sprocket-1'))).toMatchObject({
      kind: 'resolved',
    });
    expect((await found(id)).health).toBe('ok');
  });
});

describe('trying credentials', () => {
  it('is held to ten in ten minutes a person, adding a service account’s and changing any together', async () => {
    const cases = mcp();
    const id = await added({ ...base, ...workspace, name: 'keyed', apiKey: 'sk-1' });
    const start = asked.length;
    probe = () => ({ kind: 'unauthorized', message: '' });
    for (let tried = 0; tried < 4; tried += 1) {
      expect(await cases.replaceCredentials(eli(), id, key)).toMatchObject({
        kind: 'check-failed',
      });
      expect(await cases.replaceCredentials(eli(), id, service)).toMatchObject({
        kind: 'check-failed',
      });
    }
    for (const name of ['one', 'two']) {
      expect(await cases.add(eli(), { ...serviceInput, name })).toMatchObject({ kind: 'added' });
    }
    const so = { asked: asked.length, probed: probed.length };
    expect(so.asked).toBeGreaterThan(start);
    const tooMany = { kind: 'too-many' };
    expect(await cases.replaceCredentials(eli(), id, key)).toEqual(tooMany);
    expect(await cases.replaceCredentials(eli(), id, { ...service, saveAnyway: true })).toEqual(
      tooMany,
    );
    expect(await cases.add(eli(), { ...serviceInput, name: 'three' })).toEqual(tooMany);
    // Nothing was asked of anyone, and nothing changed.
    expect({ asked: asked.length, probed: probed.length }).toEqual(so);
    expect((await store.listMcp(W)).map((each) => each.name).sort()).toEqual([
      'keyed',
      'one',
      'two',
    ]);
    expect(await carried(id)).toMatchObject({ secret: 'sk-1' });
    // What tries nothing is not counted, and neither is another person.
    expect(await cases.replaceCredentials(eli(), id, { ...key, apiKey: '' })).toMatchObject({
      kind: 'invalid',
    });
    const plain = { ...base, ...workspace, name: 'plain', apiKey: 'sk-2' };
    expect(await cases.add(eli(), plain)).toMatchObject({ kind: 'added' });
    expect(await cases.replaceCredentials(dana(), id, key)).toMatchObject({
      kind: 'check-failed',
    });
    now += 600;
    expect(await cases.replaceCredentials(eli(), id, key)).toMatchObject({
      kind: 'check-failed',
    });
  });
});

describe('changing who a connection acts as', () => {
  const KINDS = {
    api_key: () => added({ ...base, ...workspace, apiKey: 'sk-sprocket-0' }),
    client_credentials: () => added(serviceInput),
    oauth: async () => {
      const id = await added({ ...base, ...workspace, auth: 'oauth' });
      expect(await (await begun(id))()).toBe('connected');
      return id;
    },
  };
  type Kind = keyof typeof KINDS;
  const OUT: Array<[string, () => void]> = [
    ['removed', () => membership.remove(W, 'person-eli')],
    ['demoted', () => membership.put(W, 'person-eli', 'member')],
  ];
  const CARRIES: Record<Kind, string> = {
    api_key: 'sk-sprocket-1',
    client_credentials: 'at-',
    oauth: 'at-person',
  };

  it.each<[Kind, Kind]>([
    ['api_key', 'client_credentials'],
    ['api_key', 'oauth'],
    ['client_credentials', 'api_key'],
    ['client_credentials', 'oauth'],
    ['oauth', 'api_key'],
    ['oauth', 'client_credentials'],
  ])('from %s to %s keeps the connection, and forgets what it held', async (from, to) => {
    const id = await KINDS[from]();
    const before = await viewed(id);
    const held = await carried(id);
    if (to === 'oauth') {
      const finish = await begun(id, dana());
      // What it held works until the sign-in finishes.
      expect(await carried(id)).toEqual(held);
      expect(await finish()).toBe('connected');
    } else {
      expect(await mcp().replaceCredentials(dana(), id, to === 'api_key' ? key : service)).toEqual({
        kind: 'replaced',
        connection: await viewed(id),
      });
    }
    const kept = await viewed(id);
    expect(kept).toMatchObject({ auth: to, health: 'ok', name: 'tracker' });
    const { connectionId, name, displayName, url, owner, grants } = before ?? {};
    expect(kept).toMatchObject({ connectionId, name, displayName, url, owner, grants });
    expect(kept?.actsAs).toBe(to === 'oauth' ? 'person-dana' : null);
    expect(kept?.serviceAccount?.clientId ?? null).toBe(
      to === 'client_credentials' ? 'sprocket-agent' : null,
    );
    const carries = await carried(id);
    expect(carries.kind === 'secret' && carries.secret).toContain(CARRIES[to]);
    // Nothing of what it held is kept, and a person's sign-in is revoked.
    const left = await secrets(id);
    expect([left?.key, left?.access, left?.refresh, left?.clientSecret].map(Boolean)).toEqual(
      {
        api_key: [true, false, false, false],
        client_credentials: [false, true, false, true],
        oauth: [false, true, true, false],
      }[to],
    );
    await Promise.all(after);
    expect(revoked()).toEqual(
      { api_key: [], client_credentials: [], oauth: ['rt-person', 'at-person'] }[from],
    );
  });

  it('is checked first: credentials that do not work change nothing, and say why', async () => {
    const id = await KINDS.oauth();
    const before = JSON.stringify([await found(id), await secrets(id)]);
    const refused: Array<[() => void, ShownCredentials, string]> = [
      [() => (probe = () => ({ kind: 'unauthorized', message: '' })), key, 'unauthorized'],
      [() => (probe = () => ({ kind: 'unreachable', message: '' })), key, 'unreachable'],
      [() => (probe = () => ({ kind: 'refused', message: '' })), service, 'refused'],
      [() => (probe = () => ({ kind: 'unauthorized', message: '' })), service, 'unauthorized'],
      [
        () => (token = () => ({ kind: 'refused', code: 'invalid_client' })),
        service,
        'credentials_refused',
      ],
      [() => (token = () => ({ kind: 'unavailable' })), service, 'token_unreachable'],
      [() => (token = () => ({ kind: 'refused', code: 'other' })), service, 'token_unreachable'],
    ];
    for (const [set, input, reason] of refused) {
      set();
      expect(await mcp().replaceCredentials(dana(), id, input)).toEqual({
        kind: 'check-failed',
        reason,
      });
      expect(JSON.stringify([await found(id), await secrets(id)])).toBe(before);
    }
    await Promise.all(after);
    expect(revoked()).toEqual([]);
    // Saved all the same when asked, as adding does: the page says what is wrong.
    expect(
      await mcp().replaceCredentials(dana(), id, { ...service, saveAnyway: true }),
    ).toMatchObject({ kind: 'replaced', connection: { auth: 'client_credentials' } });
  });

  const DANAS: TokensAnswer = {
    kind: 'tokens',
    accessToken: 'at-dana',
    refreshToken: 'rt-dana',
    expiresIn: 3600,
  };
  /** Dana signs in to `id`, and the server answers her token so: how it ended. */
  async function danaSignsIn(id: string, answer: ProbeAnswer) {
    const { exchange } = relay;
    relay.exchange = async () => DANAS;
    probe = (header) => (header.includes('dana') ? answer : LISTED);
    probed = [];
    try {
      return await (await begun(id, dana()))();
    } finally {
      relay.exchange = exchange;
      probe = () => LISTED;
    }
  }

  it.each<[Kind, ProbeAnswer, string]>([
    ['api_key', { kind: 'unauthorized', message: '' }, 'server_refused'],
    ['client_credentials', { kind: 'unauthorized', message: '' }, 'server_refused'],
    ['oauth', { kind: 'unauthorized', message: '' }, 'server_refused'],
    ['client_credentials', { kind: 'refused', message: '' }, 'server_refused'],
    ['api_key', { kind: 'unreachable', message: '' }, 'server_unchecked'],
    ['client_credentials', { kind: 'relay_unavailable' }, 'server_unchecked'],
    ['oauth', { kind: 'not_mcp', message: '' }, 'server_unchecked'],
    ['oauth', { kind: 'too_large', message: '' }, 'server_unchecked'],
  ])(
    'from %s to a person whose token the server answers %o keeps what it held',
    async (from, answer, result) => {
      const id = await KINDS[from]();
      const before = JSON.stringify([await found(id), await secrets(id), await viewed(id)]);
      const held = await carried(id);
      expect(await danaSignsIn(id, answer)).toBe(result);
      expect(probed).toEqual([{ authorization: 'Bearer at-dana' }]);
      expect(JSON.stringify([await found(id), await secrets(id), await viewed(id)])).toBe(before);
      expect(await carried(id)).toEqual(held);
      // What the service gave is given up, and it can be tried again.
      await Promise.all(after);
      expect(revoked()).toEqual(['rt-dana', 'at-dana']);
      expect(reported.messages().join('\n')).not.toMatch(/at-dana|rt-dana/);
      expect(await danaSignsIn(id, LISTED)).toBe('connected');
      expect(await viewed(id)).toMatchObject({
        auth: 'oauth',
        actsAs: 'person-dana',
        health: 'ok',
      });
      // Its tools were read once, before it was saved.
      expect(probed).toEqual([{ authorization: 'Bearer at-dana' }]);
    },
  );

  it('to a person never gives up a token the connection still holds', async () => {
    const id = await KINDS.oauth();
    // The service gives Dana's sign-in the very tokens it gave before.
    probe = () => ({ kind: 'unauthorized', message: '' });
    expect(await (await begun(id, dana()))()).toBe('server_refused');
    await Promise.all(after);
    expect(revoked()).toEqual([]);
    probe = () => LISTED;
    expect(await carried(id)).toMatchObject({ secret: 'at-person' });
  });

  it('to a person, of one that had nobody, saves the sign-in, whatever the server says of it', async () => {
    const id = await added({ ...base, ...workspace, auth: 'oauth' });
    expect(await danaSignsIn(id, { kind: 'unreachable', message: '' })).toBe('connected');
    expect(await viewed(id)).toMatchObject({ actsAs: 'person-dana', health: 'unreachable' });
    const other = await added({ ...base, ...workspace, name: 'other', auth: 'oauth' });
    expect(await danaSignsIn(other, { kind: 'refused', message: '' })).toBe('connected');
    expect(await viewed(other)).toMatchObject({ actsAs: 'person-dana', health: 'refused' });
  });

  it('to a person is not made over what another change saved while the server was asked', async () => {
    const id = await KINDS.client_credentials();
    meanwhile = async () => {
      meanwhile = async () => {};
      await mcp().replaceCredentials(eli(), id, { ...key, apiKey: 'sk-eli' });
    };
    expect(await danaSignsIn(id, LISTED)).toBe('connection_changed');
    expect(await carried(id)).toMatchObject({ secret: 'sk-eli' });
    await Promise.all(after);
    expect(revoked()).toEqual(['rt-dana', 'at-dana']);
  });

  it.each(OUT)(
    'to a person is not made by someone %s while the server was asked',
    async (_, out) => {
      const id = await KINDS.api_key();
      const { exchange } = relay;
      const finish = await begun(id);
      meanwhile = async () => out();
      relay.exchange = async () => DANAS;
      try {
        expect(await finish()).toBe('not_allowed');
      } finally {
        relay.exchange = exchange;
      }
      expect(await carried(id)).toMatchObject({ secret: 'sk-sprocket-0' });
      await Promise.all(after);
      expect(revoked()).toEqual(['rt-dana', 'at-dana']);
    },
  );

  it('is not made at an address, or a token host, the person was not shown', async () => {
    const id = await KINDS.api_key();
    const elsewhere = 'https://mcp.cobalt.example/mcp';
    expect(await mcp().replaceCredentials(dana(), id, { ...key, url: elsewhere })).toEqual({
      kind: 'address-changed',
    });
    expect(
      await mcp().replaceCredentials(dana(), id, { ...service, tokenHost: 'auth.cobalt.example' }),
    ).toEqual({ kind: 'token-host-moved' });
    expect(tokensAsked()).toEqual([]);
    expect(await mcp().replaceCredentials(callerAs('person-fay', 'member', W), id, key)).toEqual({
      kind: 'not-allowed',
    });
  });

  it('to a service account of another site’s token host is made only once that is accepted', async () => {
    const id = await added({
      ...base,
      ...workspace,
      url: 'https://mcp.trakcer.example/mcp',
      apiKey: 'sk-sprocket-0',
    });
    const input = { ...service, url: 'https://mcp.trakcer.example/mcp' };
    const other = { kind: 'other-site', serverHost: 'mcp.trakcer.example', tokenHost: HOST };
    expect(await mcp().replaceCredentials(dana(), id, input)).toEqual(other);
    expect(await mcp().replaceCredentials(dana(), id, { ...input, saveAnyway: true })).toEqual(
      other,
    );
    expect(tokensAsked()).toEqual([]);
    expect(await carried(id)).toMatchObject({ secret: 'sk-sprocket-0' });
    expect(
      await mcp().replaceCredentials(dana(), id, { ...input, acceptsOtherSite: true }),
    ).toMatchObject({ kind: 'replaced' });
    expect(tokensAsked()).toHaveLength(1);
  });

  it.each(OUT)('is not made by someone %s while it was checked', async (_, out) => {
    const id = await KINDS.api_key();
    const before = JSON.stringify([await found(id), await secrets(id)]);
    meanwhile = async () => out();
    for (const input of [key, service]) {
      expect(await mcp().replaceCredentials(eli(), id, input)).toEqual({ kind: 'not-allowed' });
    }
    expect(JSON.stringify([await found(id), await secrets(id)])).toBe(before);
  });

  it.each(OUT)('is not kept by someone %s as it was saved', async (_, out) => {
    for (const [from, input] of [
      ['oauth', key],
      ['api_key', { ...service, saveAnyway: true }],
    ] as const) {
      membership.put(W, 'person-eli', 'admin');
      const id = await KINDS[from]();
      const { replaceCredential } = store;
      store.replaceCredential = async (...change) => {
        const saved = await replaceCredential(...change);
        out();
        return saved;
      };
      expect(await mcp().replaceCredentials(eli(), id, input)).toEqual({ kind: 'not-allowed' });
      store.replaceCredential = replaceCredential;
      expect(await secrets(id)).toEqual({
        key: null,
        access: null,
        refresh: null,
        clientSecret: null,
      });
      expect(await viewed(id)).toMatchObject({
        health: 'needs_reconnect',
        serviceAccount: null,
        tools: null,
      });
      expect(await carried(id)).toMatchObject({ kind: 'needs_reconnect' });
      await Promise.all(after);
      expect(revoked()).toEqual(['rt-person', 'at-person']);
      expect(await mcp().remove(dana(), id)).toEqual({ kind: 'removed' });
    }
  });

  it.each(OUT)(
    'not kept by someone %s as it was saved, takes a new key by Edit',
    async (_, out) => {
      const id = await KINDS.api_key();
      const { replaceCredential } = store;
      store.replaceCredential = async (...change) => {
        const saved = await replaceCredential(...change);
        store.replaceCredential = replaceCredential;
        out();
        return saved;
      };
      expect(await mcp().replaceCredentials(eli(), id, key)).toEqual({ kind: 'not-allowed' });
      expect((await secrets(id))?.key).toBeNull();
      expect(await mcp().edit(dana(), id, { apiKey: 'sk-dana', shownUrl: SERVER })).toMatchObject({
        kind: 'edited',
        connection: { health: 'ok' },
      });
      expect(await carried(id)).toMatchObject({ kind: 'secret', secret: 'sk-dana' });
    },
  );

  it.each(OUT)('is not undone once someone %s was replaced in turn', async (_, out) => {
    const id = await KINDS.api_key();
    const { replaceCredential } = store;
    store.replaceCredential = async (...change) => {
      const saved = await replaceCredential(...change);
      store.replaceCredential = replaceCredential;
      out();
      await mcp().replaceCredentials(dana(), id, { ...key, apiKey: 'sk-dana' });
      return saved;
    };
    expect(await mcp().replaceCredentials(eli(), id, key)).toEqual({ kind: 'not-allowed' });
    expect(await carried(id)).toMatchObject({ secret: 'sk-dana' });
    expect((await found(id)).health).toBe('ok');
  });

  it.each(OUT)('adds nothing for someone %s as it was saved, or just before', async (_, out) => {
    for (const input of [serviceInput, { ...base, ...workspace, apiKey: 'sk-1' }]) {
      membership.put(W, 'person-eli', 'admin');
      probed = [];
      const { insertMcp } = store;
      store.insertMcp = async (row) => {
        const saved = await insertMcp(row);
        out();
        return saved;
      };
      expect(await mcp().add(eli(), input)).toEqual({ kind: 'not-allowed' });
      store.insertMcp = insertMcp;
      expect(await store.listMcp(W)).toEqual([]);
      expect(await mcp().add(eli(), input)).toEqual({ kind: 'not-allowed' });
      expect(await store.listMcp(W)).toEqual([]);
      // Nothing was sent to the server with it.
      expect(probed).toEqual([]);
    }
  });

  it('never undoes another’s finished change that the person was not shown', async () => {
    const id = await KINDS.oauth();
    // Eli opens the question, and sees a person. Dana switches it, and is done.
    const shown = (await viewed(id))?.credentialVersion;
    if (shown === undefined) throw new Error('no version');
    expect(await mcp().replaceCredentials(dana(), id, service)).toMatchObject({
      kind: 'replaced',
      connection: { credentialVersion: shown + 1 },
    });
    const before = JSON.stringify([await found(id), await secrets(id)]);
    probed = [];
    asked = [];
    const changed = { kind: 'connection-changed' };
    const was = { credentialVersion: shown };
    for (const input of [key, service, { ...key, saveAnyway: true }]) {
      expect(await mcp().replaceCredentials(eli(), id, { ...input, ...was })).toEqual(changed);
    }
    expect(await mcp().edit(eli(), id, { displayName: 'Mine', ...was })).toEqual(changed);
    expect(await mcp().edit(eli(), id, { url: ELSEWHERE, ...was })).toEqual(changed);
    expect(await signIn().start(eli(), id, { url: SERVER, signInHost: HOST, ...was })).toEqual(
      changed,
    );
    // Nothing was asked of anyone, or sent, and nothing changed.
    expect([probed, asked]).toEqual([[], []]);
    expect(JSON.stringify([await found(id), await secrets(id)])).toBe(before);
    // A renewal of its token is no change of who it acts as.
    const version = (await viewed(id))?.credentialVersion;
    now += 3600;
    expect(await carried(id)).toMatchObject({ kind: 'secret', secret: 'at-2' });
    expect((await viewed(id))?.credentialVersion).toBe(version);
  });

  it('leaves what another change made while it was checked', async () => {
    const id = await KINDS.api_key();
    meanwhile = async () => {
      meanwhile = async () => {};
      await mcp().replaceCredentials(eli(), id, { ...key, apiKey: 'sk-eli' });
    };
    expect(await mcp().replaceCredentials(dana(), id, service)).toEqual({
      kind: 'connection-changed',
    });
    expect(await carried(id)).toMatchObject({ secret: 'sk-eli' });
  });

  const ELSEWHERE = 'https://mcp.cobalt.example/mcp';

  it.each<[Kind, Partial<{ apiKey: string; shownUrl: string; header: string }>]>([
    ['oauth', {}],
    ['client_credentials', {}],
    ['api_key', { apiKey: 'sk-eli', shownUrl: SERVER }],
    ['api_key', { apiKey: 'sk-eli', shownUrl: SERVER, header: 'x-api-key' }],
  ])('of %s is never sent to an address another’s edit was naming (%o)', async (from, more) => {
    const id = await KINDS[from]();
    await Promise.all(after);
    probedAt = [];
    // Dana's switch lands between Eli's edit being read and written.
    const { forgetSignIn, updateMcp } = store;
    let switched = false;
    const first = async () => {
      if (switched) return;
      switched = true;
      const done = await mcp().replaceCredentials(dana(), id, { ...key, apiKey: 'sk-dana' });
      expect(done).toMatchObject({ kind: 'replaced' });
    };
    store.forgetSignIn = async (...change) => {
      await first();
      return forgetSignIn(...change);
    };
    store.updateMcp = async (...change) => {
      await first();
      return updateMcp(...change);
    };
    expect(await mcp().edit(eli(), id, { url: ELSEWHERE, displayName: 'Cobalt', ...more })).toEqual(
      { kind: 'connection-changed' },
    );
    expect(probedAt).toEqual([[SERVER, 'Bearer sk-dana']]);
    expect(await viewed(id)).toMatchObject({
      url: SERVER,
      auth: 'api_key',
      displayName: 'Tracker',
      health: 'ok',
    });
    expect(await carried(id)).toMatchObject({ secret: 'sk-dana' });
  });

  it('is not sent anywhere but the connection’s address, even when asked to save it anyway', async () => {
    const id = await KINDS.api_key();
    probedAt = [];
    for (const input of [key, service]) {
      expect(
        await mcp().replaceCredentials(dana(), id, { ...input, url: ELSEWHERE, saveAnyway: true }),
      ).toEqual({ kind: 'address-changed' });
    }
    expect(await mcp().edit(dana(), id, { url: ELSEWHERE })).toMatchObject({ kind: 'invalid' });
    // The address moves under a switch that is being checked: what is saved anyway is not saved.
    meanwhile = async () => {
      meanwhile = async () => {};
      await mcp().edit(eli(), id, { url: ELSEWHERE, apiKey: 'sk-cobalt', shownUrl: SERVER });
    };
    expect(await mcp().replaceCredentials(dana(), id, { ...key, saveAnyway: true })).toEqual({
      kind: 'connection-changed',
    });
    expect(probedAt).toEqual([
      [SERVER, 'Bearer sk-sprocket-1'],
      [ELSEWHERE, 'Bearer sk-cobalt'],
    ]);
    expect(await carried(id)).toMatchObject({ secret: 'sk-cobalt' });
  });

  it('keeps the tools it read, whatever an edit that began before it finds', async () => {
    const id = await KINDS.api_key();
    let switched: unknown;
    // Dana's switch lands as the address Eli's edit named is being read.
    meanwhile = async () => {
      meanwhile = async () => {};
      switched = await mcp().replaceCredentials(dana(), id, {
        ...key,
        url: ELSEWHERE,
        apiKey: 'sk-dana',
      });
    };
    probe = (header) => (header === 'Bearer sk-dana' ? LISTED : { kind: 'refused', message: '' });
    await mcp().edit(eli(), id, { url: ELSEWHERE, apiKey: 'sk-eli', shownUrl: SERVER });
    expect(switched).toMatchObject({ kind: 'replaced' });
    expect(await viewed(id)).toMatchObject({
      health: 'ok',
      tools: { names: [{ name: 'list_tickets' }] },
    });
  });

  it('is never undone by a sign-in that began before it', async () => {
    const id = await KINDS.oauth();
    const finish = await begun(id, dana());
    expect(await mcp().replaceCredentials(eli(), id, service)).toMatchObject({ kind: 'replaced' });
    expect(await finish()).toBe('connection_changed');
    expect(await found(id)).toMatchObject({ settings: { auth: 'client_credentials' } });
    expect(await carried(id)).toMatchObject({ secret: 'at-1' });
  });

  it('is not marked by a Check, or a renewal, of what it held before', async () => {
    const id = await KINDS.client_credentials();
    // A Check of the service account is under way as the connection moves to a key.
    meanwhile = async () => {
      meanwhile = async () => {};
      await mcp().replaceCredentials(dana(), id, key);
    };
    probe = (header) => (header === 'Bearer at-1' ? { kind: 'unauthorized', message: '' } : LISTED);
    await mcp().check(eli(), id);
    expect(await found(id)).toMatchObject({ health: 'ok', settings: { auth: 'api_key' } });
    // A token asked for with credentials that were replaced meanwhile is not kept.
    expect(await mcp().replaceCredentials(dana(), id, service)).toMatchObject({ kind: 'replaced' });
    const was = await secrets(id);
    now += 3600;
    const { clientCredentials } = relay;
    const other: ShownCredentials = { ...service, clientId: 'sprocket-other' };
    let replaced: Promise<unknown> = Promise.resolve();
    relay.clientCredentials = async (input) => {
      if (input.clientId === 'sprocket-agent') {
        replaced = mcp().replaceCredentials(dana(), id, other);
        await replaced;
      }
      return clientCredentials.call(relay, input);
    };
    try {
      expect(await carried(id)).toMatchObject({ kind: 'unavailable' });
    } finally {
      relay.clientCredentials = clientCredentials;
    }
    const kept = await secrets(id);
    expect(kept?.clientSecret?.sealed).not.toBe(was?.clientSecret?.sealed);
    expect((await found(id)).settings.serviceAccount?.clientId).toBe('sprocket-other');
  });

  it('gives a run that began after it nothing of the sign-in it replaced', async () => {
    const id = await KINDS.oauth();
    now += 3600;
    const { refresh } = relay;
    const { releaseRefresh } = store;
    let letGo: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    let saved: () => void = () => {};
    const renewed = new Promise<void>((resolve) => {
      saved = resolve;
    });
    relay.refresh = async () => ({
      kind: 'tokens',
      accessToken: 'at-person-2',
      refreshToken: 'rt-person-2',
      expiresIn: 3600,
    });
    // The refresh saved its token, and its callers are not answered yet.
    store.releaseRefresh = async (...lease) => {
      saved();
      await held;
      return releaseRefresh(...lease);
    };
    try {
      const cases = credentials();
      const before = await found(id);
      const first = cases.secretFor(before);
      await renewed;
      token = () => ({ kind: 'unavailable' });
      const switched = await mcp().replaceCredentials(dana(), id, { ...service, saveAnyway: true });
      expect(switched).toMatchObject({ kind: 'replaced' });
      const next = cases.secretFor(await found(id));
      // Long enough for it to join the refresh under way, were it to.
      await new Promise((resolve) => setTimeout(resolve, 100));
      letGo();
      expect(await next).toMatchObject({ kind: 'unavailable' });
      expect(await first).toMatchObject({ secret: 'at-person-2' });
      // One that read the connection before the switch, and asks after it, gets nothing either.
      expect(await cases.secretFor(before)).toMatchObject({ kind: 'unavailable' });
    } finally {
      relay.refresh = refresh;
    }
  });

  it('carries a person’s token until it ends, while the service that renews it does not answer', async () => {
    const id = await KINDS.oauth();
    // The stand-in’s refresh answers nothing.
    now += 3599;
    expect(await carried(id)).toMatchObject({ kind: 'secret', secret: 'at-person' });
    now += 1;
    expect(await carried(id)).toMatchObject({ kind: 'unavailable', at: 'token_address' });
  });

  it('stays a person’s while a page in the way answers for their renewal, and ends on a refusal', async () => {
    const id = await KINDS.oauth();
    now += 3600;
    const { refresh } = relay;
    try {
      // A 403 page, a 404 or HTML: nothing is known of the sign-in, so it is tried again.
      relay.refresh = async () => ({ kind: 'refused', code: 'other' });
      expect(await carried(id)).toMatchObject({ kind: 'unavailable', at: 'token_address' });
      expect(await mcp().check(dana(), id)).toEqual({
        kind: 'check-failed',
        reason: 'token_unreachable',
      });
      expect(await found(id)).toMatchObject({ health: 'ok', reconnectReason: null });
      relay.refresh = async () => ({
        kind: 'tokens',
        accessToken: 'at-person-2',
        refreshToken: 'rt-person-2',
        expiresIn: 3600,
      });
      expect(await carried(id)).toMatchObject({ kind: 'secret', secret: 'at-person-2' });
      // `bad_refresh_token` in a 200, as the relay says any error in words OAuth does not name.
      now += 3600;
      relay.refresh = async () => ({ kind: 'refused', code: 'other_error' });
      expect(await carried(id)).toMatchObject({ kind: 'needs_reconnect' });
      expect((await found(id)).health).toBe('needs_reconnect');
    } finally {
      relay.refresh = refresh;
    }
  });

  it('answers no token of a later sign-in of the same kind to one that asked before it', async () => {
    const id = await KINDS.oauth();
    const before = await found(id);
    expect(await (await begun(id, dana()))()).toBe('connected');
    expect(await credentials().secretFor(before)).toMatchObject({ kind: 'unavailable' });
    expect(await carried(id)).toMatchObject({ secret: 'at-person' });
  });

  it('keeps who made it with the secrets, and says it by ids alone', async () => {
    const id = await KINDS.api_key();
    await mcp().replaceCredentials(dana(), id, service);
    expect((await secrets(id))?.clientSecret?.grantedBy).toBe('person-dana');
    expect(reported.messages().at(-1)).toBe(
      `MCP connection ${id} (workspace ${W}): person-dana replaced what it acts with (api_key by client_credentials).`,
    );
    expect(reported.messages().join('\n')).not.toContain(SECRET);
  });
});
