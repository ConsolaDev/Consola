import { memoryLog } from '@consola/logging/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemWaits } from '../adapters/clock/systemWaits.js';
import { createConnectionStore } from '../adapters/persistence/connections.js';
import {
  openTestPostgres,
  TEST_POSTGRES_URL,
} from '../adapters/persistence/postgres.test-helpers.js';
import type { TestPostgres } from '../adapters/persistence/postgres.test-helpers.js';
import { createBoundSealer } from '../adapters/sealing/secretSealer.js';
import { sealBinding } from '../domain/mcpConnections.js';
import type { OAuthSettings } from '../domain/mcpSignIn.js';
import type { ConnectionStore, RelaySignIn } from './connectionPorts.js';
import { createMcpCredentials } from './mcpCredentials.js';
import type { McpCallRecord } from '../domain/relay.js';

/**
 * What two connections, or two API processes, do to each other over a sign-in: PGlite runs one
 * transaction at a time, so only a real Postgres shows a lock, a deadlock or a full pool. Skipped
 * unless `CLOUD_API_TEST_POSTGRES_URL` names one this may make databases in. Sprocket's tracker is
 * made up, and no service is asked.
 */

const W = 'sprocket';
const SERVER = 'https://mcp.tracker.example/mcp';
const MOVED = 'https://mcp.tracker.example/v2/mcp';
const ISSUER = 'https://auth.tracker.example';
const sealer = createBoundSealer(Buffer.alloc(32, 7).toString('base64'));

const oauth: OAuthSettings = {
  issuer: ISSUER,
  authorizationEndpoint: `${ISSUER}/authorize`,
  tokenEndpoint: `${ISSUER}/token`,
  revocationEndpoint: `${ISSUER}/revoke`,
  resource: SERVER,
  scope: null,
  issPromised: true,
  client: { kind: 'metadata_document', clientId: 'https://c.example/doc', authMethod: 'none' },
};
const settings = {
  url: SERVER,
  header: 'authorization',
  scheme: 'bearer' as const,
  auth: 'oauth' as const,
  oauth,
  serviceAccount: null,
};
const moved = { ...settings, url: MOVED, oauth: null };

const seal = (text: string, purpose: 'access_token' | 'refresh_token') => ({
  sealed: sealer.seal(text, sealBinding(W, 'c1', purpose)),
  keyId: sealer.keyId,
});
/** Tokens that ended long ago, so the next ask refreshes them. */
const ended = (n: number) => ({
  access: {
    ...seal(`at-${n}`, 'access_token'),
    issuedAt: null,
    expiresAt: new Date(0).toISOString(),
  },
  refresh: seal(`rt-${n}`, 'refresh_token'),
  grantedBy: 'person-eli',
});
const aCall = (callId: string): McpCallRecord => ({
  workspaceId: W,
  callId,
  sessionId: 's1',
  factoryId: 'f1',
  connectionId: 'c1',
  server: 'tracker',
  tool: null,
  startedAt: new Date().toISOString(),
  durationMs: 1,
  outcome: 'ok',
  refusal: null,
  responseBytes: 1,
});

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function took(work: Promise<unknown>): Promise<number> {
  const began = Date.now();
  await work;
  return Date.now() - began;
}

/** A service that rotates its refresh token, and refuses one it has spent. */
function rotatingService(ms: number) {
  let current = 'rt-1';
  let issued = 1;
  const service = { asked: 0, refused: 0 };
  const relay = {
    refresh: async (input: { refreshToken: string }) => {
      service.asked += 1;
      // It judges the token as the request arrives, and answers later.
      if (input.refreshToken !== current) {
        service.refused += 1;
        return { kind: 'refused', code: 'invalid_grant' };
      }
      issued += 1;
      current = `rt-${issued}`;
      const answer = {
        kind: 'tokens',
        accessToken: `at-${issued}`,
        refreshToken: current,
        expiresIn: 3600,
      };
      await pause(ms);
      return answer;
    },
    revoke: async () => true,
  } as unknown as RelaySignIn;
  return { service, relay };
}

