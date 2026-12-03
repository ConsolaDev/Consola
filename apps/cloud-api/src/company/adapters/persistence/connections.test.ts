import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionStore } from '../../application/connectionPorts.js';
import type { Factory } from '../../domain/factory.js';
import type { Grant, McpTool, StoredConnection } from '../../domain/mcpConnections.js';
import type { Sealed } from '../../domain/slack.js';
import { createConnectionStore } from './connections.js';
import type { OAuthSettings, PendingSignIn } from '../../domain/mcpSignIn.js';
import {
  connectionGrants,
  connectionSecrets,
  connectionSignIns,
  connectionTools,
  connections,
  mcpCalls,
} from './connectionTables.js';
import type { Database } from './database.js';
import { openTestDatabase } from './database.test-helpers.js';
import { createFactoryStore } from './factories.js';
import { factories } from './tables.js';
import { createTeamStore, openWorkspace } from './teams.js';

let db: Database;
let close: () => Promise<void>;
let store: ConnectionStore;

const W = 'workspace-sprocket';
const sealed = (text: string) => `sealed:${text}` as Sealed;
const secret = (text = 'one') => ({ sealed: sealed(text), keyId: 'key-1' });

async function factoryOf(workspaceId: string, name: string): Promise<Factory> {
  const teams = createTeamStore(db);
  if ((await teams.list(workspaceId)).length === 0) {
    await db.transaction((tx) => openWorkspace(tx, { workspaceId, ownerId: 'person-dana' }));
  }
  const [first] = await teams.list(workspaceId);
  if (!first) throw new Error('no first team');
  const made = await createFactoryStore(db).create(workspaceId, {
    name,
    teamId: first.id,
    personId: 'person-dana',
  });
  if (typeof made === 'string') throw new Error(`not made: ${made}`);
  return made;
}

/** A key, as a connection is added with one. */
const keyed = (text?: string) => ({ kind: 'api_key' as const, key: secret(text) });

/** A connection's credential version now; 0 for none. */
const versionOf = async (id: string) => (await store.findMcp(W, id))?.credentialVersion ?? 0;

const connection = (
  id: string,
  name: string,
  factoryId: string | null = null,
): StoredConnection => ({
  workspaceId: W,
  connectionId: id,
  factoryId,
  name,
  displayName: `The ${name}`,
  settings: {
    url: 'https://mcp.sprocket.example/mcp',
    header: 'authorization',
    scheme: 'bearer',
    auth: 'api_key',
    oauth: null,
    serviceAccount: null,
  },
  health: 'unchecked',
  reconnectReason: null,
  credentialVersion: 0,
  connectedBy: 'person-dana',
  connectedAt: '2026-11-29T10:00:00.000Z',
});

const grant = (
  connectionId: string,
  factoryId: string,
  access: Grant['access'] = 'read',
): Grant => ({
  connectionId,
  factoryId,
  access,
  grantedBy: 'person-dana',
  grantedAt: '2026-11-29T10:00:00.000Z',
});

const tool = (name: string): McpTool => ({ name, inputSchema: {}, readOnly: true });

beforeEach(async () => {
  const opened = await openTestDatabase();
  db = opened.db;
  close = opened.close;
  store = createConnectionStore(db);
});
afterEach(() => close());

