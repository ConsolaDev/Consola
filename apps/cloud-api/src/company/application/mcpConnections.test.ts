import { parseAgentTeam } from '@consola/factory-spec';
import type { AgentTeam } from '@consola/factory-spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { systemWaits } from '../adapters/clock/systemWaits.js';
import { createConnectionStore } from '../adapters/persistence/connections.js';
import { connections as connectionRows } from '../adapters/persistence/connectionTables.js';
import type { Database } from '../adapters/persistence/database.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import { createBoundSealer } from '../adapters/sealing/secretSealer.js';
import type { Factory, FactoryFile } from '../domain/factory.js';
import { sealBinding } from '../domain/mcpConnections.js';
import type { McpTool } from '../domain/mcpConnections.js';
import type { BoundSealer, ConnectionStore, ProbeAnswer, RelayProbe } from './connectionPorts.js';
import { createMcpConnections } from './mcpConnections.js';
import { createMcpCredentials } from './mcpCredentials.js';
import type { McpConnectionPorts, McpConnectionView } from './mcpConnections.js';
import { shownConnections } from './mcpShown.test-helpers.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import type { FactoryStore, TeamStore } from './ports.js';

const W = 'sprocket';
const KEY = Buffer.alloc(32, 7).toString('base64');
const OTHER_KEY = Buffer.alloc(32, 9).toString('base64');
const API_KEY = 'lin_api_sprocket_0123456789';
const URL = 'https://mcp.linear.example/mcp';
const NOW = 1_795_000_000;
const AT = new Date(NOW * 1000).toISOString();

let db: Database;
let close: () => Promise<void>;
let teams: TeamStore;
let factories: FactoryStore;
let store: ConnectionStore;
let membership: FakeMembership;
let sealer: BoundSealer;
let reported: MemoryLog;

const dana = () => callerAs('person-dana', 'owner', W);
const eli = () => callerAs('person-eli', 'admin', W);
/** In General and Platform. */
const fay = () => callerAs('person-fay', 'member', W);
/** In General only. */
const gus = () => callerAs('person-gus', 'member', W);

const tool = (name: string, readOnly: boolean): McpTool => ({
  name,
  description: `${name} in Linear`,
  inputSchema: { type: 'object' },
  readOnly,
});
const LISTED: ProbeAnswer = {
  kind: 'tools',
  tools: [tool('list_issues', true), tool('save_comment', false)],
  toolsHash: 'hash-1',
};

/** A stand-in for the relay's internal door: it records what it is asked and answers `next`. */
function fakeProbe(first: ProbeAnswer = LISTED) {
  const asked: Array<{ url: string; headers: Record<string, string> }> = [];
  let next: ProbeAnswer | 'throw' = first;
  const probe: RelayProbe = {
    async probe(input) {
      asked.push(input);
      if (next === 'throw') throw new Error(`the relay fell over on ${input.url}`);
      return next;
    },
  };
  return {
    probe,
    asked,
    answers(answer: ProbeAnswer | 'throw') {
      next = answer;
    },
  };
}

function connectionsWith(overrides: Partial<McpConnectionPorts> = {}) {
  let made = 0;
  const key = overrides.sealer === undefined ? sealer : overrides.sealer;
  return shownConnections(
    createMcpConnections({
      store,
      sealer,
      // API keys alone: no relay refreshes a sign-in here (`mcpSignIn.test.ts` signs in).
      credentials: createMcpCredentials({
        store,
        sealer: key,
        relay: null,
        configured: [],
        clock: { nowSeconds: () => NOW },
        ids: { newId: () => 'refresh-1' },
        waits: systemWaits,
        log: reported.log,
      }),
      later: (task) => void task(),
      probe: null,
      relay: null,
      membership,
      sameSite: () => true,
      teams,
      factories,
      clock: { nowSeconds: () => NOW },
      ids: { newId: () => `conn-${++made}` },
      loopback: false,
      log: reported.log,
      ...overrides,
    }),
    { store: () => store },
  );
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  ({ teams, factories } = createDrizzleStores(db));
  store = createConnectionStore(db);
  membership = fakeMembership();
  sealer = createBoundSealer(KEY);
  reported = memoryLog();
});

afterEach(async () => {
  await close();
});

/**
 * Sprocket, with Dana (owner), Eli (admin), Fay and Gus (members). Everyone is in General, which
 * owns Support; only Fay is in Platform, which owns Deploys.
 */