describe.skipIf(TEST_POSTGRES_URL === undefined)('sign-ins on a real Postgres', () => {
  let postgres: TestPostgres;
  let store: ConnectionStore;
  let refreshes = 0;

  const credentials = (of: ConnectionStore, relay: RelaySignIn) =>
    createMcpCredentials({
      store: of,
      sealer,
      relay,
      configured: [],
      clock: { nowSeconds: () => Math.floor(Date.now() / 1000) },
      ids: { newId: () => `refresh-${++refreshes}` },
      waits: systemWaits,
      log: memoryLog().log,
    });
  const found = async () => {
    const connection = await store.findMcp(W, 'c1');
    if (connection === null) throw new Error('gone');
    return connection;
  };
  const insert = () =>
    store.insertMcp({
      connection: {
        workspaceId: W,
        connectionId: 'c1',
        factoryId: null,
        name: 'tracker',
        displayName: 'Tracker',
        settings,
        health: 'ok',
        reconnectReason: null,
        credentialVersion: 0,
        connectedBy: 'person-eli',
        connectedAt: new Date().toISOString(),
      },
      secret: null,
      grants: [],
    });
  const versionNow = async () => (await store.findMcp(W, 'c1'))?.credentialVersion ?? 0;
  const signIn = async (of: ConnectionStore, n: number) =>
    of.saveSignIn(W, 'c1', {
      version: await versionNow(),
      settings,
      tokens: ended(n),
      clientSecret: null,
    });
  /** An address edit, over the connection as it is when it begins. */
  const forget = async (of: ConnectionStore, to: typeof settings | typeof moved) =>
    of.forgetSignIn(W, 'c1', await versionNow(), to);

  beforeEach(async () => {
    postgres = await openTestPostgres();
    store = createConnectionStore(postgres.process().db);
    await insert();
    await signIn(store, 1);
  });

  afterEach(async () => {
    await postgres.close();
  });

  it('a slow refresh leaves the pool to everyone else, and blocks no row that points at it', async () => {
    // As many callers as the pool has connections, and then some.
    const one = createConnectionStore(postgres.process(3).db);
    const { service, relay } = rotatingService(2000);
    const asking = credentials(one, relay);
    const connection = await found();
    const callers = Array.from({ length: 12 }, () => asking.secretFor(connection));
    await pause(300);
    const [read, inserted, listed] = await Promise.all([
      took(one.listMcp('another-workspace')),
      took(one.recordCalls([aCall('k1')])),
      took(one.saveTools(W, 'c1', { tools: [], toolsHash: 'h', readAt: new Date().toISOString() })),
    ]);
    expect(Math.max(read, inserted, listed)).toBeLessThan(1000);
    expect(await Promise.all(callers)).toMatchObject(
      Array.from({ length: 12 }, () => ({ kind: 'secret', secret: 'at-2' })),
    );
    expect(service).toEqual({ asked: 1, refused: 0 });
  });

  it('a row that points at a connection is added while a change of its sign-in holds it', async () => {
    // A change that has locked the connection and waits for its secrets, held here.
    const { pool } = postgres.process(1);
    const held = await pool.connect();
    await held.query('begin');
    await held.query(`select 1 from connection_secret where connection_id = 'c1' for update`);
    const changing = forget(store, moved);
    await pause(200);
    const other = createConnectionStore(postgres.process(1).db);
    const inserted = await took(other.recordCalls([aCall('k1')]));
    await held.query('rollback');
    held.release();
    await changing;
    expect(inserted).toBeLessThan(1000);
  });

  it('three processes refresh once between them, and all use what was saved', async () => {
    const { service, relay } = rotatingService(700);
    const connection = await found();
    const answers = await Promise.all(
      Array.from({ length: 3 }, () => {
        const process = credentials(createConnectionStore(postgres.process(2).db), relay);
        return Promise.all(Array.from({ length: 4 }, () => process.secretFor(connection)));
      }),
    );
    expect(answers.flat()).toMatchObject(
      Array.from({ length: 12 }, () => ({ kind: 'secret', secret: 'at-2' })),
    );
    expect(service).toEqual({ asked: 1, refused: 0 });
  });

  it('a lease taken over loses no refresh token: the service refuses the second, and the first is saved', async () => {
    const { service, relay } = rotatingService(1200);
    const connection = await found();
    const first = credentials(createConnectionStore(postgres.process(2).db), relay);
    const slow = first.secretFor(connection);
    await pause(400);
    const { pool } = postgres.process(1);
    await pool.query(`update connection_refresh set until = now() - interval '1 second'`);
    const thief = credentials(createConnectionStore(postgres.process(2).db), relay);
    await thief.secretFor(connection);
    expect(await slow).toMatchObject({ kind: 'secret', secret: 'at-2' });
    expect(service).toEqual({ asked: 2, refused: 1 });
    expect((await found()).health).toBe('unchecked');
    expect(await thief.secretFor(await found())).toMatchObject({ kind: 'secret', secret: 'at-2' });
  });

  it('a lease a process that died left is waited out, or taken over once it ends', async () => {
    await store.claimRefresh(W, 'c1', { holder: 'dead', seconds: 1 });
    const { service, relay } = rotatingService(0);
    expect(await credentials(store, relay).secretFor(await found())).toMatchObject({
      kind: 'secret',
      secret: 'at-2',
    });
    expect(service.asked).toBe(1);
  });

  it('an address edit and a sign-in finishing at once never deadlock, and leave no tokens behind', async () => {
    const other = createConnectionStore(postgres.process(5).db);
    for (let n = 0; n < 60; n++) {
      await forget(store, { ...moved, url: SERVER });
      await signIn(store, 1);
      const [edited, saved] = await Promise.all([forget(other, moved), signIn(store, 2)]);
      const now = await store.signInNow(W, 'c1');
      expect(now?.settings.oauth === null).toBe(now?.secrets.access === null);
      // Whichever came first stands, and the other changed nothing, or came after it whole.
      expect(edited.kind === 'forgotten' || saved.kind === 'saved').toBe(true);
      expect(now?.settings.url).toBe(edited.kind === 'forgotten' ? MOVED : SERVER);
    }
  }, 60_000);

  it('a switch, letting one go, and forgetting tools at once: one wins, whole, and none waits on another', async () => {
    const stores = Array.from({ length: 3 }, () => createConnectionStore(postgres.process(4).db));
    const [a, b, c] = stores as [ConnectionStore, ConnectionStore, ConnectionStore];
    const keyed = { ...settings, auth: 'api_key' as const, oauth: null };
    const tools = {
      tools: [{ name: 'list_tickets', inputSchema: {}, readOnly: true }],
      toolsHash: 'a'.repeat(64),
      readAt: new Date(0).toISOString(),
    };
    for (let n = 0; n < 60; n++) {
      const version = await versionNow();
      const [replaced, letGo] = await Promise.all([
        a.replaceCredential(W, 'c1', {
          version,
          settings: keyed,
          credential: { kind: 'api_key', key: seal(`sk-${n}`, 'access_token') },
          grantedBy: 'person-eli',
          outcome: { tools, health: 'ok', reason: null },
        }),
        b.forgetSignIn(W, 'c1', version, keyed, 'needs_reconnect'),
        c.forgetTools(W, 'c1', version),
      ]);
      const now = await store.signInNow(W, 'c1');
      const listed = (await store.toolLists(W)).has('c1');
      expect([replaced.kind, letGo.kind].sort()).toEqual(
        replaced.kind === 'replaced' ? ['changed', 'replaced'] : ['changed', 'forgotten'],
      );
      const kept = replaced.kind === 'replaced';
      expect(now?.secrets.key !== null).toBe(kept);
      expect(now?.health).toBe(kept ? 'ok' : 'needs_reconnect');
      expect(listed).toBe(kept);
      expect(now?.version).toBe(version + 1);
    }
  }, 60_000);

  it('a person leaving and their sign-in finishing at once leave nothing of it, or all of it', async () => {
    const other = createConnectionStore(postgres.process(5).db);
    for (let n = 0; n < 60; n++) {
      await signIn(store, 1);
      await Promise.all([other.forgetPerson(W, 'person-eli'), signIn(store, 2)]);
      const now = await store.signInNow(W, 'c1');
      // Saved after the leaving: `finish` then finds its person gone, and forgets it (its test).
      expect(now?.health === 'needs_reconnect').toBe(now?.secrets.access === null);
      await store.forgetPerson(W, 'person-eli');
      expect((await store.signInNow(W, 'c1'))?.secrets.access).toBeNull();
    }
  }, 60_000);

  it('removals, edits, refreshes, leavings and starts at once never deadlock', async () => {
    const stores = Array.from({ length: 4 }, () => createConnectionStore(postgres.process(4).db));
    const [a, b, c, d] = stores as [
      ConnectionStore,
      ConnectionStore,
      ConnectionStore,
      ConnectionStore,
    ];
    const pending = (n: number) => ({
      workspaceId: W,
      signInId: `s-${n}-${Math.random()}`,
      connectionId: 'c1',
      personId: 'person-eli',
      sessionId: 'session-eli',
      url: SERVER,
      credentialVersion: 0,
      settings: oauth,
      verifier: seal('v', 'access_token').sealed,
      clientSecret: null,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 1000).toISOString(),
    });
    for (let n = 0; n < 40; n++) {
      const refresh = seal('rt-x', 'refresh_token');
      await Promise.all([
        forget(a, { ...moved, url: SERVER }),
        signIn(b, n),
        c.forgetPerson(W, 'person-eli'),
        d.insertSignIn(pending(n)),
        a.claimRefresh(W, 'c1', { holder: `h-${n}`, seconds: 0 }),
        b.saveRefresh(
          W,
          'c1',
          {
            kind: 'sign_in',
            holder: `h-${n}`,
            url: SERVER,
            issuer: ISSUER,
            refresh: refresh.sealed,
          },
          ended(n),
        ),
        c.needsReconnect(W, 'c1', { version: 0, access: null }, null),
        d.recordCalls([aCall(`k-${n}`)]).catch(() => undefined),
        ...(n % 5 === 4 ? [a.remove(W, 'c1')] : []),
      ]);
      if ((await store.findMcp(W, 'c1')) === null) await insert();
    }
    const { pool } = postgres.process(1);
    const met = await pool.query<{ deadlocks: string }>(
      `select deadlocks from pg_stat_database where datname = current_database()`,
    );
    expect(Number(met.rows[0]?.deadlocks)).toBe(0);
  }, 60_000);

  it('a wait for a lock is bounded: the change fails, and nothing hangs', async () => {
    const { pool } = postgres.process(1);
    const held = await pool.connect();
    await held.query('begin');
    await held.query(`select 1 from connection where connection_id = 'c1' for update`);
    const waited = await took(
      expect(store.forgetSignIn(W, 'c1', 1, moved)).rejects.toMatchObject({
        cause: expect.objectContaining({ code: '55P03' }),
      }),
    );
    await held.query('rollback');
    held.release();
    expect(waited).toBeLessThan(8000);
  });
});