describe('the connection store', () => {
  it('inserts a connection with its secret and grants in one transaction', async () => {
    const f = await factoryOf(W, 'Support');
    const row = {
      connection: connection('c1', 'slack'),
      secret: keyed(),
      grants: [grant('c1', f.id)],
    };
    expect(await store.insertMcp(row)).toBe('inserted');
    expect(await store.findMcp(W, 'c1')).toEqual(row.connection);
    expect(await store.listMcp(W)).toEqual([row.connection]);
    expect(await store.secretOf(W, 'c1')).toEqual(secret());
    expect(await store.grants(W)).toEqual(row.grants);
    expect(await store.findMcp('other', 'c1')).toBeNull();
    expect(await store.secretOf('other', 'c1')).toBeNull();
  });

  it('leaves nothing behind when a grant breaks', async () => {
    const row = {
      connection: connection('c1', 'slack'),
      secret: keyed(),
      grants: [grant('c1', 'no-such-factory')],
    };
    await expect(store.insertMcp(row)).rejects.toThrow();
    expect(await store.listMcp(W)).toEqual([]);
    expect(await db.select().from(connectionSecrets)).toEqual([]);
  });

  it('refuses a second workspace connection of the same name', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: keyed(), grants: [] });
    expect(
      await store.insertMcp({
        connection: connection('c2', 'slack'),
        secret: keyed(),
        grants: [],
      }),
    ).toBe('name_taken');
    expect(await store.listMcp(W)).toHaveLength(1);
  });

  it('lets a factory own a connection named like a workspace one, once', async () => {
    const f = await factoryOf(W, 'Support');
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: keyed(), grants: [] });
    const own = (id: string) => ({
      connection: connection(id, 'slack', f.id),
      secret: keyed(),
      grants: [grant(id, f.id, 'write')],
    });
    expect(await store.insertMcp(own('c2'))).toBe('inserted');
    expect(await store.insertMcp(own('c3'))).toBe('name_taken');
  });

  it('removes a connection with its secret, grants, tools and calls', async () => {
    const f = await factoryOf(W, 'Support');
    await store.insertMcp({
      connection: connection('c1', 'slack'),
      secret: keyed(),
      grants: [grant('c1', f.id)],
    });
    await store.insertMcp({
      connection: connection('c2', 'linear'),
      secret: keyed(),
      grants: [grant('c2', f.id)],
    });
    await store.saveTools(W, 'c1', {
      tools: [tool('a')],
      toolsHash: 'h',
      readAt: '2026-11-29T11:00:00.000Z',
    });
    await db.insert(mcpCalls).values({
      workspaceId: W,
      callId: 'call-1',
      sessionId: 's1',
      factoryId: f.id,
      connectionId: 'c1',
      server: 'slack',
      tool: 'a',
      startedAt: new Date('2026-11-29T11:00:00.000Z'),
      durationMs: 12,
      outcome: 'ok',
      responseBytes: 100,
    });
    expect(await store.remove(W, 'c1')).toEqual({ kind: 'removed', signIn: null });
    expect(await store.remove(W, 'c1')).toEqual({ kind: 'not_found' });
    expect(await store.findMcp(W, 'c1')).toBeNull();
    expect((await db.select().from(connectionSecrets)).map((r) => r.connectionId)).toEqual(['c2']);
    expect((await db.select().from(connectionGrants)).map((r) => r.connectionId)).toEqual(['c2']);
    expect(await db.select().from(connectionTools)).toEqual([]);
    expect(await db.select().from(mcpCalls)).toEqual([]);
  });

  it('removes a factory’s connections and grants with the factory', async () => {
    const f = await factoryOf(W, 'Support');
    await store.insertMcp({
      connection: connection('c1', 'slack'),
      secret: keyed(),
      grants: [grant('c1', f.id)],
    });
    await store.insertMcp({
      connection: connection('c2', 'linear', f.id),
      secret: keyed(),
      grants: [grant('c2', f.id, 'write')],
    });
    await db
      .delete(factories)
      .where(and(eq(factories.workspaceId, W), eq(factories.factoryId, f.id)));
    expect((await store.listMcp(W)).map((c) => c.connectionId)).toEqual(['c1']);
    expect(await store.grants(W)).toEqual([]);
    expect(
      await db.select().from(connectionSecrets).where(eq(connectionSecrets.connectionId, 'c2')),
    ).toEqual([]);
  });

  it('replaces the grants as a whole', async () => {
    const a = await factoryOf(W, 'Support');
    const b = await factoryOf(W, 'Billing');
    await store.insertMcp({
      connection: connection('c1', 'slack'),
      secret: keyed(),
      grants: [grant('c1', a.id)],
    });
    expect(await store.replaceGrants(W, 'c1', [grant('c1', b.id, 'write')])).toBe('replaced');
    expect(await store.grants(W)).toEqual([grant('c1', b.id, 'write')]);
    expect(await store.replaceGrants(W, 'missing', [])).toBe('not_found');
  });

  it('updates the name, settings and secret', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: keyed(), grants: [] });
    const settings = {
      url: 'https://other.sprocket.example/mcp',
      header: 'x-api-key',
      scheme: 'raw' as const,
      auth: 'api_key' as const,
      oauth: null,
      serviceAccount: null,
    };
    expect(
      await store.updateMcp(W, 'c1', {
        displayName: 'Renamed',
        settings,
        secret: { ...secret('two'), grantedBy: 'person-dana' },
      }),
    ).toBe('updated');
    expect(await store.findMcp(W, 'c1')).toMatchObject({ displayName: 'Renamed', settings });
    expect(await store.secretOf(W, 'c1')).toEqual(secret('two'));
    expect(await store.updateMcp(W, 'c1', {})).toBe('updated');
    expect(await store.updateMcp(W, 'nope', { displayName: 'x' })).toBe('not_found');
  });

  it('notes a live hash only when its call started after the Check and the live note kept', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: keyed(), grants: [] });
    await store.saveTools(W, 'c1', {
      tools: [tool('a')],
      toolsHash: 'h1',
      readAt: '2026-11-29T11:00:00.000Z',
    });
    const live = async () => (await store.toolLists(W)).get('c1')?.liveHash;
    await store.noteLiveHash(W, 'c1', 'old', '2026-11-29T10:59:00.000Z');
    expect(await live()).toBeNull();
    await store.noteLiveHash(W, 'c1', 'h1', '2026-11-29T12:00:00.000Z');
    expect(await live()).toBe('h1');
    await store.noteLiveHash(W, 'c1', 'older', '2026-11-29T11:30:00.000Z');
    expect(await live()).toBe('h1');
    await store.noteLiveHash(W, 'c1', 'same-instant', '2026-11-29T12:00:00.000Z');
    expect(await live()).toBe('h1');
    await store.noteLiveHash(W, 'c1', 'h3', '2026-11-29T12:00:01.000Z');
    expect(await live()).toBe('h3');
  });

  it('keeps tool lists, the live hash and health', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: keyed(), grants: [] });
    await store.insertMcp({ connection: connection('c2', 'linear'), secret: keyed(), grants: [] });
    await store.saveTools(W, 'c1', {
      tools: [tool('a')],
      toolsHash: 'h1',
      readAt: '2026-11-29T11:00:00.000Z',
    });
    await store.noteLiveHash(W, 'c1', 'h2', '2026-11-29T12:00:00.000Z');
    const lists = await store.toolLists(W);
    expect([...lists.keys()]).toEqual(['c1']);
    expect(lists.get('c1')).toEqual({
      tools: [tool('a')],
      toolsHash: 'h1',
      readAt: '2026-11-29T11:00:00.000Z',
      liveHash: 'h2',
    });
    await store.saveTools(W, 'c1', {
      tools: [],
      toolsHash: 'h3',
      readAt: '2026-11-29T13:00:00.000Z',
    });
    expect((await store.toolLists(W)).get('c1')).toMatchObject({ toolsHash: 'h3', liveHash: null });
    await store.setHealth(W, 'c1', 'unreachable');
    expect((await store.findMcp(W, 'c1'))?.health).toBe('unreachable');
  });

  it('forgets one connection’s tool list', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: keyed(), grants: [] });
    await store.insertMcp({ connection: connection('c2', 'linear'), secret: keyed(), grants: [] });
    for (const id of ['c1', 'c2']) {
      await store.saveTools(W, id, {
        tools: [tool('a')],
        toolsHash: 'h',
        readAt: '2026-11-29T11:00:00.000Z',
      });
    }
    // One whose credentials or address changed since keeps what was read after.
    await store.forgetTools(W, 'c1', (await versionOf('c1')) + 1);
    expect((await store.toolLists(W)).size).toBe(2);
    await store.forgetTools(W, 'c1', await versionOf('c1'));
    await store.forgetTools('other', 'c2', await versionOf('c2'));
    expect([...(await store.toolLists(W)).keys()]).toEqual(['c2']);
    await store.forgetTools(W, 'missing', 0);
  });

  it('leaves out a tool list that does not parse', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: keyed(), grants: [] });
    for (const bad of ['not json', '{"a":1}', '[{"name":1}]']) {
      await db.delete(connectionTools);
      await db.insert(connectionTools).values({
        workspaceId: W,
        connectionId: 'c1',
        tools: bad,
        toolsHash: 'h',
        readAt: new Date(),
      });
      expect((await store.toolLists(W)).size).toBe(0);
    }
  });

  it('throws, not name_taken, for a repeated grant or connection id', async () => {
    const f = await factoryOf(W, 'Support');
    await expect(
      store.insertMcp({
        connection: connection('c1', 'slack'),
        secret: keyed(),
        grants: [grant('c1', f.id), grant('c1', f.id)],
      }),
    ).rejects.toThrow();
    expect(await store.listMcp(W)).toEqual([]);
    await store.insertMcp({ connection: connection('c2', 'linear'), secret: keyed(), grants: [] });
    await expect(
      store.insertMcp({ connection: connection('c2', 'other'), secret: keyed(), grants: [] }),
    ).rejects.toThrow();
  });

  it('keeps a connection with unreadable settings visible, and removable', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: keyed(), grants: [] });
    await db.update(connections).set({ settings: 'garbled', health: 'ok' });
    const expected = {
      settings: {
        url: '',
        header: 'authorization',
        scheme: 'bearer',
        auth: 'api_key',
        oauth: null,
        serviceAccount: null,
      },
      health: 'needs_reconnect',
    };
    expect(await store.listMcp(W)).toEqual([expect.objectContaining(expected)]);
    expect(await store.findMcp(W, 'c1')).toEqual(expect.objectContaining(expected));
    expect(await store.remove(W, 'c1')).toEqual({ kind: 'removed', signIn: null });
    expect(await store.listMcp(W)).toEqual([]);
  });

  it('records calls in one write, a tool or none, and none for a connection that is gone', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: keyed(), grants: [] });
    const call = (callId: string, connectionId: string, tool: string | null) => ({
      workspaceId: W,
      callId,
      sessionId: 's1',
      factoryId: 'factory-support',
      connectionId,
      server: 'slack',
      tool,
      startedAt: '2026-11-29T11:00:00.000Z',
      durationMs: 12,
      outcome: 'ok' as const,
      refusal: null,
      responseBytes: 100,
    });
    await store.recordCalls([]);
    await store.recordCalls([call('call-1', 'c1', 'post'), call('call-2', 'c1', null)]);
    const rows = await db.select().from(mcpCalls).orderBy(mcpCalls.callId);
    expect(rows.map((r) => [r.callId, r.tool, r.factoryId, r.startedAt.toISOString()])).toEqual([
      ['call-1', 'post', 'factory-support', '2026-11-29T11:00:00.000Z'],
      ['call-2', null, 'factory-support', '2026-11-29T11:00:00.000Z'],
    ]);
    await expect(
      store.recordCalls([call('call-3', 'c1', 'post'), call('call-4', 'gone', 'post')]),
    ).rejects.toThrow();
    expect(await db.select().from(mcpCalls)).toHaveLength(2);
  });

  it('keeps one workspace’s connections from another’s', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: keyed(), grants: [] });
    expect(await store.remove('other', 'c1')).toEqual({ kind: 'not_found' });
    expect(await store.listMcp('other')).toEqual([]);
    expect(await db.select().from(connections)).toHaveLength(1);
  });
});

