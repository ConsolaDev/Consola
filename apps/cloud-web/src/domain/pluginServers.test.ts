import { describe, expect, it } from 'vitest';
import type { McpConnection } from './mcpConnections';
import type { McpRow } from './plugins';
import {
  connectionOf,
  pluginServerState,
  serverKey,
  serverStart,
  sharedWith,
} from './pluginServers';

const row = (over: Partial<McpRow> = {}): McpRow => ({
  installId: 'i-1',
  plugin: 'Tracker',
  marketplace: 'Sprocket',
  name: 'tracker',
  transport: 'http',
  url: 'https://mcp.sprocket.example/mcp',
  headers: {},
  args: [],
  needs: [],
  connectable: true,
  ...over,
});

const connection = (over: Partial<McpConnection> = {}): McpConnection => ({
  connectionId: 'c-1',
  name: 'tracker',
  displayName: 'Tracker',
  url: 'https://mcp.sprocket.example/mcp',
  header: 'authorization',
  scheme: 'bearer',
  auth: 'api_key',
  actsAs: null,
  owner: { kind: 'workspace' },
  health: 'ok',
  reconnectReason: null,
  tools: null,
  grants: [],
  ...over,
});

const REGIONAL = 'https://api.${SPROCKET_REGION}.sprocket.example/mcp';

describe('a server that is connected', () => {
  it('is found by its address, whatever its name, with or without a slash', () => {
    const held = connection({ name: 'other', url: 'https://mcp.sprocket.example/mcp/' });
    expect(connectionOf(row(), [held])).toBe(held);
    expect(connectionOf(row({ url: 'https://MCP.sprocket.example/mcp' }), [held])).toBe(held);
    expect(connectionOf(row({ url: 'https://mcp.sprocket.example/other' }), [held])).toBeNull();
    expect(connectionOf(row({ url: undefined }), [held])).toBeNull();
    expect(connectionOf(row(), null)).toBeNull();
  });

  it('is found by its address with the defaults filled in', () => {
    const held = connection({ url: 'https://api.eu.sprocket.example/mcp' });
    expect(
      connectionOf(row({ url: 'https://api.${REGION:-eu}.sprocket.example/mcp' }), [held]),
    ).toBe(held);
  });

  it('is found by its name too when its address has a part to fill in', () => {
    const filled = connection({ url: 'https://api.eu2.sprocket.example/mcp' });
    expect(connectionOf(row({ url: REGIONAL }), [filled])).toBe(filled);
    expect(connectionOf(row({ url: REGIONAL }), [{ ...filled, name: 'other' }])).toBeNull();
    const elsewhere = connection({ url: 'https://api.eu2.example.test/mcp' });
    expect(connectionOf(row({ url: REGIONAL }), [elsewhere])).toBeNull();
    // A filled-in part is one part: it never swallows a path.
    const deeper = connection({ url: 'https://api.a/b.sprocket.example/mcp' });
    expect(connectionOf(row({ url: REGIONAL }), [deeper])).toBeNull();
    // Nothing fixed at its start says nothing about where it is.
    expect(connectionOf(row({ url: '${SERVER_URL}' }), [filled])).toBeNull();
  });
});

describe('where a plugin’s server stands', () => {
  it('is connected, to connect, or why it cannot be', () => {
    const held = connection();
    expect(pluginServerState(row(), [held])).toEqual({ kind: 'connected', connection: held });
    expect(pluginServerState(row(), [])).toEqual({ kind: 'connectable' });
    expect(pluginServerState(row({ url: REGIONAL }), [])).toEqual({ kind: 'connectable' });
    const off = { connectable: false } as const;
    expect(pluginServerState(row({ ...off, url: '${SERVER_URL}/mcp' }), [])).toEqual({
      kind: 'connectable',
    });
    expect(pluginServerState(row({ ...off, transport: 'sse' }), [])).toEqual({ kind: 'sse' });
    expect(pluginServerState(row({ ...off, transport: 'stdio', url: undefined }), [])).toEqual({
      kind: 'stdio',
    });
    expect(pluginServerState(row({ ...off, transport: 'incomplete', url: undefined }), [])).toEqual(
      { kind: 'incomplete' },
    );
    expect(
      pluginServerState(row({ ...off, url: 'http://mcp.sprocket.example/mcp' }), null),
    ).toEqual({ kind: 'address' });
  });
});

