import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { createCloudSessionStore } from '../adapters/persistence/cloudSessions.js';
import { systemWaits } from '../adapters/clock/systemWaits.js';
import { createConnectionStore } from '../adapters/persistence/connections.js';
import { mcpCalls, relayTokens } from '../adapters/persistence/connectionTables.js';
import type { Database } from '../adapters/persistence/database.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import { createRelayTokenStore } from '../adapters/persistence/relayTokenStore.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import { createBoundSealer } from '../adapters/sealing/secretSealer.js';
import type { CloudSession, CloudSessionStatus } from '../domain/cloudSession.js';
import type { Factory } from '../domain/factory.js';
import type { McpTool, ResolvedServer } from '../domain/mcpConnections.js';
import { RELAY_TOKEN_SECONDS } from '../domain/relay.js';
import type { RelayCall } from '../domain/relay.js';
import type { BoundSealer, ConnectionStore, ProbeAnswer, RelayTokens } from './connectionPorts.js';
import { createMcpConnections } from './mcpConnections.js';
import { createMcpCredentials } from './mcpCredentials.js';
import { shownConnections } from './mcpShown.test-helpers.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import type { CloudSessionStore } from './ports.js';
import { createRelayRuns } from './relayRuns.js';
import type { RelayRunPorts } from './relayRuns.js';

const W = 'sprocket';
const KEY = Buffer.alloc(32, 7).toString('base64');
const OTHER_KEY = Buffer.alloc(32, 9).toString('base64');
const API_KEY = 'lin_api_sprocket_0123456789';
const URL = 'https://mcp.linear.example/mcp';
const NOW = 1_795_000_000;
const UNTIL = new Date((NOW + 60) * 1000).toISOString();
const CHECKED_HASH = '1'.repeat(64);
const LIVE_HASH = '2'.repeat(64);

let db: Database;
let close: () => Promise<void>;
let store: ConnectionStore;
let sessions: CloudSessionStore;
let sealer: BoundSealer;
let reported: MemoryLog;
let support: Factory;
let deploys: Factory;

const eli = () => callerAs('person-eli', 'admin', W);

const tool = (name: string, readOnly: boolean): McpTool => ({
  name,
  inputSchema: { type: 'object' },
  readOnly,
});
const LISTED: ProbeAnswer = {
  kind: 'tools',
  tools: [tool('list_issues', true), tool('save_comment', false)],
  toolsHash: CHECKED_HASH,
};

/** A stand-in for the relay's internal door, answering `next`. */
let membership: FakeMembership;
let next: ProbeAnswer = LISTED;
/** What a connection's calls carry, with `with` as the key: API keys alone, no relay to refresh. */
const credentialsWith = (with_: BoundSealer | null) =>
  createMcpCredentials({
    store,
    sealer: with_,
    relay: null,
    configured: [],
    clock: { nowSeconds: () => NOW },
    ids: { newId: () => 'refresh-1' },
    waits: systemWaits,
    log: reported.log,
  });

const connections = () =>
  shownConnections(
    createMcpConnections({
      store,
      sealer,
      credentials: credentialsWith(sealer),
      later: (task) => void task(),
      probe: { probe: async () => next },
      relay: null,
      membership,
      sameSite: () => true,
      ...createDrizzleStores(db),
      clock: { nowSeconds: () => NOW },
      ids: { newId: () => `conn-${Math.random().toString(36).slice(2)}` },
      loopback: false,
      log: reported.log,
    }),
    { store: () => store },
  );

/** Tokens a test can read: `token-<n>`, hashed as `hash(token-<n>)`. */
function testTokens(): RelayTokens {
  let made = 0;
  const hashOf = (token: string) => `hash(${token})`;
  return {
    mint() {
      made += 1;
      const token = `token-${made}`;
      return { token, hash: hashOf(token) };
    },
    hashOf,
  };
}

let tokens: RelayTokens;