const SIGN_IN: OAuthSettings = {
  issuer: 'https://auth.sprocket.example',
  authorizationEndpoint: 'https://auth.sprocket.example/authorize',
  tokenEndpoint: 'https://auth.sprocket.example/token',
  revocationEndpoint: null,
  resource: 'https://mcp.sprocket.example/mcp',
  scope: 'tickets:read',
  issPromised: true,
  client: { kind: 'registered', clientId: 'client-1', authMethod: 'none' },
};

const signedIn = (id: string): StoredConnection => ({
  ...connection(id, `tracker-${id}`),
  settings: {
    url: 'https://mcp.sprocket.example/mcp',
    header: 'authorization',
    scheme: 'bearer',
    auth: 'oauth',
    oauth: null,
    serviceAccount: null,
  },
});

const tokens = (n: number, refresh = true) => ({
  access: {
    ...secret(`access-${n}`),
    issuedAt: '2026-12-02T09:00:00.000Z',
    expiresAt: '2026-12-02T10:00:00.000Z',
  },
  refresh: refresh ? secret(`refresh-${n}`) : null,
  grantedBy: 'person-dana',
});

const REFRESH_TOKEN = sealed('refresh-1');
const settingsNow = { ...signedIn('c1').settings, oauth: SIGN_IN };
const NO_SECRETS = { key: null, access: null, refresh: null, clientSecret: null };
const secretsNow = async (id = 'c1') => (await store.signInNow(W, id))?.secrets;