describe('plugins that name one address', () => {
  it('are named to each other, each once, and share one connection', () => {
    const wiki = row({ installId: 'i-2', plugin: 'Wiki', name: 'wiki' });
    const again = row({ installId: 'i-2', plugin: 'Wiki', name: 'wiki-2' });
    const apart = row({ installId: 'i-3', plugin: 'Boards', url: 'https://b.sprocket.example' });
    const rows = [row(), wiki, again, apart];
    expect(sharedWith(row(), rows)).toEqual(['Wiki']);
    expect(sharedWith(wiki, rows)).toEqual(['Tracker']);
    expect(sharedWith(apart, rows)).toEqual([]);
    expect(sharedWith(row({ url: undefined }), rows)).toEqual([]);
    // Once one is connected, both are.
    const held = connection({ name: 'tracker' });
    for (const each of [row(), wiki]) {
      expect(pluginServerState(each, [held]).kind).toBe('connected');
    }
  });

  it('are told apart from a plugin’s own second server', () => {
    expect(sharedWith(row(), [row(), row({ name: 'tracker-2' })])).toEqual([]);
  });
});

describe('where a server’s key goes', () => {
  it('is the one header the plugin writes with a placeholder', () => {
    expect(serverKey(row({ headers: { Authorization: 'Bearer ${TRACKER_TOKEN}' } }))).toEqual({
      kind: 'header',
      header: 'authorization',
      scheme: 'bearer',
      name: 'TRACKER_TOKEN',
      written: null,
    });
    expect(serverKey(row({ headers: { 'X-Api-Key': '${KEY}', 'X-Team': 'sprocket' } }))).toEqual({
      kind: 'header',
      header: 'x-api-key',
      scheme: 'raw',
      name: 'KEY',
      written: null,
    });
  });

  it('is shown as written when it is written another way', () => {
    expect(serverKey(row({ headers: { Authorization: 'Token token=${KEY}' } }))).toMatchObject({
      scheme: 'raw',
      written: 'Token token=${KEY}',
    });
  });

  it('is unsaid with no header, and in many when the plugin writes several', () => {
    expect(serverKey(row())).toEqual({ kind: 'unsaid' });
    expect(serverKey(row({ headers: { 'X-Team': 'sprocket' } }))).toEqual({ kind: 'unsaid' });
    expect(serverKey(row({ headers: { 'X-Api': '${A}', 'X-App': '${B}' } }))).toEqual({
      kind: 'many',
      headers: ['X-Api', 'X-App'],
    });
  });
});

describe('what the MCP dialog starts with', () => {
  it('is the server’s name and its address as written', () => {
    expect(serverStart(row({ name: 'Sprocket Tracker', url: REGIONAL }))).toEqual({
      displayName: 'Sprocket Tracker',
      name: 'sprocket-tracker',
      url: REGIONAL,
      header: '',
      scheme: 'bearer',
    });
    expect(
      serverStart(row({ url: 'https://api.${REGION:-eu}.sprocket.example/${TEAM}' })).url,
    ).toBe('https://api.eu.sprocket.example/${TEAM}');
  });

  it('is the header and scheme the plugin says, blank for the API’s own', () => {
    const start = (headers: Record<string, string>) => {
      const { header, scheme } = serverStart(row({ headers }));
      return { header, scheme };
    };
    expect(start({ Authorization: 'Bearer ${X}' })).toEqual({ header: '', scheme: 'bearer' });
    expect(start({ Authorization: '${X}' })).toEqual({ header: 'authorization', scheme: 'raw' });
    expect(start({ 'X-Api-Key': '${X}' })).toEqual({ header: 'x-api-key', scheme: 'raw' });
    expect(start({ 'X-Api-Key': 'Bearer ${X}' })).toEqual({
      header: 'x-api-key',
      scheme: 'bearer',
    });
    expect(start({})).toEqual({ header: '', scheme: 'bearer' });
    expect(start({ 'X-A': '${A}', 'X-B': '${B}' })).toEqual({ header: '', scheme: 'bearer' });
  });

  it('never holds a key', () => {
    const start = serverStart(row({ headers: { Authorization: 'Bearer ${X:-sk-sprocket}' } }));
    expect(JSON.stringify(start)).not.toContain('sk-sprocket');
    expect(start).not.toHaveProperty('apiKey');
  });
});
