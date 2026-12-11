import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { createCloudSessionStore } from '../adapters/persistence/cloudSessions.js';
import { createConnectionStore } from '../adapters/persistence/connections.js';
import { mcpCalls, relayTokens } from '../adapters/persistence/connectionTables.js';
import type { Database } from '../adapters/persistence/database.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import { createModelKeyStore } from '../adapters/persistence/modelKeys.js';
import { createRelayTokenStore } from '../adapters/persistence/relayTokenStore.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import { createBoundSealer, createSecretSealer } from '../adapters/sealing/secretSealer.js';
import type { CloudSession, CloudSessionStatus } from '../domain/cloudSession.js';
import type { Factory } from '../domain/factory.js';
import type { McpTool } from '../domain/mcpConnections.js';
import { RELAY_ANSWER_SECONDS, RELAY_TOKEN_MAX_AGE_SECONDS } from '../domain/relay.js';
import type { RelayCall } from '../domain/relay.js';
import { GIT_TOKEN_REFRESH_SECONDS } from '../domain/runnerLease.js';
import type { GitPin } from '../domain/runnerLease.js';
import type { BoundSealer, ConnectionStore, ProbeAnswer, RelayTokens } from './connectionPorts.js';
import { createMcpConnections } from './mcpConnections.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import { createModelKeys } from './modelKeys.js';
import type {
  CloudSessionStore,
  GitPinAnswer,
  RelayGitTokens,
  SessionTokenOutcome,
} from './ports.js';
import { createRelayRuns } from './relayRuns.js';
import type { RelayRunPorts } from './relayRuns.js';
import { factoryMaking } from '../domain/factory.test-helpers.js';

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
let next: ProbeAnswer = LISTED;
const connections = () =>
  createMcpConnections({
    store,
    sealer,
    probe: { probe: async () => next },
    ...createDrizzleStores(db),
    clock: { nowSeconds: () => NOW },
    ids: { newId: () => `conn-${Math.random().toString(36).slice(2)}` },
    loopback: false,
    log: reported.log,
  });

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