async function sprocket(): Promise<{ support: Factory; deploys: Factory }> {
  await makeTestWorkspace(db, membership, W, [
    ['person-dana', 'owner'],
    ['person-eli', 'admin'],
    ['person-fay', 'member'],
    ['person-gus', 'member'],
  ]);
  const platform = await teams.create(W, 'Platform');
  if (platform === 'name-taken') throw new Error('Platform was taken');
  await teams.addMember(W, platform.id, 'person-fay');
  const general = (await teams.list(W)).find((team) => team.first);
  if (!general) throw new Error('Sprocket has no first team');
  const make = async (name: string, teamId: string) => {
    const factory = await factories.create(W, { name, teamId, personId: 'person-dana' });
    if (typeof factory === 'string') throw new Error(`${name} was not made: ${factory}`);
    return factory;
  };
  return {
    support: await make('Support', general.id),
    deploys: await make('Deploys', platform.id),
  };
}

const linear = {
  name: 'linear',
  displayName: ' Linear ',
  url: URL,
  apiKey: API_KEY,
  owner: { kind: 'workspace' } as const,
  grants: [],
};

/** Grants in one order, whatever order the store keeps them in. */
const sorted = <T extends { factoryId: string }>(grants: readonly T[]): T[] =>
  [...grants].sort((a, b) => a.factoryId.localeCompare(b.factoryId));

async function added(
  mcp: ReturnType<typeof connectionsWith>,
  input: Parameters<ReturnType<typeof connectionsWith>['add']>[1],
): Promise<McpConnectionView> {
  const answer = await mcp.add(eli(), input);
  if (answer.kind !== 'added') throw new Error(`not added: ${answer.kind}`);
  return answer.connection;
}