/** A connection signed in, its first access and refresh tokens saved. */
async function aSignedInConnection(id = 'c1', grantedBy = 'person-dana') {
  await store.insertMcp({ connection: signedIn(id), secret: null, grants: [] });
  await store.saveSignIn(W, id, {
    version: await versionOf(id),
    settings: settingsNow,
    tokens: { ...tokens(1), grantedBy },
    clientSecret: secret('client'),
  });
}

/** What a refresh begins from, as its claim read it. */
const base = (holder: string) => ({
  kind: 'sign_in' as const,
  holder,
  url: settingsNow.url,
  issuer: SIGN_IN.issuer,
  refresh: REFRESH_TOKEN,
});
const claim = (holder: string, seconds = 60) => store.claimRefresh(W, 'c1', { holder, seconds });

describe('a connection that signs in', () => {
  it('is added with no key, and keeps its sign-in in its settings once it finishes', async () => {
    await store.insertMcp({ connection: signedIn('c1'), secret: null, grants: [] });
    expect(await store.secretOf(W, 'c1')).toBeNull();
    expect(await secretsNow()).toEqual(NO_SECRETS);
    const settings = settingsNow;
    expect(
      await store.saveSignIn(W, 'c1', {
        version: await versionOf('c1'),
        settings,
        tokens: tokens(1),
        clientSecret: secret('client'),
      }),
    ).toEqual({ kind: 'saved', replaced: null });
    const first = {
      key: null,
      access: {
        ...secret('access-1'),
        issuedAt: '2026-12-02T09:00:00.000Z',
        expiresAt: '2026-12-02T10:00:00.000Z',
        grantedBy: 'person-dana',
      },
      refresh: secret('refresh-1'),
      clientSecret: { ...secret('client'), grantedBy: 'person-dana' },
    };
    expect(await store.signInNow(W, 'c1')).toEqual({
      settings,
      health: 'unchecked',
      version: 1,
      secrets: first,
    });
    // A second sign-in replaces every secret of the first, keeps no refresh token it was not
    // given, and answers exactly what it replaced, to be revoked.
    expect(
      await store.saveSignIn(W, 'c1', {
        version: await versionOf('c1'),
        settings,
        tokens: tokens(2, false),
        clientSecret: null,
      }),
    ).toEqual({
      kind: 'saved',
      replaced: { workspaceId: W, connectionId: 'c1', settings, secrets: first },
    });
    expect(await secretsNow()).toMatchObject({
      access: secret('access-2'),
      refresh: null,
      clientSecret: null,
    });
    expect(
      await store.saveSignIn(W, 'nope', {
        version: await versionOf('nope'),
        settings,
        tokens: tokens(1),
        clientSecret: null,
      }),
    ).toEqual({ kind: 'not_found' });
    // A connection that moved since the sign-in began keeps its address, and gets no token.
    expect(
      await store.saveSignIn(W, 'c1', {
        version: await versionOf('c1'),
        settings: { ...settings, url: 'https://mcp.elsewhere.example/mcp' },
        tokens: tokens(3),
        clientSecret: null,
      }),
    ).toEqual({ kind: 'not_found' });
    expect((await store.findMcp(W, 'c1'))?.settings.url).toBe('https://mcp.sprocket.example/mcp');
    expect(await secretsNow()).toMatchObject({ access: secret('access-2') });
  });

  it('reads a row from before sign-ins as an API key’s, and a sign-in that does not parse as needing reconnecting', async () => {
    await store.insertMcp({ connection: connection('c1', 'old'), secret: keyed(), grants: [] });
    await db.update(connections).set({
      settings: JSON.stringify({
        url: 'https://mcp.sprocket.example/mcp',
        header: 'authorization',
        scheme: 'bearer',
      }),
    });
    expect(await store.findMcp(W, 'c1')).toMatchObject({
      health: 'unchecked',
      settings: { auth: 'api_key', oauth: null },
    });
    await db.update(connections).set({
      settings: JSON.stringify({ ...signedIn('c1').settings, oauth: { issuer: 7 } }),
    });
    expect(await store.findMcp(W, 'c1')).toMatchObject({
      health: 'needs_reconnect',
      settings: { auth: 'oauth', oauth: null, serviceAccount: null },
    });
  });

  it('gives a refresh’s lease to one at a time, and reads the connection with the claim', async () => {
    await aSignedInConnection();
    const now = { settings: settingsNow, health: 'unchecked' };
    expect(await claim('one')).toMatchObject({
      kind: 'claimed',
      ...now,
      secrets: { refresh: secret('refresh-1') },
    });
    expect(await claim('two')).toMatchObject({ kind: 'held', ...now });
    // Another's release lets nothing of it go.
    await store.releaseRefresh(W, 'c1', 'two');
    expect((await claim('two')).kind).toBe('held');
    await store.releaseRefresh(W, 'c1', 'one');
    expect((await claim('two')).kind).toBe('claimed');
    // A lease past its end, as one a process that died leaves, is anyone's.
    await store.releaseRefresh(W, 'c1', 'two');
    expect((await claim('dead', -1)).kind).toBe('claimed');
    expect((await claim('three')).kind).toBe('claimed');
    expect(await store.claimRefresh(W, 'nope', { holder: 'x', seconds: 60 })).toEqual({
      kind: 'not_found',
    });
  });

  it('saves a refresh over the token it sent, and keeps the refresh token the service kept', async () => {
    await aSignedInConnection();
    await claim('one');
    expect(await store.saveRefresh(W, 'c1', base('one'), tokens(2, false))).toBe('saved');
    expect(await secretsNow()).toMatchObject({
      access: secret('access-2'),
      refresh: secret('refresh-1'),
      clientSecret: secret('client'),
    });
    // Saving let the lease go.
    expect((await claim('two')).kind).toBe('claimed');
    expect(await store.saveRefresh(W, 'c1', base('two'), tokens(3))).toBe('saved');
    expect(await secretsNow()).toMatchObject({ refresh: secret('refresh-3') });
    // The refresh token it sent is no longer the one held: another saved first.
    await claim('three');
    expect(await store.saveRefresh(W, 'c1', base('three'), tokens(4))).toBe('superseded');
    expect(await secretsNow()).toMatchObject({ access: secret('access-3') });
  });

  it('never drops a new refresh token though its lease was taken over, and drops one that rotated nothing', async () => {
    await aSignedInConnection();
    await claim('slow', -1);
    expect((await claim('fast')).kind).toBe('claimed');
    expect(await store.saveRefresh(W, 'c1', base('slow'), tokens(2, false))).toBe('superseded');
    expect(await secretsNow()).toMatchObject({ access: secret('access-1') });
    // The one sent may be spent now, so the new one is the connection's only way on.
    expect(await store.saveRefresh(W, 'c1', base('slow'), tokens(3))).toBe('saved');
    expect(await secretsNow()).toMatchObject({ refresh: secret('refresh-3') });
    expect(await store.saveRefresh(W, 'c1', base('fast'), tokens(4))).toBe('superseded');
    expect(await secretsNow()).toMatchObject({ refresh: secret('refresh-3') });
  });

  it('saves no refresh for another address or issuer, or with no sign-in left', async () => {
    await aSignedInConnection();
    await claim('one');
    const elsewhere = { ...base('one'), url: 'https://mcp.elsewhere.example/mcp' };
    expect(await store.saveRefresh(W, 'c1', elsewhere, tokens(2))).toBe('forgotten');
    const other = { ...base('one'), issuer: 'https://auth.elsewhere.example' };
    expect(await store.saveRefresh(W, 'c1', other, tokens(2))).toBe('forgotten');
    expect(await secretsNow()).toMatchObject({ access: secret('access-1') });
    await store.forgetPerson(W, 'person-dana');
    expect(await store.saveRefresh(W, 'c1', base('one'), tokens(2))).toBe('forgotten');
    expect(await secretsNow()).toEqual(NO_SECRETS);
    await store.remove(W, 'c1');
    expect(await store.saveRefresh(W, 'c1', base('one'), tokens(2))).toBe('forgotten');
  });

  it('is set needing reconnecting only while its sign-in is the one seen', async () => {
    await aSignedInConnection();
    expect(
      await store.needsReconnect(
        W,
        'c1',
        { version: await versionOf('c1'), access: sealed('access-0') },
        null,
      ),
    ).toBe('changed');
    expect(
      await store.needsReconnect(W, 'c1', { version: await versionOf('c1'), access: null }, null),
    ).toBe('changed');
    expect((await store.findMcp(W, 'c1'))?.health).toBe('unchecked');
    expect(
      await store.needsReconnect(
        W,
        'c1',
        { version: await versionOf('c1'), access: sealed('access-1') },
        null,
      ),
    ).toBe('set');
    expect(await store.findMcp(W, 'c1')).toMatchObject({
      health: 'needs_reconnect',
      reconnectReason: null,
    });
    expect(
      await store.needsReconnect(
        W,
        'nope',
        { version: await versionOf('nope'), access: null },
        null,
      ),
    ).toBe('changed');
  });

  it('forgets its sign-in and tools at a new address, answering what went', async () => {
    await aSignedInConnection();
    await store.saveTools(W, 'c1', {
      tools: [{ name: 'list_tickets', inputSchema: {}, readOnly: true }],
      toolsHash: 'h',
      readAt: '2026-12-02T10:00:00.000Z',
    });
    const moved = { ...settingsNow, url: 'https://elsewhere.example/mcp', oauth: null };
    const forgotten = await store.forgetSignIn(W, 'c1', await versionOf('c1'), moved);
    expect(forgotten).toEqual({
      kind: 'forgotten',
      signIn: {
        workspaceId: W,
        connectionId: 'c1',
        settings: settingsNow,
        secrets: {
          key: null,
          access: {
            ...secret('access-1'),
            issuedAt: '2026-12-02T09:00:00.000Z',
            expiresAt: '2026-12-02T10:00:00.000Z',
            grantedBy: 'person-dana',
          },
          refresh: secret('refresh-1'),
          clientSecret: { ...secret('client'), grantedBy: 'person-dana' },
        },
      },
    });
    expect(await store.signInNow(W, 'c1')).toEqual({
      settings: moved,
      health: 'unchecked',
      version: 2,
      secrets: NO_SECRETS,
    });
    expect(await store.toolLists(W)).toEqual(new Map());
    expect(await store.forgetSignIn(W, 'c1', 2, moved)).toEqual({
      kind: 'forgotten',
      signIn: null,
    });
    // One whose address or credentials were replaced since it was read is left as it is.
    expect(await store.forgetSignIn(W, 'c1', 2, moved)).toEqual({ kind: 'changed' });
    expect(await store.forgetSignIn(W, 'nope', 0, moved)).toEqual({ kind: 'changed' });
  });

  it('answers, as it is removed, the sign-in that went with it', async () => {
    await aSignedInConnection();
    expect(await store.remove(W, 'c1')).toMatchObject({
      kind: 'removed',
      signIn: { settings: settingsNow, secrets: { refresh: secret('refresh-1') } },
    });
    expect(await store.remove(W, 'c1')).toEqual({ kind: 'not_found' });
    await store.insertMcp({ connection: connection('c2', 'keyed'), secret: keyed(), grants: [] });
    expect(await store.remove(W, 'c2')).toEqual({ kind: 'removed', signIn: null });
  });
});