function runsWith(
  overrides: Partial<Omit<RelayRunPorts, 'credentials'>> & { sealer?: BoundSealer | null } = {},
) {
  let calls = 0;
  const { sealer: key = sealer, ...rest } = overrides;
  return createRelayRuns({
    store,
    tokens: createRelayTokenStore(db),
    tokenMaker: tokens,
    sessions,
    credentials: credentialsWith(key),
    clock: { nowSeconds: () => NOW },
    ids: { newId: () => `call-${++calls}` },
    log: reported.log,
    ...rest,
  });
}

const session = (id: string, status: CloudSessionStatus = 'running'): CloudSession => ({
  id,
  workspaceId: W,
  personId: null,
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status,
  title: null,
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: NOW,
  endedAt: null,
  origin: null,
  agentRun: null,
});

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  const stores = createDrizzleStores(db);
  store = createConnectionStore(db);
  sessions = createCloudSessionStore(db);
  sealer = createBoundSealer(KEY);
  tokens = testTokens();
  reported = memoryLog();
  next = LISTED;
  membership = fakeMembership();
  await makeTestWorkspace(db, membership, W, [
    ['person-dana', 'owner'],
    ['person-eli', 'admin'],
  ]);
  const general = (await stores.teams.list(W)).find((team) => team.first);
  if (!general) throw new Error('no first team');
  const make = async (name: string) => {
    const made = await stores.factories.create(W, {
      name,
      teamId: general.id,
      personId: 'person-dana',
    });
    if (typeof made === 'string') throw new Error(`${name} was not made: ${made}`);
    return made;
  };
  support = await make('Support');
  deploys = await make('Deploys');
});

afterEach(async () => {
  await close();
});

/** A workspace connection named `linear`, checked, granted to Support with `write`. */
async function linear(
  owner: 'workspace' | 'support' = 'workspace',
  access: 'read' | 'write' = 'write',
) {
  const answer = await connections().add(eli(), {
    name: 'linear',
    displayName: 'Linear',
    url: URL,
    apiKey: API_KEY,
    owner:
      owner === 'workspace' ? { kind: 'workspace' } : { kind: 'factory', factoryId: support.id },
    grants: [{ factoryId: support.id, access }],
  });
  if (answer.kind !== 'added') throw new Error(`not added: ${answer.kind}`);
  return answer.connection.connectionId;
}

/**
 * A run of Support in session `s1`, given `linear` with `tools` (two, by default), and its token.
 * `bare` when the file named the server with no tools.
 */
async function runOf(
  connectionId: string,
  status: CloudSessionStatus = 'running',
  tools = ['list_issues', 'save_comment'],
  bare = false,
) {
  await sessions.insert(session('s1', status));
  return mintFor('review', [{ name: 'linear', connectionId, tools, bare }]);
}

/** The token of one agent of the run in session `s1`, given `servers`. */
async function mintFor(agent: string, servers: ResolvedServer[], workspaceId = W): Promise<string> {
  const [minted] = await runsWith().mint({
    workspaceId,
    sessionId: 's1',
    factoryId: support.id,
    agents: [{ agent, servers }],
  });
  if (minted === undefined) throw new Error('no token was made');
  return minted.token;
}

const resolve = (token: string, server = 'linear') =>
  runsWith().resolve(tokens.hashOf(token), server);

describe('mint', () => {
  it('keeps the hash of the token it hands out, never the token', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    expect(token).toBe('token-1');
    const rows = await db.select().from(relayTokens);
    expect(rows.map((row) => [row.sessionId, row.tokenHash])).toEqual([['s1', 'hash(token-1)']]);
    expect(JSON.stringify(rows)).not.toContain('"token-1"');
  });
});

