import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionStore } from '../../application/connectionPorts.js';
import type { Factory } from '../../domain/factory.js';
import type { Grant, McpTool, StoredConnection } from '../../domain/mcpConnections.js';
import type { Sealed } from '../../domain/slack.js';
import { createConnectionStore } from './connections.js';
import {
  connectionGrants,
  connectionSecrets,
  connectionTools,
  connections,
  mcpCalls,
} from './connectionTables.js';
import type { Database } from './database.js';
import { openTestDatabase } from './database.test-helpers.js';
import { createFactoryStore } from './factories.js';
import { factories } from './tables.js';
import { createTeamStore, openWorkspace } from './teams.js';
import { factoryMaking } from '../../domain/factory.test-helpers.js';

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
  const made = await createFactoryStore(db).create(
    workspaceId,
    factoryMaking(name, first.id, 'person-dana'),
  );
  if (typeof made === 'string') throw new Error(`not made: ${made}`);
  return made;
}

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
  settings: { url: 'https://mcp.sprocket.example/mcp', header: 'authorization', scheme: 'bearer' },
  health: 'unchecked',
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
      secret: secret(),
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
      secret: secret(),
      grants: [grant('c1', 'no-such-factory')],
    };
    await expect(store.insertMcp(row)).rejects.toThrow();
    expect(await store.listMcp(W)).toEqual([]);
    expect(await db.select().from(connectionSecrets)).toEqual([]);
  });

  it('refuses a second workspace connection of the same name', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: secret(), grants: [] });
    expect(
      await store.insertMcp({
        connection: connection('c2', 'slack'),
        secret: secret(),
        grants: [],
      }),
    ).toBe('name_taken');
    expect(await store.listMcp(W)).toHaveLength(1);
  });

  it('lets a factory own a connection named like a workspace one, once', async () => {
    const f = await factoryOf(W, 'Support');
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: secret(), grants: [] });
    const own = (id: string) => ({
      connection: connection(id, 'slack', f.id),
      secret: secret(),
      grants: [grant(id, f.id, 'write')],
    });
    expect(await store.insertMcp(own('c2'))).toBe('inserted');
    expect(await store.insertMcp(own('c3'))).toBe('name_taken');
  });

  it('removes a connection with its secret, grants, tools and calls', async () => {
    const f = await factoryOf(W, 'Support');
    await store.insertMcp({
      connection: connection('c1', 'slack'),
      secret: secret(),
      grants: [grant('c1', f.id)],
    });
    await store.insertMcp({
      connection: connection('c2', 'linear'),
      secret: secret(),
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
    expect(await store.remove(W, 'c1')).toBe('removed');
    expect(await store.remove(W, 'c1')).toBe('not_found');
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
      secret: secret(),
      grants: [grant('c1', f.id)],
    });
    await store.insertMcp({
      connection: connection('c2', 'linear', f.id),
      secret: secret(),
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
      secret: secret(),
      grants: [grant('c1', a.id)],
    });
    expect(await store.replaceGrants(W, 'c1', [grant('c1', b.id, 'write')])).toBe('replaced');
    expect(await store.grants(W)).toEqual([grant('c1', b.id, 'write')]);
    expect(await store.replaceGrants(W, 'missing', [])).toBe('not_found');
  });

  it('updates the name, settings and secret', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: secret(), grants: [] });
    const settings = {
      url: 'https://other.sprocket.example/mcp',
      header: 'x-api-key',
      scheme: 'raw' as const,
    };
    expect(
      await store.updateMcp(W, 'c1', { displayName: 'Renamed', settings, secret: secret('two') }),
    ).toBe('updated');
    expect(await store.findMcp(W, 'c1')).toMatchObject({ displayName: 'Renamed', settings });
    expect(await store.secretOf(W, 'c1')).toEqual(secret('two'));
    expect(await store.updateMcp(W, 'c1', {})).toBe('updated');
    expect(await store.updateMcp(W, 'nope', { displayName: 'x' })).toBe('not_found');
  });

  it('notes a live hash only when its call started after the Check and the live note kept', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: secret(), grants: [] });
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
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: secret(), grants: [] });
    await store.insertMcp({ connection: connection('c2', 'linear'), secret: secret(), grants: [] });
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
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: secret(), grants: [] });
    await store.insertMcp({ connection: connection('c2', 'linear'), secret: secret(), grants: [] });
    for (const id of ['c1', 'c2']) {
      await store.saveTools(W, id, {
        tools: [tool('a')],
        toolsHash: 'h',
        readAt: '2026-11-29T11:00:00.000Z',
      });
    }
    await store.forgetTools(W, 'c1');
    await store.forgetTools('other', 'c2');
    expect([...(await store.toolLists(W)).keys()]).toEqual(['c2']);
    await store.forgetTools(W, 'missing');
  });

  it('leaves out a tool list that does not parse', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: secret(), grants: [] });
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
        secret: secret(),
        grants: [grant('c1', f.id), grant('c1', f.id)],
      }),
    ).rejects.toThrow();
    expect(await store.listMcp(W)).toEqual([]);
    await store.insertMcp({ connection: connection('c2', 'linear'), secret: secret(), grants: [] });
    await expect(
      store.insertMcp({ connection: connection('c2', 'other'), secret: secret(), grants: [] }),
    ).rejects.toThrow();
  });

  it('keeps a connection with unreadable settings visible, and removable', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: secret(), grants: [] });
    await db.update(connections).set({ settings: 'garbled', health: 'ok' });
    const expected = {
      settings: { url: '', header: 'authorization', scheme: 'bearer' },
      health: 'needs_reconnect',
    };
    expect(await store.listMcp(W)).toEqual([expect.objectContaining(expected)]);
    expect(await store.findMcp(W, 'c1')).toEqual(expect.objectContaining(expected));
    expect(await store.remove(W, 'c1')).toBe('removed');
    expect(await store.listMcp(W)).toEqual([]);
  });

  it('records calls in one write, a tool or none, and none for a connection that is gone', async () => {
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: secret(), grants: [] });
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
    await store.insertMcp({ connection: connection('c1', 'slack'), secret: secret(), grants: [] });
    expect(await store.remove('other', 'c1')).toBe('not_found');
    expect(await store.listMcp('other')).toEqual([]);
    expect(await db.select().from(connections)).toHaveLength(1);
  });
});