describe('add', () => {
  it('adds a workspace connection, seals its key for its row, and saves the tools the relay read', async () => {
    const { support } = await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });

    const answer = await mcp.add(eli(), {
      ...linear,
      grants: [{ factoryId: support.id, access: 'read' }],
    });

    expect(answer).toEqual({
      kind: 'added',
      connection: {
        connectionId: 'conn-1',
        name: 'linear',
        displayName: 'Linear',
        url: URL,
        header: 'authorization',
        scheme: 'bearer',
        auth: 'api_key',
        actsAs: null,
        serviceAccount: null,
        credentialVersion: 0,
        owner: { kind: 'workspace' },
        health: 'ok',
        reconnectReason: null,
        tools: {
          names: [
            { name: 'list_issues', readOnly: true },
            { name: 'save_comment', readOnly: false },
          ],
          checkedAt: AT,
          changed: false,
        },
        grants: [{ factoryId: support.id, access: 'read' }],
      },
    });
    expect(relay.asked).toEqual([{ url: URL, headers: { authorization: `Bearer ${API_KEY}` } }]);
    const secret = await store.secretOf(W, 'conn-1');
    if (!secret) throw new Error('no secret was kept');
    expect(secret.sealed).not.toContain(API_KEY);
    expect(secret.keyId).toBe(sealer.keyId);
    expect(sealer.open(secret.sealed, sealBinding(W, 'conn-1', 'api_token'))).toBe(API_KEY);
    expect(sealer.open(secret.sealed, sealBinding(W, 'conn-2', 'api_token'))).toBeNull();
    expect((await store.toolLists(W)).get('conn-1')?.tools).toEqual(LISTED.tools);
    expect(await store.grants(W)).toEqual([
      {
        connectionId: 'conn-1',
        factoryId: support.id,
        access: 'read',
        grantedBy: 'person-eli',
        grantedAt: AT,
      },
    ]);
    expect(JSON.stringify(answer)).not.toContain(API_KEY);
  });

  it('saves a connection whose server cannot be reached, with its health', async () => {
    await sprocket();
    const relay = fakeProbe({ kind: 'unreachable', message: 'No answer from mcp.linear.example.' });
    const mcp = connectionsWith({ probe: relay.probe });

    const unreachable = await added(mcp, linear);
    expect(unreachable).toMatchObject({ health: 'unreachable', tools: null });
    expect(await store.toolLists(W)).toEqual(new Map());

    relay.answers({ kind: 'refused', message: 'The server said 403.' });
    expect(await added(mcp, { ...linear, name: 'sentry' })).toMatchObject({ health: 'refused' });
    // A key the server does not take is no sign-in to begin again.
    relay.answers({ kind: 'unauthorized', message: 'The server said 401.' });
    expect(await added(mcp, { ...linear, name: 'github' })).toMatchObject({ health: 'refused' });
    relay.answers({ kind: 'not_mcp', message: 'The server answered HTML.' });
    expect(await added(mcp, { ...linear, name: 'notion' })).toMatchObject({ health: 'refused' });
    relay.answers({ kind: 'too_large', message: 'The server listed too many tools.' });
    expect(await added(mcp, { ...linear, name: 'jira' })).toMatchObject({
      health: 'refused',
      tools: null,
    });
    expect(reported.messages()).toEqual([]);
  });

  it('leaves a connection unchecked when no relay is configured', async () => {
    await sprocket();
    const mcp = connectionsWith();
    expect(await added(mcp, linear)).toMatchObject({ health: 'unchecked', tools: null });
    expect(await mcp.list(eli())).toMatchObject({ canManage: true, relayConfigured: false });
  });

  it('saves a connection unchecked, and says so, when the relay does not answer', async () => {
    await sprocket();
    const relay = fakeProbe({ kind: 'relay_unavailable' });
    const mcp = connectionsWith({ probe: relay.probe });
    expect(await added(mcp, linear)).toMatchObject({ health: 'unchecked', tools: null });
    relay.answers('throw');
    expect(await added(mcp, { ...linear, name: 'sentry' })).toMatchObject({ health: 'unchecked' });
    expect(reported.messages()).toHaveLength(2);
    expect(reported.text()).toContain('conn-1');
    expect(reported.text()).not.toContain(API_KEY);
    expect(reported.text()).not.toContain(URL);
  });

  it('refuses a draft that does not read, before anything is stored', async () => {
    await sprocket();
    const mcp = connectionsWith();
    const answer = await mcp.add(eli(), { ...linear, name: 'consola', url: 'http://x.example' });
    expect(answer).toMatchObject({ kind: 'invalid' });
    if (answer.kind === 'invalid') {
      expect(answer.problems.map((p) => p.field)).toEqual(['name', 'url']);
    }
    expect(await store.listMcp(W)).toEqual([]);
  });

  it('gives a factory’s own connection one grant for its factory, read unless asked write', async () => {
    const { support, deploys } = await sprocket();
    const mcp = connectionsWith();

    const own = await added(mcp, {
      ...linear,
      owner: { kind: 'factory', factoryId: support.id },
      grants: [{ factoryId: deploys.id, access: 'write' }],
    });
    expect(own).toMatchObject({
      owner: { kind: 'factory', factoryId: support.id },
      grants: [{ factoryId: support.id, access: 'read' }],
    });

    const writing = await added(mcp, {
      ...linear,
      owner: { kind: 'factory', factoryId: deploys.id },
      grants: [{ factoryId: deploys.id, access: 'write' }],
    });
    expect(writing.grants).toEqual([{ factoryId: deploys.id, access: 'write' }]);
  });

  it('keeps one grant for a factory named twice, read unless every mention says write', async () => {
    const { support, deploys } = await sprocket();
    const mcp = connectionsWith();
    const answer = await added(mcp, {
      ...linear,
      grants: [
        { factoryId: support.id, access: 'write' },
        { factoryId: deploys.id, access: 'write' },
        { factoryId: support.id, access: 'read' },
        { factoryId: deploys.id, access: 'write' },
        { factoryId: support.id, access: 'write' },
      ],
    });
    expect(sorted(answer.grants)).toEqual(
      sorted([
        { factoryId: support.id, access: 'read' },
        { factoryId: deploys.id, access: 'write' },
      ]),
    );
  });

  it('refuses a factory the admin names that does not exist', async () => {
    const { support } = await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    expect(
      await mcp.add(eli(), {
        ...linear,
        grants: [
          { factoryId: support.id, access: 'read' },
          { factoryId: 'factory-gone', access: 'read' },
        ],
      }),
    ).toEqual({ kind: 'factory-not-found' });
    expect(
      await mcp.add(eli(), { ...linear, owner: { kind: 'factory', factoryId: 'factory-gone' } }),
    ).toEqual({ kind: 'factory-not-found' });
    expect(await store.listMcp(W)).toEqual([]);
    expect(relay.asked).toEqual([]);
  });

  it('answers name-taken for a second workspace connection of the same name', async () => {
    const { support } = await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    await added(mcp, linear);
    expect(await mcp.add(eli(), linear)).toEqual({ kind: 'name-taken' });
    expect(relay.asked).toHaveLength(1);
    expect(
      await mcp.add(eli(), { ...linear, owner: { kind: 'factory', factoryId: support.id } }),
    ).toMatchObject({ kind: 'added' });
  });
});