describe('resolve', () => {
  it("resolves a running run's server with its credential and tools", async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    expect(await resolve(token)).toEqual({
      kind: 'resolved',
      answer: {
        sessionId: 's1',
        workspaceId: W,
        factoryId: support.id,
        connectionId,
        url: URL,
        headers: { authorization: `Bearer ${API_KEY}` },
        tools: ['list_issues', 'save_comment'],
        auth: 'api_key',
        until: UNTIL,
      },
    });
    expect(reported.text()).not.toContain(API_KEY);
  });

  it('answers a run whose session is still starting: it has not ended', async () => {
    const token = await runOf(await linear(), 'starting');
    expect((await resolve(token)).kind).toBe('resolved');
  });

  it.each(['stopped', 'failed'] as const)('answers ended once the session is %s', async (end) => {
    const token = await runOf(await linear());
    await sessions.update('s1', 'running', { status: end, endedAt: NOW + 5 });
    expect(await resolve(token)).toEqual({ kind: 'ended', workspaceId: W, sessionId: 's1' });
  });

  it('answers unknown for a token it never made, and a server the run was not given', async () => {
    const token = await runOf(await linear());
    expect(await resolve('token-nobody-made')).toEqual({ kind: 'unknown' });
    expect(await resolve(token, 'sentry')).toEqual({ kind: 'unknown' });
  });

  it('answers unknown once the grant to its factory is removed', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    // Granted to another factory instead.
    const moved = await connections().setGrants(eli(), connectionId, [
      { factoryId: deploys.id, access: 'write' },
    ]);
    expect(moved.kind).toBe('granted');
    expect(await resolve(token)).toEqual({ kind: 'unknown' });
  });

  it('answers unknown for a removed connection', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    expect((await connections().remove(eli(), connectionId)).kind).toBe('removed');
    expect(await resolve(token)).toEqual({ kind: 'unknown' });
  });

  it("resolves a factory's own connection through its own grant", async () => {
    const connectionId = await linear('support');
    const token = await runOf(connectionId);
    expect(await resolve(token)).toMatchObject({ kind: 'resolved', answer: { connectionId } });
  });

  it('gives no tool the run did not start with, whatever the server lists since', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    next = {
      kind: 'tools',
      tools: [...LISTED.tools, tool('delete_issue', false), tool('get_issue', true)],
      toolsHash: LIVE_HASH,
    };
    expect((await connections().check(eli(), connectionId)).kind).toBe('checked');
    expect(await resolve(token)).toMatchObject({
      kind: 'resolved',
      answer: { tools: ['list_issues', 'save_comment'] },
    });
  });

  it('drops, under a write grant, a tool the checked list no longer has', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    next = { kind: 'tools', tools: [tool('list_issues', true)], toolsHash: LIVE_HASH };
    expect((await connections().check(eli(), connectionId)).kind).toBe('checked');
    expect(await resolve(token)).toMatchObject({
      kind: 'resolved',
      answer: { tools: ['list_issues'] },
    });
    next = { kind: 'tools', tools: [tool('search', true)], toolsHash: LIVE_HASH };
    expect((await connections().check(eli(), connectionId)).kind).toBe('checked');
    expect(await resolve(token)).toEqual({ kind: 'unknown' });
  });

  it('keeps, for a server the file named bare, only the tools the checked list still marks read-only, whatever the grant', async () => {
    const connectionId = await linear('workspace', 'write');
    const token = await runOf(connectionId, 'running', ['list_issues', 'get_issue'], true);
    next = {
      kind: 'tools',
      tools: [tool('list_issues', false), tool('get_issue', true), tool('search', true)],
      toolsHash: LIVE_HASH,
    };
    expect((await connections().check(eli(), connectionId)).kind).toBe('checked');
    expect(await resolve(token)).toMatchObject({
      kind: 'resolved',
      answer: { tools: ['get_issue'] },
    });
  });

  it('answers unknown, under a write grant, once an address edit reads no list', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    next = { kind: 'unreachable', message: 'The relay could not reach the server.' };
    const edited = await connections().edit(eli(), connectionId, {
      url: 'https://mcp.elsewhere.example/mcp',
      apiKey: 'lin_elsewhere',
      shownUrl: URL,
    });
    expect(edited.kind).toBe('edited');
    expect((await store.toolLists(W)).get(connectionId)).toBeUndefined();
    expect(await resolve(token)).toEqual({ kind: 'unknown' });
  });

  it('drops the write tool once the grant is lowered to read, and keeps the read-only one', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    const lowered = await connections().setGrants(eli(), connectionId, [
      { factoryId: support.id, access: 'read' },
    ]);
    expect(lowered.kind).toBe('granted');
    expect(await resolve(token)).toMatchObject({
      kind: 'resolved',
      answer: { tools: ['list_issues'] },
    });
  });

  it('answers unknown once the grant is lowered to read and the run named only write tools', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId, 'running', ['save_comment']);
    await connections().setGrants(eli(), connectionId, [{ factoryId: support.id, access: 'read' }]);
    expect(await resolve(token)).toEqual({ kind: 'unknown' });
  });

  it('answers the tools the run started with once a read grant is raised to write', async () => {
    const connectionId = await linear('workspace', 'read');
    const token = await runOf(connectionId, 'running', ['list_issues']);
    await connections().setGrants(eli(), connectionId, [
      { factoryId: support.id, access: 'write' },
    ]);
    expect(await resolve(token)).toMatchObject({
      kind: 'resolved',
      answer: { tools: ['list_issues'] },
    });
  });

  it('drops, under a read grant, a tool the checked list no longer marks read-only or has', async () => {
    const connectionId = await linear('workspace', 'read');
    const token = await runOf(connectionId, 'running', ['list_issues', 'get_issue']);
    next = {
      kind: 'tools',
      tools: [tool('list_issues', false), tool('get_issue', true)],
      toolsHash: LIVE_HASH,
    };
    expect((await connections().check(eli(), connectionId)).kind).toBe('checked');
    expect(await resolve(token)).toMatchObject({
      kind: 'resolved',
      answer: { tools: ['get_issue'] },
    });
    next = { kind: 'tools', tools: [tool('search', true)], toolsHash: LIVE_HASH };
    expect((await connections().check(eli(), connectionId)).kind).toBe('checked');
    expect(await resolve(token)).toEqual({ kind: 'unknown' });
  });

  it("does not ask the connection's health: that is the last check's word", async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    await store.setHealth(W, connectionId, 'unreachable');
    expect((await resolve(token)).kind).toBe('resolved');
  });

  it('answers as for a connection that is gone when its key does not open, and marks it needs_reconnect', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    const answer = await runsWith({ sealer: createBoundSealer(OTHER_KEY) }).resolve(
      tokens.hashOf(token),
      'linear',
    );
    expect(answer).toEqual({ kind: 'unknown' });
    expect((await store.findMcp(W, connectionId))?.health).toBe('needs_reconnect');
    expect(reported.messages()).toEqual([expect.stringContaining(connectionId)]);
    expect(reported.text()).not.toMatch(/token-1|lin_api/);
  });

  it('gives a run nothing of a connection that needs reconnecting, until a Check finds it works', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    await store.setHealth(W, connectionId, 'needs_reconnect');
    // Its key opens as it did: its health alone stops it, and says nothing again.
    expect(await resolve(token)).toEqual({ kind: 'unknown' });
    expect(reported.messages()).toEqual([]);
    expect((await connections().check(eli(), connectionId)).kind).toBe('checked');
    expect((await resolve(token)).kind).toBe('resolved');
  });

  it('answers unavailable without CONNECTION_SECRETS_KEY, and changes nothing', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    const answer = await runsWith({ sealer: null }).resolve(tokens.hashOf(token), 'linear');
    expect(answer).toEqual({ kind: 'unavailable' });
    expect((await store.findMcp(W, connectionId))?.health).toBe('ok');
  });
});