describe('a person who left', () => {
  it('leaves no sign-in of theirs there, each connection that acted as them needing reconnecting', async () => {
    await aSignedInConnection('c1', 'person-dana');
    await aSignedInConnection('c2', 'person-eli');
    const forgotten = await store.forgetPerson(W, 'person-dana');
    expect(forgotten.map((each) => [each.connectionId, each.secrets.refresh])).toEqual([
      ['c1', secret('refresh-1')],
    ]);
    expect(await secretsNow('c1')).toEqual(NO_SECRETS);
    expect(await store.findMcp(W, 'c1')).toMatchObject({
      health: 'needs_reconnect',
      reconnectReason: 'person_left',
    });
    expect(await secretsNow('c2')).toMatchObject({ access: secret('access-1') });
    expect(await store.findMcp(W, 'c2')).toMatchObject({
      health: 'unchecked',
      reconnectReason: null,
    });
    // A Check that began before they left says nothing over it; signing in again clears it.
    await store.setHealth(W, 'c1', 'ok');
    expect((await store.findMcp(W, 'c1'))?.health).toBe('needs_reconnect');
    await store.saveSignIn(W, 'c1', {
      version: await versionOf('c1'),
      settings: settingsNow,
      tokens: { ...tokens(2), grantedBy: 'person-eli' },
      clientSecret: null,
    });
    expect(await store.findMcp(W, 'c1')).toMatchObject({
      health: 'unchecked',
      reconnectReason: null,
    });
    expect(await store.forgetPerson('workspace-other', 'person-eli')).toEqual([]);
    expect(await secretsNow('c1')).toMatchObject({ access: secret('access-2') });
  });

  it('keeps their API keys, which act as no one', async () => {
    await store.insertMcp({ connection: connection('c1', 'keyed'), secret: keyed(), grants: [] });
    expect(await store.forgetPerson(W, 'person-dana')).toEqual([]);
    expect(await store.secretOf(W, 'c1')).toEqual(secret());
    expect((await store.findMcp(W, 'c1'))?.health).toBe('unchecked');
  });
});