describe('who may change connections', () => {
  it('refuses a member', async () => {
    const { support } = await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const { connectionId } = await added(mcp, linear);
    const before = await store.listMcp(W);

    expect(await mcp.add(fay(), linear)).toEqual({ kind: 'not-allowed' });
    expect(await mcp.edit(fay(), connectionId, { displayName: 'Mine' })).toEqual({
      kind: 'not-allowed',
    });
    expect(
      await mcp.setGrants(fay(), connectionId, [{ factoryId: support.id, access: 'write' }]),
    ).toEqual({ kind: 'not-allowed' });
    expect(await mcp.check(fay(), connectionId)).toEqual({ kind: 'not-allowed' });
    expect(await mcp.remove(fay(), connectionId)).toEqual({ kind: 'not-allowed' });

    expect(await store.listMcp(W)).toEqual(before);
    expect(await store.grants(W)).toEqual([]);
    expect(relay.asked).toHaveLength(1);
    expect(await mcp.list(fay())).toMatchObject({
      canManage: false,
      connections: [{ connectionId }],
    });
  });

  it('answers not-configured without CONNECTION_SECRETS_KEY', async () => {
    await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const { connectionId } = await added(mcp, linear);

    const keyless = connectionsWith({ sealer: null, probe: relay.probe });
    expect(await keyless.add(eli(), { ...linear, name: 'sentry' })).toEqual({
      kind: 'not-configured',
    });
    expect(await keyless.edit(eli(), connectionId, { apiKey: 'lin_api_new' })).toEqual({
      kind: 'not-configured',
    });
    expect(await keyless.check(eli(), connectionId)).toEqual({ kind: 'not-configured' });
    expect(relay.asked).toHaveLength(1);
    expect(await keyless.list(eli())).toMatchObject({
      canManage: true,
      relayConfigured: true,
      connections: [{ connectionId, health: 'ok' }],
    });
  });
});

describe('check', () => {
  it('reads the tools again and saves what the relay read', async () => {
    await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const { connectionId } = await added(mcp, linear);
    await store.noteLiveHash(
      W,
      connectionId,
      'hash-live',
      new Date((NOW + 60) * 1000).toISOString(),
    );
    expect((await mcp.list(eli())).connections[0]?.tools?.changed).toBe(true);

    relay.answers({ kind: 'tools', tools: [tool('get_issue', true)], toolsHash: 'hash-2' });
    const answer = await mcp.check(eli(), connectionId);
    expect(answer).toMatchObject({
      kind: 'checked',
      connection: {
        health: 'ok',
        tools: { names: [{ name: 'get_issue', readOnly: true }], changed: false },
      },
    });
    expect(relay.asked.at(-1)).toEqual({
      url: URL,
      headers: { authorization: `Bearer ${API_KEY}` },
    });
    expect(JSON.stringify(answer)).not.toContain(API_KEY);

    relay.answers({ kind: 'unreachable', message: 'No answer.' });
    expect(await mcp.check(eli(), connectionId)).toMatchObject({
      kind: 'checked',
      connection: { health: 'unreachable', tools: { names: [{ name: 'get_issue' }] } },
    });
  });

  it('marks a key it cannot open as needs_reconnect', async () => {
    await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const first = await added(mcp, linear);
    const second = await added(mcp, { ...linear, name: 'sentry' });
    const copied = await store.secretOf(W, first.connectionId);
    if (!copied) throw new Error('no secret');
    await store.updateMcp(W, second.connectionId, {
      secret: { ...copied, grantedBy: 'person-eli' },
    });

    expect(await mcp.check(eli(), second.connectionId)).toMatchObject({
      kind: 'checked',
      connection: { connectionId: second.connectionId, health: 'needs_reconnect' },
    });
    const rotated = connectionsWith({ probe: relay.probe, sealer: createBoundSealer(OTHER_KEY) });
    expect(await rotated.check(eli(), first.connectionId)).toMatchObject({
      kind: 'checked',
      connection: { connectionId: first.connectionId, health: 'needs_reconnect' },
    });
    expect(relay.asked).toHaveLength(2);
    expect(reported.messages()).toHaveLength(2);
    expect(reported.text()).not.toContain(API_KEY);
  });

  it('leaves the health as it was when the relay does not answer', async () => {
    await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const { connectionId } = await added(mcp, linear);
    relay.answers({ kind: 'relay_unavailable' });
    expect(await mcp.check(eli(), connectionId)).toEqual({ kind: 'relay-unavailable' });
    relay.answers('throw');
    expect(await mcp.check(eli(), connectionId)).toEqual({ kind: 'relay-unavailable' });
    expect(await store.findMcp(W, connectionId)).toMatchObject({ health: 'ok' });
    expect((await store.toolLists(W)).get(connectionId)?.toolsHash).toBe('hash-1');
    expect(reported.messages()).toHaveLength(2);
  });

  it('answers relay-not-configured with no relay, and not-found for another connection', async () => {
    await sprocket();
    const mcp = connectionsWith();
    const { connectionId } = await added(mcp, linear);
    expect(await mcp.check(eli(), connectionId)).toEqual({ kind: 'relay-not-configured' });
    const relay = fakeProbe();
    expect(await connectionsWith({ probe: relay.probe }).check(eli(), 'conn-9')).toEqual({
      kind: 'not-found',
    });
    expect(
      await connectionsWith({ probe: relay.probe }).check(
        callerAs('person-dana', 'owner', 'other'),
        connectionId,
      ),
    ).toEqual({ kind: 'not-found' });
  });
});