describe('resolve, for a run nobody ends', () => {
  const later = (seconds: number) => runsWith({ clock: { nowSeconds: () => NOW + seconds } });

  it('answers ended 12 hours after the token was made, whatever its session says', async () => {
    const token = await runOf(await linear());
    expect(
      (await later(RELAY_TOKEN_SECONDS - 1).resolve(tokens.hashOf(token), 'linear')).kind,
    ).toBe('resolved');
    expect(await later(RELAY_TOKEN_SECONDS).resolve(tokens.hashOf(token), 'linear')).toEqual({
      kind: 'ended',
      workspaceId: W,
      sessionId: 's1',
    });
  });

  it('never lets the relay keep an answer past the token’s end', async () => {
    const token = await runOf(await linear());
    const answer = await later(RELAY_TOKEN_SECONDS - 10).resolve(tokens.hashOf(token), 'linear');
    if (answer.kind !== 'resolved') throw new Error(answer.kind);
    expect(answer.answer.until).toBe(new Date((NOW + RELAY_TOKEN_SECONDS) * 1000).toISOString());
  });
});

describe('resolve, a server two agents of the run name', () => {
  /** A run whose orchestrator names `linear` bare, and whose review agent names both its tools. */
  async function twoAgents(connectionId: string) {
    await sessions.insert(session('s1'));
    const minted = await runsWith().mint({
      workspaceId: W,
      sessionId: 's1',
      factoryId: support.id,
      agents: [
        {
          agent: 'orchestrator',
          servers: [{ name: 'linear', connectionId, tools: ['list_issues'], bare: true }],
        },
        {
          agent: 'review',
          servers: [
            { name: 'linear', connectionId, tools: ['list_issues', 'save_comment'], bare: false },
          ],
        },
      ],
    });
    const toolsOf = async (agent: string) => {
      const token = minted.find((each) => each.agent === agent)?.token ?? '';
      const answer = await resolve(token);
      return answer.kind === 'resolved' ? answer.answer.tools : answer.kind;
    };
    return { minted, toolsOf };
  }

  it('gives each agent a token of its own, which reaches its own list and not the other’s', async () => {
    const { minted, toolsOf } = await twoAgents(await linear());
    expect(minted.map((each) => each.agent)).toEqual(['orchestrator', 'review']);
    expect(new Set(minted.map((each) => each.token)).size).toBe(2);
    // The bare name stays read-only, though the other agent's file names the write tool.
    expect(await toolsOf('orchestrator')).toEqual(['list_issues']);
    expect(await toolsOf('review')).toEqual(['list_issues', 'save_comment']);
  });

  it('takes the write tool from the one that listed it when the grant is lowered to read', async () => {
    const connectionId = await linear();
    const { toolsOf } = await twoAgents(connectionId);
    await connections().setGrants(eli(), connectionId, [{ factoryId: support.id, access: 'read' }]);
    expect(await toolsOf('orchestrator')).toEqual(['list_issues']);
    expect(await toolsOf('review')).toEqual(['list_issues']);
  });

  it('answers unknown for a server only the other agent names', async () => {
    const connectionId = await linear();
    await sessions.insert(session('s1'));
    await mintFor('review', [{ name: 'linear', connectionId, tools: ['list_issues'], bare: true }]);
    const other = await mintFor('tests', [
      { name: 'docs', connectionId, tools: ['list_issues'], bare: true },
    ]);
    expect(await resolve(other)).toEqual({ kind: 'unknown' });
  });
});