describe('a sign-in begun', () => {
  const pending = (
    id: string,
    more: {
      expiresAt?: string;
      personId?: string;
      connectionId?: string;
      workspaceId?: string;
    } = {},
  ): PendingSignIn => ({
    workspaceId: W,
    signInId: id,
    connectionId: 'c1',
    personId: 'person-dana',
    sessionId: 'session-dana',
    url: 'https://mcp.sprocket.example/mcp',
    credentialVersion: 0,
    settings: SIGN_IN,
    verifier: sealed('verifier'),
    clientSecret: null,
    createdAt: '2026-12-02T10:00:00.000Z',
    expiresAt: '2026-12-02T10:10:00.000Z',
    ...more,
  });
  const dana = { personId: 'person-dana', sessionId: 'session-dana' };
  const begun = async () =>
    (await db.select().from(connectionSignIns)).map((row) => row.signInId).sort();

  it('is taken once, by its id, only by the person and session that began it, and goes with its connection', async () => {
    await store.insertMcp({ connection: signedIn('c1'), secret: null, grants: [] });
    expect(await store.insertSignIn(pending('s1'))).toBe('kept');
    expect(await store.takeSignIn('s1', { ...dana, personId: 'person-eli' })).toBeNull();
    expect(await store.takeSignIn('s1', { ...dana, sessionId: 'session-other' })).toBeNull();
    expect(await store.takeSignIn('s1', dana)).toEqual(pending('s1'));
    expect(await store.takeSignIn('s1', dana)).toBeNull();
    await store.insertSignIn(pending('s2'));
    await store.remove(W, 'c1');
    expect(await begun()).toEqual([]);
    expect(await store.insertSignIn(pending('s3'))).toBe('not_found');
  });

  it('replaces the one the same person began to the same connection, and no other', async () => {
    await store.insertMcp({ connection: signedIn('c1'), secret: null, grants: [] });
    await store.insertMcp({ connection: signedIn('c2'), secret: null, grants: [] });
    await store.insertSignIn(pending('s1'));
    await store.insertSignIn(pending('theirs', { personId: 'person-eli' }));
    await store.insertSignIn(pending('another', { connectionId: 'c2' }));
    await store.insertSignIn(pending('s2'));
    expect(await begun()).toEqual(['another', 's2', 'theirs']);
    expect(await store.takeSignIn('s1', dana)).toBeNull();
    expect(await store.takeSignIn('s2', dana)).toEqual(pending('s2'));
  });

  it('is swept once expired, in every workspace', async () => {
    const other = 'workspace-other';
    await store.insertMcp({ connection: signedIn('c1'), secret: null, grants: [] });
    await store.insertMcp({
      connection: { ...signedIn('c1'), workspaceId: other },
      secret: null,
      grants: [],
    });
    const expiresAt = '2026-12-02T09:59:00.000Z';
    await store.insertSignIn(pending('old', { expiresAt }));
    await store.insertSignIn(pending('theirs', { expiresAt, workspaceId: other }));
    await store.insertSignIn(pending('new', { personId: 'person-eli' }));
    expect(await store.sweepSignIns('2026-12-02T10:00:00.000Z')).toBe(2);
    expect(await begun()).toEqual(['new']);
  });
});