describe('edit', () => {
  it('keeps the sealed key when an edit gives none, and seals a new one for its row', async () => {
    await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const { connectionId } = await added(mcp, linear);
    const kept = await store.secretOf(W, connectionId);

    expect(
      await mcp.edit(eli(), connectionId, { displayName: ' Linear (Sprocket) ' }),
    ).toMatchObject({
      kind: 'edited',
      connection: { displayName: 'Linear (Sprocket)', health: 'ok' },
    });
    expect(await mcp.edit(eli(), connectionId, { apiKey: '' })).toMatchObject({ kind: 'edited' });
    expect(await store.secretOf(W, connectionId)).toEqual(kept);
    expect(relay.asked).toHaveLength(1);

    const answer = await mcp.edit(eli(), connectionId, {
      apiKey: 'lin_api_rotated',
      shownUrl: URL,
    });
    expect(answer).toMatchObject({ kind: 'edited', connection: { health: 'ok' } });
    const resealed = await store.secretOf(W, connectionId);
    if (!resealed) throw new Error('no secret');
    expect(sealer.open(resealed.sealed, sealBinding(W, connectionId, 'api_token'))).toBe(
      'lin_api_rotated',
    );
    expect(relay.asked.at(-1)).toEqual({
      url: URL,
      headers: { authorization: 'Bearer lin_api_rotated' },
    });
    expect(JSON.stringify(answer)).not.toContain('lin_api_rotated');
  });

  it('takes a new key, header or scheme only for the address the person was shown', async () => {
    await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const { connectionId } = await added(mcp, linear);
    // Dana moves it while Eli's form, opened at the first address, is open.
    const moved = 'https://mcp.other.example/mcp';
    expect(
      await mcp.edit(dana(), connectionId, { url: moved, apiKey: 'lin_dana', shownUrl: URL }),
    ).toMatchObject({ kind: 'edited', connection: { url: moved } });
    const asIs = async () =>
      JSON.stringify([
        await store.findMcp(W, connectionId),
        await store.secretOf(W, connectionId),
        [...(await store.toolLists(W))],
      ]);
    const before = await asIs();
    const asked = relay.asked.length;
    for (const change of [
      { apiKey: 'lin_eli' },
      { apiKey: 'lin_eli', url: URL },
      { apiKey: 'lin_eli', header: 'x-api-key', displayName: 'Mine' },
    ]) {
      expect(await mcp.edit(eli(), connectionId, { ...change, shownUrl: URL })).toEqual({
        kind: 'address-changed',
      });
      // With no word of the address it was entered for, no key is taken.
      expect(await mcp.edit(eli(), connectionId, change)).toEqual({
        kind: 'invalid',
        problems: [
          {
            field: 'apiKey',
            message: 'Say which address the connection had when you opened it.',
          },
        ],
      });
    }
    // A header or scheme has the key it holds sent again, so it is asked the same.
    for (const change of [{ header: 'x-api-key' }, { scheme: 'raw' as const }]) {
      expect(await mcp.edit(eli(), connectionId, { ...change, shownUrl: URL })).toEqual({
        kind: 'address-changed',
      });
      expect(await mcp.edit(eli(), connectionId, change)).toEqual({
        kind: 'invalid',
        problems: [
          {
            field: 'header',
            message: 'Say which address the connection had when you opened it.',
          },
        ],
      });
    }
    expect(await asIs()).toBe(before);
    expect(relay.asked).toHaveLength(asked);
    expect(
      await mcp.edit(eli(), connectionId, { apiKey: 'lin_eli', shownUrl: moved }),
    ).toMatchObject({ kind: 'edited' });
    expect(relay.asked.slice(asked)).toEqual([
      { url: moved, headers: { authorization: 'Bearer lin_eli' } },
    ]);
  });

  it('keeps a key for the address it was given for: another address needs the key again', async () => {
    await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const { connectionId } = await added(mcp, linear);
    const asIs = async () =>
      JSON.stringify([
        await store.findMcp(W, connectionId),
        await store.secretOf(W, connectionId),
        [...(await store.toolLists(W))],
      ]);
    const before = await asIs();
    const moved = 'https://mcp.other.example/mcp';
    for (const change of [
      { url: moved },
      { url: moved, apiKey: '' },
      { url: moved, header: 'x-api-key', scheme: 'raw' as const, shownUrl: URL },
      // Not the same text, so not the address the key was given for.
      { url: `${URL}/` },
    ]) {
      expect(await mcp.edit(eli(), connectionId, change)).toEqual({
        kind: 'invalid',
        problems: [
          {
            field: 'apiKey',
            message: 'Enter the key again: the key is kept for the address it was given for.',
          },
        ],
      });
      expect(await asIs()).toBe(before);
    }
    // Only the adding ever asked the server, at its own address.
    expect(relay.asked.map((each) => each.url)).toEqual([URL]);
    expect(
      await mcp.edit(eli(), connectionId, { url: moved, apiKey: 'lin_2', shownUrl: URL }),
    ).toMatchObject({
      kind: 'edited',
      connection: { url: moved, health: 'ok' },
    });
    expect(relay.asked.slice(1)).toEqual([
      { url: moved, headers: { authorization: 'Bearer lin_2' } },
    ]);
  });

  it('checks an edit that moves the address with the key that came, and drops the old server’s tools', async () => {
    await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const { connectionId } = await added(mcp, linear);

    relay.answers({ kind: 'unreachable', message: 'No answer.' });
    const moved = 'https://mcp.other.example/mcp';
    expect(
      await mcp.edit(eli(), connectionId, {
        url: moved,
        header: 'X-Api-Key',
        scheme: 'raw',
        apiKey: API_KEY,
        shownUrl: URL,
      }),
    ).toMatchObject({
      kind: 'edited',
      connection: {
        url: moved,
        header: 'x-api-key',
        scheme: 'raw',
        health: 'unreachable',
        tools: null,
      },
    });
    expect(relay.asked.at(-1)).toEqual({ url: moved, headers: { 'x-api-key': API_KEY } });

    relay.answers(LISTED);
    expect(
      await mcp.edit(eli(), connectionId, { header: 'x-linear-key', shownUrl: moved }),
    ).toMatchObject({
      connection: {
        health: 'ok',
        tools: { names: [{ name: 'list_issues' }, { name: 'save_comment' }] },
      },
    });
    relay.answers({ kind: 'refused', message: 'The server said 403.' });
    expect(
      await mcp.edit(eli(), connectionId, { scheme: 'bearer', shownUrl: moved }),
    ).toMatchObject({
      connection: {
        health: 'refused',
        tools: { names: [{ name: 'list_issues' }, { name: 'save_comment' }] },
      },
    });
  });

  it('marks an edit unchecked when no relay is configured', async () => {
    await sprocket();
    const relay = fakeProbe();
    const { connectionId } = await added(connectionsWith({ probe: relay.probe }), linear);
    const mcp = connectionsWith();
    expect(
      await mcp.edit(eli(), connectionId, {
        url: 'https://mcp.other.example/mcp',
        apiKey: API_KEY,
        shownUrl: URL,
      }),
    ).toMatchObject({ kind: 'edited', connection: { health: 'unchecked', tools: null } });
  });

  it('repairs a connection whose stored settings do not read by an edit that sets the address', async () => {
    await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const { connectionId } = await added(mcp, linear);
    await db.update(connectionRows).set({ settings: 'garbled' });

    expect(await mcp.edit(eli(), connectionId, { displayName: 'Linear' })).toMatchObject({
      kind: 'invalid',
      problems: [{ field: 'url' }],
    });
    // No address it was given for is known, so none is taken to be the one.
    expect(await mcp.edit(eli(), connectionId, { url: URL })).toMatchObject({
      kind: 'invalid',
      problems: [{ field: 'apiKey' }],
    });
    expect(await mcp.check(eli(), connectionId)).toMatchObject({
      connection: { health: 'needs_reconnect' },
    });
    expect(relay.asked).toHaveLength(1);
    // The page shows no address for it either.
    expect(
      await mcp.edit(eli(), connectionId, { url: URL, apiKey: API_KEY, shownUrl: '' }),
    ).toMatchObject({
      kind: 'edited',
      connection: { url: URL, health: 'ok' },
    });
  });

  it('refuses an edit that does not read, and one of a connection that is not there', async () => {
    await sprocket();
    const mcp = connectionsWith();
    const { connectionId } = await added(mcp, linear);
    expect(
      await mcp.edit(eli(), connectionId, {
        header: 'cookie',
        apiKey: 'two\nlines',
        shownUrl: URL,
      }),
    ).toMatchObject({ kind: 'invalid', problems: [{ field: 'header' }, { field: 'apiKey' }] });
    expect(await mcp.edit(eli(), 'conn-9', { displayName: 'x' })).toEqual({ kind: 'not-found' });
  });
});