describe('resolve across workspaces', () => {
  it("answers ended for a token row of one workspace that names another's session, and reaches nothing", async () => {
    const connectionId = await linear();
    await sessions.insert(session('s1'));
    await makeTestWorkspace(db, fakeMembership(), 'cobalt', [['person-dana', 'owner']]);
    const token = await mintFor(
      'review',
      [{ name: 'linear', connectionId, tools: ['list_issues'], bare: false }],
      'cobalt',
    );
    expect(await resolve(token)).toEqual({
      kind: 'ended',
      workspaceId: 'cobalt',
      sessionId: 's1',
    });
    expect(reported.messages()).toEqual([]);
  });
});

describe('recordCalls', () => {
  const call = (connectionId: string, overrides: Partial<RelayCall> = {}): RelayCall => ({
    workspaceId: W,
    sessionId: 's1',
    connectionId,
    server: 'linear',
    tool: 'list_issues',
    startedAt: '2026-11-29T10:00:00.000Z',
    durationMs: 120,
    outcome: 'ok',
    refusal: null,
    responseBytes: 2048,
    liveHash: null,
    ...overrides,
  });

  it("records each call with its run's factory and an id of its own", async () => {
    const connectionId = await linear();
    await runOf(connectionId);
    await runsWith().recordCalls([
      call(connectionId),
      call(connectionId, {
        tool: null,
        outcome: 'refused',
        refusal: 'not_granted',
        responseBytes: 0,
      }),
    ]);
    const rows = await db.select().from(mcpCalls).orderBy(mcpCalls.callId);
    expect(
      rows.map((r) => [r.callId, r.factoryId, r.sessionId, r.tool, r.outcome, r.refusal]),
    ).toEqual([
      ['call-1', support.id, 's1', 'list_issues', 'ok', null],
      ['call-2', support.id, 's1', null, 'refused', 'not_granted'],
    ]);
  });

  // The checked list was read at NOW, so a call counts only when it started after it.
  const later = (seconds: number) => new Date((NOW + seconds) * 1000).toISOString();
  /** A list's report: the one kind that carries the hash of the list it read. */
  const list = (connectionId: string, liveHash: string, startedAt: string): RelayCall =>
    call(connectionId, { tool: null, liveHash, startedAt });

  it('notes the newest live tool list per connection, whatever order the batch is in', async () => {
    const connectionId = await linear();
    await runOf(connectionId);
    const newest = '3'.repeat(64);
    await runsWith().recordCalls([
      list(connectionId, CHECKED_HASH, later(10)),
      list(connectionId, newest, later(300)),
      list(connectionId, LIVE_HASH, later(60)),
    ]);
    expect((await store.toolLists(W)).get(connectionId)?.liveHash).toBe(newest);
    const listed = await connections().list(eli());
    expect(listed.connections[0]?.tools?.changed).toBe(true);
  });

  it('notes a live list equal to the checked one, which clears a changed mark', async () => {
    const connectionId = await linear();
    await runOf(connectionId);
    const runs = runsWith();
    await runs.recordCalls([list(connectionId, LIVE_HASH, later(10))]);
    expect((await connections().list(eli())).connections[0]?.tools?.changed).toBe(true);
    await runs.recordCalls([list(connectionId, CHECKED_HASH, later(20))]);
    expect((await store.toolLists(W)).get(connectionId)?.liveHash).toBe(CHECKED_HASH);
    expect((await connections().list(eli())).connections[0]?.tools?.changed).toBe(false);
  });

  it('never lets an older batch overwrite a newer live hash', async () => {
    const connectionId = await linear();
    await runOf(connectionId);
    const runs = runsWith();
    await runs.recordCalls([list(connectionId, LIVE_HASH, later(100))]);
    await runs.recordCalls([list(connectionId, CHECKED_HASH, later(50))]);
    expect((await store.toolLists(W)).get(connectionId)?.liveHash).toBe(LIVE_HASH);
  });

  it('notes no hash a call carries: only a list says what it read, and when', async () => {
    const connectionId = await linear();
    await runOf(connectionId);
    // A session listed the old tools, then a Check read new ones (LIVE_HASH); its next call,
    // after the Check, still carries the old list's hash, which must not undo the Check.
    const runs = runsWith();
    next = { ...LISTED, toolsHash: LIVE_HASH };
    expect((await connections().check(eli(), connectionId)).kind).toBe('checked');
    await runs.recordCalls([call(connectionId, { liveHash: CHECKED_HASH, startedAt: later(30) })]);
    expect(await db.select().from(mcpCalls)).toHaveLength(1);
    expect((await store.toolLists(W)).get(connectionId)?.liveHash).toBeNull();
    expect((await connections().list(eli())).connections[0]?.tools?.changed).toBe(false);
    // A newer session's list of the new tools is noted; an older session's call after it, with
    // the old list's hash, does not hide it.
    next = LISTED;
    expect((await connections().check(eli(), connectionId)).kind).toBe('checked');
    await runs.recordCalls([
      list(connectionId, LIVE_HASH, later(40)),
      call(connectionId, { liveHash: CHECKED_HASH, startedAt: later(50) }),
    ]);
    expect((await store.toolLists(W)).get(connectionId)?.liveHash).toBe(LIVE_HASH);
    expect((await connections().list(eli())).connections[0]?.tools?.changed).toBe(true);
  });

  it('does not mark a freshly checked connection changed by a list that started before the Check', async () => {
    const connectionId = await linear();
    await runOf(connectionId);
    await runsWith().recordCalls([list(connectionId, LIVE_HASH, later(-30))]);
    expect((await store.toolLists(W)).get(connectionId)?.liveHash).toBeNull();
    expect((await connections().list(eli())).connections[0]?.tools?.changed).toBe(false);
  });

  it('records no call twice when the report is sent again after a failure', async () => {
    const connectionId = await linear();
    await runOf(connectionId);
    // A note that cannot be applied fails the write after the calls were inserted: both roll back.
    const report = [list(connectionId, LIVE_HASH, later(10))];
    const broken: ConnectionStore = {
      ...store,
      recordCalls: (kept, notes) =>
        store.recordCalls(kept, [
          ...(notes ?? []),
          { workspaceId: W, connectionId, liveHash: LIVE_HASH, seenAt: 'not a date' },
        ]),
    };
    await expect(runsWith({ store: broken }).recordCalls(report)).rejects.toThrow();
    expect(await db.select().from(mcpCalls)).toEqual([]);
    await runsWith().recordCalls(report);
    expect(await db.select().from(mcpCalls)).toHaveLength(1);
  });

  it('drops calls for a connection gone since, a session with no token, or a server the run was not given', async () => {
    const add = async (name: string) => {
      const answer = await connections().add(eli(), {
        name,
        displayName: name,
        url: `https://mcp.${name}.example/mcp`,
        apiKey: API_KEY,
        owner: { kind: 'workspace' },
        grants: [{ factoryId: support.id, access: 'read' }],
      });
      if (answer.kind !== 'added') throw new Error(`${name} was not added`);
      return answer.connection.connectionId;
    };
    const kept = await linear();
    const removed = await add('sentry');
    const notGiven = await add('docs');
    await sessions.insert(session('s1'));
    await runsWith().mint({
      workspaceId: W,
      sessionId: 's1',
      factoryId: support.id,
      // Two agents, so two tokens: the run's calls are kept whichever of them made one.
      agents: [
        {
          agent: 'orchestrator',
          servers: [{ name: 'linear', connectionId: kept, tools: ['list_issues'], bare: false }],
        },
        {
          agent: 'review',
          servers: [{ name: 'sentry', connectionId: removed, tools: ['list_issues'], bare: false }],
        },
      ],
    });
    expect((await connections().remove(eli(), removed)).kind).toBe('removed');
    await runsWith().recordCalls([
      call(kept),
      call(removed, { server: 'sentry' }),
      call(kept, { sessionId: 's-no-token' }),
      call(kept, { workspaceId: 'another-workspace' }),
      call(notGiven, { server: 'docs', tool: null, liveHash: LIVE_HASH, startedAt: later(10) }),
    ]);
    const rows = await db.select().from(mcpCalls);
    expect(rows.map((r) => r.connectionId)).toEqual([kept]);
    // A dropped call's live list is not noted either.
    expect((await store.toolLists(W)).get(notGiven)?.liveHash).toBeNull();
    expect(reported.messages()).toEqual([expect.stringMatching(/^Dropped 4 of 5 calls/)]);
  });

  it('records nothing for an empty report', async () => {
    await runsWith().recordCalls([]);
    expect(await db.select().from(mcpCalls)).toEqual([]);
    expect(reported.messages()).toEqual([]);
  });
});