function runsWith(overrides: Partial<RelayRunPorts> = {}) {
  let calls = 0;
  return createRelayRuns({
    store,
    tokens: createRelayTokenStore(db),
    tokenMaker: tokens,
    sessions,
    sealer,
    clock: { nowSeconds: () => NOW },
    ids: { newId: () => `call-${++calls}` },
    log: reported.log,
    ...overrides,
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
  const membership = fakeMembership();
  await makeTestWorkspace(db, membership, W, [
    ['person-dana', 'owner'],
    ['person-eli', 'admin'],
  ]);
  const general = (await stores.teams.list(W)).find((team) => team.first);
  if (!general) throw new Error('no first team');
  const make = async (name: string) => {
    const made = await stores.factories.create(W, factoryMaking(name, general.id, 'person-dana'));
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
  const { token } = await runsWith().mint({
    workspaceId: W,
    sessionId: 's1',
    factoryId: support.id,
    servers: [{ name: 'linear', connectionId, tools, bare }],
  });
  return token;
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
    expect(await resolve(token)).toEqual({ kind: 'ended' });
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

  it('answers unavailable for a key that does not open, and marks it needs_reconnect', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    const answer = await runsWith({ sealer: createBoundSealer(OTHER_KEY) }).resolve(
      tokens.hashOf(token),
      'linear',
    );
    expect(answer).toEqual({ kind: 'unavailable' });
    expect((await store.findMcp(W, connectionId))?.health).toBe('needs_reconnect');
    expect(reported.messages()).toEqual([expect.stringContaining(connectionId)]);
    expect(reported.text()).not.toMatch(/token-1|lin_api/);
  });

  it('answers unavailable without CONNECTION_SECRETS_KEY, and changes nothing', async () => {
    const connectionId = await linear();
    const token = await runOf(connectionId);
    const answer = await runsWith({ sealer: null }).resolve(tokens.hashOf(token), 'linear');
    expect(answer).toEqual({ kind: 'unavailable' });
    expect((await store.findMcp(W, connectionId))?.health).toBe('ok');
  });
});

describe('resolve across workspaces', () => {
  it("answers ended for a token row of one workspace that names another's session, and reaches nothing", async () => {
    const connectionId = await linear();
    await sessions.insert(session('s1'));
    await makeTestWorkspace(db, fakeMembership(), 'cobalt', [['person-dana', 'owner']]);
    const { token } = await runsWith().mint({
      workspaceId: 'cobalt',
      sessionId: 's1',
      factoryId: support.id,
      servers: [{ name: 'linear', connectionId, tools: ['list_issues'], bare: false }],
    });
    expect(await resolve(token)).toEqual({ kind: 'ended' });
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
      servers: [
        { name: 'linear', connectionId: kept, tools: ['list_issues'], bare: false },
        { name: 'sentry', connectionId: removed, tools: ['list_issues'], bare: false },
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

  it('drops calls for an interactive session whose factoryId is null', async () => {
    const connectionId = await linear();
    await sessions.insert(session('s1'));
    await runsWith().mintSession({ workspaceId: W, sessionId: 's1' });
    await runsWith().recordCalls([call(connectionId)]);
    expect(await db.select().from(mcpCalls)).toEqual([]);
    expect(reported.messages()).toEqual([expect.stringMatching(/^Dropped 1 of 1 calls/)]);
  });
});

describe('mintSession and resolveSession', () => {
  const SESSION_SECRETS_KEY = Buffer.alloc(32, 11).toString('base64');
  const OTHER_SESSION_KEY = Buffer.alloc(32, 13).toString('base64');
  const CLAUDE_KEY = 'sk-ant-sprocket-claude-0123456789';
  const CODEX_KEY = 'sk-proj-sprocket-codex-0123456789';
  const PIN: GitPin = { installationId: 11, repositoryId: 101 };

  const makeModelKeys = (bound: BoundSealer | null = sealer) =>
    createModelKeys({
      store: createModelKeyStore(db),
      sealer: bound,
      clock: { nowSeconds: () => NOW },
    });

  const dana = () => callerAs('person-dana', 'owner', W);

  function fakeGitTokens(
    overrides: {
      pinAnswer?: () => Promise<GitPinAnswer>;
      owns?: (workspaceId: string, installationId: number) => Promise<boolean>;
      mintAnswer?: (n: number) => Promise<SessionTokenOutcome>;
    } = {},
  ) {
    let pins = 0;
    let mints = 0;
    const port: RelayGitTokens = {
      async pin() {
        pins += 1;
        return overrides.pinAnswer ? overrides.pinAnswer() : { kind: 'ok', pin: PIN };
      },
      async ownsInstallation(workspaceId, installationId) {
        return overrides.owns ? overrides.owns(workspaceId, installationId) : true;
      },
      async mint() {
        mints += 1;
        return overrides.mintAnswer
          ? overrides.mintAnswer(mints)
          : {
              kind: 'minted',
              token: `ghs_sprocket_mint_${mints}`,
              expiresAt: NOW + 3600,
              workflows: true,
            };
      },
    };
    return {
      port,
      counts: () => ({ pins, mints }),
    };
  }

  it('rejects MCP resolve on an interactive session with null factoryId, and answers ended once stopped', async () => {
    await sessions.insert(session('s1'));
    const { token } = await runsWith().mintSession({ workspaceId: W, sessionId: 's1' });
    expect(await resolve(token, 'linear')).toEqual({ kind: 'unknown' });
    await sessions.update('s1', 'running', { status: 'stopped', endedAt: NOW + 1 });
    expect(await resolve(token, 'linear')).toEqual({ kind: 'ended' });
  });

  it('resolves model keys for claude and codex, and rejects unknown, ended, and expired tokens', async () => {
    const modelKeys = makeModelKeys();
    await modelKeys.set(dana(), 'claude', CLAUDE_KEY);
    await modelKeys.set(dana(), 'codex', CODEX_KEY);

    let now = NOW;
    const runs = runsWith({ modelKeys, clock: { nowSeconds: () => now } });
    await sessions.insert(session('s-claude', 'starting'));
    await sessions.insert({ ...session('s-codex', 'running'), harness: 'codex' });
    const { token: claudeToken } = await runs.mintSession({
      workspaceId: W,
      sessionId: 's-claude',
    });
    const { token: codexToken } = await runs.mintSession({
      workspaceId: W,
      sessionId: 's-codex',
    });

    expect(await runs.resolveSession(tokens.hashOf(claudeToken), 'model')).toEqual({
      kind: 'resolved',
      answer: {
        target: 'model',
        sessionId: 's-claude',
        workspaceId: W,
        harness: 'claude',
        apiKey: CLAUDE_KEY,
        until: new Date((NOW + RELAY_ANSWER_SECONDS) * 1000).toISOString(),
      },
    });
    expect(await runs.resolveSession(tokens.hashOf(codexToken), 'model')).toEqual({
      kind: 'resolved',
      answer: {
        target: 'model',
        sessionId: 's-codex',
        workspaceId: W,
        harness: 'codex',
        apiKey: CODEX_KEY,
        until: new Date((NOW + RELAY_ANSWER_SECONDS) * 1000).toISOString(),
      },
    });

    // Unknown token -> unknown (404).
    expect(await runs.resolveSession(tokens.hashOf('token-never-minted'), 'model')).toEqual({
      kind: 'unknown',
    });

    // Just before 12h cap -> still resolves.
    now = NOW + RELAY_TOKEN_MAX_AGE_SECONDS - 1;
    expect((await runs.resolveSession(tokens.hashOf(claudeToken), 'model')).kind).toBe('resolved');

    // At 12h cap -> ended (410).
    now = NOW + RELAY_TOKEN_MAX_AGE_SECONDS;
    expect(await runs.resolveSession(tokens.hashOf(claudeToken), 'model')).toEqual({
      kind: 'ended',
    });

    // Reset clock and end the codex session -> ended (410).
    now = NOW + 10;
    await sessions.update('s-codex', 'running', { status: 'stopped', endedAt: now });
    expect(await runs.resolveSession(tokens.hashOf(codexToken), 'model')).toEqual({
      kind: 'ended',
    });

    // Cross-workspace token row -> ended (410).
    await makeTestWorkspace(db, fakeMembership(), 'cobalt', [['person-dana', 'owner']]);
    await sessions.insert(session('s-other', 'running'));
    const { token: wrongWs } = await runs.mintSession({
      workspaceId: 'cobalt',
      sessionId: 's-other',
    });
    expect(await runs.resolveSession(tokens.hashOf(wrongWs), 'model')).toEqual({ kind: 'ended' });

    expect(reported.text()).not.toContain(CLAUDE_KEY);
    expect(reported.text()).not.toContain(CODEX_KEY);
    expect(reported.text()).not.toContain(claudeToken);
    expect(reported.text()).not.toContain(codexToken);
  });

  it('distinguishes missing model key (unknown) from unreadable key and missing sealer (unavailable)', async () => {
    await sessions.insert(session('s1'));
    const modelKeys = makeModelKeys();
    const { token } = await runsWith({ modelKeys }).mintSession({
      workspaceId: W,
      sessionId: 's1',
    });

    // Missing key -> unknown (404).
    expect(await runsWith({ modelKeys }).resolveSession(tokens.hashOf(token), 'model')).toEqual({
      kind: 'unknown',
    });

    // Set key, then try with rotated CONNECTION_SECRETS_KEY -> unavailable (503).
    await modelKeys.set(dana(), 'claude', CLAUDE_KEY);
    const rotated = makeModelKeys(createBoundSealer(OTHER_KEY));
    expect(
      await runsWith({ modelKeys: rotated }).resolveSession(tokens.hashOf(token), 'model'),
    ).toEqual({ kind: 'unavailable' });

    // No CONNECTION_SECRETS_KEY -> unavailable (503).
    const noSealer = makeModelKeys(null);
    expect(
      await runsWith({ modelKeys: noSealer }).resolveSession(tokens.hashOf(token), 'model'),
    ).toEqual({ kind: 'unavailable' });

    // Missing modelKeys port -> unavailable (503).
    expect(
      await runsWith({ modelKeys: null }).resolveSession(tokens.hashOf(token), 'model'),
    ).toEqual({ kind: 'unavailable' });

    expect(reported.text()).not.toContain(CLAUDE_KEY);
    expect(reported.text()).not.toContain(token);
  });

  it('pins and mints a git token, caches it sealed in DB, and reuses it without extra mints', async () => {
    await sessions.insert(session('s1'));
    const git = fakeGitTokens();
    const sessionSealer = createSecretSealer(SESSION_SECRETS_KEY);
    const runs = runsWith({ gitTokens: git.port, sessionSealer });
    const { token } = await runs.mintSession({ workspaceId: W, sessionId: 's1' });

    const first = await runs.resolveSession(tokens.hashOf(token), 'git');
    expect(first).toEqual({
      kind: 'resolved',
      answer: {
        target: 'git',
        sessionId: 's1',
        workspaceId: W,
        repository: 'sprocket/catalog-portal',
        token: 'ghs_sprocket_mint_1',
        expiresAt: new Date((NOW + 3600) * 1000).toISOString(),
        until: new Date((NOW + RELAY_ANSWER_SECONDS) * 1000).toISOString(),
      },
    });
    expect(git.counts()).toEqual({ pins: 1, mints: 1 });

    // DB holds only sealed token and pin, never plain text token.
    const rows = await db.select().from(relayTokens);
    expect(rows[0]?.gitInstallationId).toBe(PIN.installationId);
    expect(rows[0]?.gitRepositoryId).toBe(PIN.repositoryId);
    expect(rows[0]?.gitTokenExpiresAt).toBe(NOW + 3600);
    expect(rows[0]?.gitTokenSealed).toEqual(expect.any(String));
    expect(JSON.stringify(rows)).not.toContain('ghs_sprocket_mint_1');
    expect(JSON.stringify(rows)).not.toContain(`"${token}"`);

    // Second resolve hits DB sealed cache with zero pin and zero mint calls.
    const second = await runs.resolveSession(tokens.hashOf(token), 'git');
    expect(second).toEqual(first);
    expect(git.counts()).toEqual({ pins: 1, mints: 1 });
    expect(reported.text()).not.toContain('ghs_sprocket_mint_1');
  });

  it('coalesces concurrent git resolves for one session into a single GitHub mint', async () => {
    await sessions.insert(session('s1'));
    let releaseMint!: () => void;
    const mintGate = new Promise<void>((resolveGate) => {
      releaseMint = resolveGate;
    });
    const git = fakeGitTokens({
      mintAnswer: async (n) => {
        await mintGate;
        return {
          kind: 'minted',
          token: `ghs_sprocket_coalesced_${n}`,
          expiresAt: NOW + 3600,
          workflows: true,
        };
      },
    });
    const runs = runsWith({
      gitTokens: git.port,
      sessionSealer: createSecretSealer(SESSION_SECRETS_KEY),
    });
    const { token } = await runs.mintSession({ workspaceId: W, sessionId: 's1' });
    const hash = tokens.hashOf(token);

    const calls = Promise.all([
      runs.resolveSession(hash, 'git'),
      runs.resolveSession(hash, 'git'),
      runs.resolveSession(hash, 'git'),
      runs.resolveSession(hash, 'git'),
    ]);
    // Let all concurrent callers queue onto the single-flight promise before releasing the mint.
    await new Promise((r) => setTimeout(r, 20));
    releaseMint();
    const answers = await calls;
    expect(git.counts()).toEqual({ pins: 1, mints: 1 });
    for (const answer of answers) {
      expect(answer).toMatchObject({
        kind: 'resolved',
        answer: { target: 'git', token: 'ghs_sprocket_coalesced_1' },
      });
    }
  });

  it('refreshes the cached git token within GIT_TOKEN_REFRESH_SECONDS and clamps until', async () => {
    await sessions.insert(session('s1'));
    let now = NOW;
    const git = fakeGitTokens({
      mintAnswer: async (n) => ({
        kind: 'minted',
        token: `ghs_sprocket_rot_${n}`,
        // Second token has short 90s lifetime so until clamps to expiresAt - 60 = now + 30.
        expiresAt: n === 1 ? now + 3600 : now + 90,
        workflows: true,
      }),
    });
    const runs = runsWith({
      gitTokens: git.port,
      sessionSealer: createSecretSealer(SESSION_SECRETS_KEY),
      clock: { nowSeconds: () => now },
    });
    const { token } = await runs.mintSession({ workspaceId: W, sessionId: 's1', gitPin: PIN });
    const hash = tokens.hashOf(token);

    expect(await runs.resolveSession(hash, 'git')).toMatchObject({
      kind: 'resolved',
      answer: { token: 'ghs_sprocket_rot_1' },
    });
    expect(git.counts()).toEqual({ pins: 0, mints: 1 });

    // Exactly at refresh threshold (expiresAt - now === GIT_TOKEN_REFRESH_SECONDS) -> still cached.
    now = NOW + 3600 - GIT_TOKEN_REFRESH_SECONDS;
    expect(await runs.resolveSession(hash, 'git')).toMatchObject({
      kind: 'resolved',
      answer: { token: 'ghs_sprocket_rot_1' },
    });
    expect(git.counts()).toEqual({ pins: 0, mints: 1 });

    // One second past threshold -> refreshes automatically.
    now += 1;
    expect(await runs.resolveSession(hash, 'git')).toEqual({
      kind: 'resolved',
      answer: {
        target: 'git',
        sessionId: 's1',
        workspaceId: W,
        repository: 'sprocket/catalog-portal',
        token: 'ghs_sprocket_rot_2',
        expiresAt: new Date((now + 90) * 1000).toISOString(),
        until: new Date((now + 30) * 1000).toISOString(),
      },
    });
    expect(git.counts()).toEqual({ pins: 0, mints: 2 });

    // Rotated SESSION_SECRETS_KEY cannot open cached token -> mints fresh token cleanly.
    const rotated = runsWith({
      gitTokens: git.port,
      sessionSealer: createSecretSealer(OTHER_SESSION_KEY),
      clock: { nowSeconds: () => now },
    });
    expect(await rotated.resolveSession(hash, 'git')).toMatchObject({
      kind: 'resolved',
      answer: { token: 'ghs_sprocket_rot_3' },
    });
    expect(git.counts()).toEqual({ pins: 0, mints: 3 });
  });

  it('handles no repository, unconfigured git/sealer, disconnected installation, and GitHub failures', async () => {
    const sessionSealer = createSecretSealer(SESSION_SECRETS_KEY);

    // Session with no repository -> unknown (404).
    await sessions.insert({ ...session('s-no-repo'), repository: null });
    const git = fakeGitTokens();
    const runs = runsWith({ gitTokens: git.port, sessionSealer });
    const { token: noRepoToken } = await runs.mintSession({
      workspaceId: W,
      sessionId: 's-no-repo',
    });
    expect(await runs.resolveSession(tokens.hashOf(noRepoToken), 'git')).toEqual({
      kind: 'unknown',
    });

    // Unconfigured gitTokens or sessionSealer -> unavailable (503).
    await sessions.insert(session('s-repo'));
    const { token: repoToken } = await runs.mintSession({ workspaceId: W, sessionId: 's-repo' });
    const repoHash = tokens.hashOf(repoToken);
    expect(
      await runsWith({ gitTokens: null, sessionSealer }).resolveSession(repoHash, 'git'),
    ).toEqual({ kind: 'unavailable' });
    expect(
      await runsWith({ gitTokens: git.port, sessionSealer: null }).resolveSession(repoHash, 'git'),
    ).toEqual({ kind: 'unavailable' });

    // Initial pin not-covered -> unknown (404); unavailable -> unavailable (503).
    expect(
      await runsWith({
        gitTokens: fakeGitTokens({ pinAnswer: async () => ({ kind: 'not-covered' }) }).port,
        sessionSealer,
      }).resolveSession(repoHash, 'git'),
    ).toEqual({ kind: 'unknown' });
    expect(
      await runsWith({
        gitTokens: fakeGitTokens({ pinAnswer: async () => ({ kind: 'unavailable' }) }).port,
        sessionSealer,
      }).resolveSession(repoHash, 'git'),
    ).toEqual({ kind: 'unavailable' });

    // Mint transient failures (unavailable, not-as-asked, not-configured) -> unavailable (503), does NOT fail session.
    const failedCalls: Array<[string, string]> = [];
    for (const outcome of [
      { kind: 'unavailable' as const },
      { kind: 'refused' as const, why: 'not-as-asked' as const },
      { kind: 'refused' as const, why: 'not-configured' as const },
    ]) {
      const answer = await runsWith({
        gitTokens: fakeGitTokens({ mintAnswer: async () => outcome }).port,
        sessionSealer,
        failSessionRepository: async (ws, sid) => {
          failedCalls.push([ws, sid]);
        },
      }).resolveSession(repoHash, 'git');
      expect(answer).toEqual({ kind: 'unavailable' });
    }
    expect(failedCalls).toEqual([]);

    // Mint permanent refusals -> failSessionRepository + ended (410).
    for (const why of [
      'installation-gone',
      'installation-not-found',
      'not-covered',
      'refused',
    ] as const) {
      const answer = await runsWith({
        gitTokens: fakeGitTokens({ mintAnswer: async () => ({ kind: 'refused', why }) }).port,
        sessionSealer,
        failSessionRepository: async (ws, sid) => {
          failedCalls.push([ws, sid]);
        },
      }).resolveSession(repoHash, 'git');
      expect(answer).toEqual({ kind: 'ended' });
    }
    expect(failedCalls).toHaveLength(4);

    // Populate a fresh cached token, then disconnect the installation -> fails session + ended (410) WITHOUT serving cache!
    const liveRuns = runsWith({ gitTokens: git.port, sessionSealer });
    expect((await liveRuns.resolveSession(repoHash, 'git')).kind).toBe('resolved');
    const disconnectedCalls: Array<[string, string]> = [];
    const afterDisconnect = runsWith({
      gitTokens: fakeGitTokens({ owns: async () => false }).port,
      sessionSealer,
      failSessionRepository: async (ws, sid) => {
        disconnectedCalls.push([ws, sid]);
      },
    });
    expect(await afterDisconnect.resolveSession(repoHash, 'git')).toEqual({ kind: 'ended' });
    expect(disconnectedCalls).toEqual([[W, 's-repo']]);
    expect(reported.text()).not.toContain('ghs_sprocket_mint_');
    expect(reported.text()).not.toContain(repoToken);
  });
});