describe('setGrants and remove', () => {
  it('replaces a workspace connection’s grants, keeping who granted those that stay', async () => {
    const { support, deploys } = await sprocket();
    const mcp = connectionsWith();
    const { connectionId } = await added(mcp, {
      ...linear,
      grants: [{ factoryId: support.id, access: 'read' }],
    });

    const answer = await mcp.setGrants(dana(), connectionId, [
      { factoryId: support.id, access: 'read' },
      { factoryId: deploys.id, access: 'write' },
    ]);
    if (answer.kind !== 'granted') throw new Error(`not granted: ${answer.kind}`);
    expect(sorted(answer.connection.grants)).toEqual(
      sorted([
        { factoryId: support.id, access: 'read' },
        { factoryId: deploys.id, access: 'write' },
      ]),
    );
    const byFactory = new Map((await store.grants(W)).map((g) => [g.factoryId, g.grantedBy]));
    expect(byFactory).toEqual(
      new Map([
        [support.id, 'person-eli'],
        [deploys.id, 'person-dana'],
      ]),
    );
    expect(await mcp.setGrants(dana(), connectionId, [])).toMatchObject({
      connection: { grants: [] },
    });
    expect(
      await mcp.setGrants(dana(), connectionId, [{ factoryId: 'factory-gone', access: 'read' }]),
    ).toEqual({ kind: 'factory-not-found' });
    expect(await mcp.setGrants(dana(), 'conn-9', [])).toEqual({ kind: 'not-found' });
  });

  it('keeps a factory’s own connection granted to its factory alone', async () => {
    const { support, deploys } = await sprocket();
    const mcp = connectionsWith();
    const { connectionId } = await added(mcp, {
      ...linear,
      owner: { kind: 'factory', factoryId: support.id },
    });
    expect(
      await mcp.setGrants(eli(), connectionId, [
        { factoryId: support.id, access: 'write' },
        { factoryId: deploys.id, access: 'write' },
      ]),
    ).toMatchObject({ connection: { grants: [{ factoryId: support.id, access: 'write' }] } });
    expect(await mcp.setGrants(eli(), connectionId, [])).toMatchObject({
      connection: { grants: [{ factoryId: support.id, access: 'read' }] },
    });
  });

  it('removes a connection, and answers not-found once it is gone', async () => {
    await sprocket();
    const mcp = connectionsWith();
    const { connectionId } = await added(mcp, linear);
    expect(await mcp.remove(eli(), connectionId)).toEqual({ kind: 'removed' });
    expect(await mcp.remove(eli(), connectionId)).toEqual({ kind: 'not-found' });
    expect(await store.listMcp(W)).toEqual([]);
  });
});

describe('list', () => {
  it('hides other teams’ factories from a member’s list', async () => {
    const { support, deploys } = await sprocket();
    const mcp = connectionsWith();
    const shared = await added(mcp, {
      ...linear,
      grants: [
        { factoryId: support.id, access: 'read' },
        { factoryId: deploys.id, access: 'write' },
      ],
    });
    const supportOwn = await added(mcp, {
      ...linear,
      name: 'sentry',
      owner: { kind: 'factory', factoryId: support.id },
    });
    const deploysOwn = await added(mcp, {
      ...linear,
      name: 'pagerduty',
      owner: { kind: 'factory', factoryId: deploys.id },
    });

    const seenBy = async (caller: ReturnType<typeof gus>) =>
      (await mcp.list(caller)).connections.map((c) => ({
        id: c.connectionId,
        grants: sorted(c.grants).map((g) => g.factoryId),
      }));

    expect(await seenBy(gus())).toEqual([
      { id: shared.connectionId, grants: [support.id] },
      { id: supportOwn.connectionId, grants: [support.id] },
    ]);
    const everything = [
      { id: shared.connectionId, grants: [support.id, deploys.id].sort() },
      { id: supportOwn.connectionId, grants: [support.id] },
      { id: deploysOwn.connectionId, grants: [deploys.id] },
    ];
    expect(await seenBy(fay())).toEqual(everything);
    expect(await seenBy(dana())).toEqual(everything);
    expect((await mcp.list(gus())).canManage).toBe(false);
    expect((await mcp.list(eli())).canManage).toBe(true);
  });
});

const agentFile = (name: string, front: string): FactoryFile => ({
  path: `agents/${name}/agent.md`,
  content: `---\n${front}\n---\n# ${name}\n\nDo the work.\n`,
});
const TEAM: FactoryFile[] = [
  agentFile('orchestrator', 'agentType: ORCHESTRATOR\nmcpServers:\n  - linear'),
  agentFile('reviewer', 'mcpServers:\n  - linear: [save_comment]\n  - sentry'),
  agentFile('quiet', 'description: Names no server.'),
];

async function withFiles(factory: Factory, files: FactoryFile[]): Promise<void> {
  const saved = await factories.save(W, factory.id, {
    baseVersion: factory.latestVersion,
    files,
    personId: 'person-dana',
  });
  if (saved.kind !== 'saved') throw new Error(`not saved: ${saved.kind}`);
}

describe('forFactory', () => {
  it('gives the factory page each agent’s servers and problems', async () => {
    const { support, deploys } = await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    const shared = await added(mcp, {
      ...linear,
      grants: [{ factoryId: support.id, access: 'read' }],
    });
    await added(mcp, {
      ...linear,
      name: 'sentry',
      grants: [{ factoryId: deploys.id, access: 'read' }],
    });
    await withFiles(support, TEAM);

    const answer = await mcp.forFactory(gus(), support.id);
    if (answer.kind !== 'found') throw new Error(`not found: ${answer.kind}`);
    expect(answer.view.canManage).toBe(false);
    expect(answer.view.connections).toEqual([{ ...shared, access: 'read', shadowed: false }]);
    const codes = (agent: string) =>
      answer.view.agents.find((a) => a.agent === agent)?.problems.map((p) => [p.server, p.code]);
    expect(answer.view.agents.map((a) => [a.agent, a.servers])).toEqual([
      [
        'orchestrator',
        [{ name: 'linear', connectionId: shared.connectionId, tools: ['list_issues'] }],
      ],
      ['quiet', []],
      [
        'reviewer',
        [
          { name: 'linear', connectionId: null, tools: [] },
          { name: 'sentry', connectionId: null, tools: [] },
        ],
      ],
    ]);
    expect(codes('orchestrator')).toEqual([]);
    expect(codes('reviewer')).toEqual([
      ['linear', 'write_needs_grant'],
      ['sentry', 'not_connected'],
    ]);
    expect(codes('quiet')).toEqual([]);
  });

  it('marks a workspace connection the factory’s own of the same name shadows, and resolves the own one', async () => {
    const { support } = await sprocket();
    const mcp = connectionsWith({ probe: fakeProbe().probe });
    const own = await added(mcp, {
      ...linear,
      owner: { kind: 'factory', factoryId: support.id },
    });
    const shared = await added(mcp, {
      ...linear,
      grants: [{ factoryId: support.id, access: 'write' }],
    });
    await withFiles(support, [agentFile('orchestrator', 'mcpServers:\n  - linear')]);

    const answer = await mcp.forFactory(gus(), support.id);
    if (answer.kind !== 'found') throw new Error(`not found: ${answer.kind}`);
    const flags = answer.view.connections.map((c) => [c.connectionId, c.shadowed]);
    expect(flags).toHaveLength(2);
    expect(flags).toContainEqual([own.connectionId, false]);
    expect(flags).toContainEqual([shared.connectionId, true]);
    expect(answer.view.agents[0]?.servers).toEqual([
      { name: 'linear', connectionId: own.connectionId, tools: ['list_issues'] },
    ]);
  });

  it('gives no agents for a factory with no team, and not-found for one the caller cannot see', async () => {
    const { support, deploys } = await sprocket();
    const mcp = connectionsWith();
    expect(await mcp.forFactory(eli(), support.id)).toEqual({
      kind: 'found',
      view: { canManage: true, connections: [], agents: [] },
    });
    await withFiles(deploys, TEAM);
    expect(await mcp.forFactory(gus(), deploys.id)).toEqual({ kind: 'not-found' });
    expect(await mcp.forFactory(eli(), 'factory-gone')).toEqual({ kind: 'not-found' });
    expect(await mcp.forFactory(fay(), deploys.id)).toMatchObject({ kind: 'found' });
  });
});

describe('serversForRun', () => {
  it('resolves each agent’s servers for a run, the factory’s own first, and names each problem', async () => {
    const { support } = await sprocket();
    const relay = fakeProbe();
    const mcp = connectionsWith({ probe: relay.probe });
    await added(mcp, { ...linear, grants: [{ factoryId: support.id, access: 'read' }] });
    const own = await added(mcp, { ...linear, owner: { kind: 'factory', factoryId: support.id } });
    const { team } = parseAgentTeam(TEAM);

    const { resolved, problems } = await mcp.serversForRun(W, support.id, team);
    expect(resolved).toEqual(
      new Map([
        [
          'orchestrator',
          [{ name: 'linear', connectionId: own.connectionId, tools: ['list_issues'], bare: true }],
        ],
        ['reviewer', []],
      ]),
    );
    // A server that resolves is no problem: only the reviewer's are.
    expect([...problems.keys()]).toEqual(['reviewer']);
    expect(problems.get('reviewer')?.map((p) => p.code)).toEqual([
      'write_needs_grant',
      'not_connected',
    ]);
  });

  it('gives empty maps for a team that names no server', async () => {
    const { support } = await sprocket();
    const team: AgentTeam = parseAgentTeam([agentFile('quiet', 'description: Quiet.')]).team;
    expect(await connectionsWith().serversForRun(W, support.id, team)).toEqual({
      resolved: new Map(),
      problems: new Map(),
    });
  });
});
