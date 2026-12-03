import type { AgentServer, TeamAgent } from '@consola/factory-spec';
import { describe, expect, it } from 'vitest';
import type {
  AvailableConnection,
  Grant,
  McpDraft,
  McpTool,
  StoredConnection,
  ToolList,
} from './mcpConnections.js';
import {
  agentServerProblems,
  availableToFactory,
  credentialHeaders,
  mcpDraftProblems,
  resolveAgentServers,
  sealBinding,
  settingsOf,
} from './mcpConnections.js';

const draft: McpDraft = {
  name: 'linear',
  displayName: 'Linear',
  url: 'https://mcp.example.com/mcp',
  apiKey: 'k',
};
const strict = { loopback: false };

const tool = (name: string, readOnly: boolean): McpTool => ({ name, inputSchema: {}, readOnly });
const list = (...tools: McpTool[]): ToolList => ({
  tools,
  toolsHash: 'h',
  readAt: '2026-11-29T00:00:00Z',
  liveHash: null,
});
const stored = (
  connectionId: string,
  name: string,
  factoryId: string | null,
): StoredConnection => ({
  workspaceId: 'w1',
  connectionId,
  factoryId,
  name,
  displayName: name,
  settings: settingsOf({ ...draft, name }),
  health: 'ok',
  reconnectReason: null,
  credentialVersion: 0,
  connectedBy: 'u1',
  connectedAt: '2026-11-29T00:00:00Z',
});
const grant = (connectionId: string, factoryId: string, access: 'read' | 'write'): Grant => ({
  connectionId,
  factoryId,
  access,
  grantedBy: 'u1',
  grantedAt: '2026-11-29T00:00:00Z',
});
const avail = (
  name: string,
  access: 'read' | 'write',
  tools: ToolList | null,
  ownedByFactory = true,
): AvailableConnection => ({
  connectionId: `c-${name}`,
  name,
  ownedByFactory,
  access,
  tools,
  needsReconnect: false,
});

describe('mcpDraftProblems', () => {
  it('accepts a good draft', () => {
    expect(mcpDraftProblems(draft, strict)).toEqual([]);
  });

  it('refuses an address that is not https', () =>
    expect(
      mcpDraftProblems({ ...draft, url: 'http://mcp.example.com/mcp' }, strict),
    ).toContainEqual({ field: 'url', message: expect.stringMatching(/https/) }));

  it('takes http to loopback only when the deployment allows it', () => {
    const local = { ...draft, url: 'http://127.0.0.1:4100/mcp' };
    expect(mcpDraftProblems(local, { loopback: false }).map((p) => p.field)).toContain('url');
    expect(mcpDraftProblems(local, { loopback: true })).toEqual([]);
    const remote = { ...draft, url: 'http://mcp.example.com/mcp' };
    expect(mcpDraftProblems(remote, { loopback: true }).map((p) => p.field)).toContain('url');
  });

  it('refuses an address with a user, an IP literal, or over 2048 characters', () => {
    for (const url of [
      'https://me:pw@mcp.example.com/mcp',
      'https://10.0.0.5/mcp',
      'https://[::1]/mcp',
      `https://mcp.example.com/${'a'.repeat(2048)}`,
      'not a url',
    ]) {
      expect(mcpDraftProblems({ ...draft, url }, strict).map((p) => p.field)).toContain('url');
    }
  });

  it('refuses a header Consola sets itself', () => {
    for (const header of [
      'host',
      'Content-Length',
      'cookie',
      'connection',
      'transfer-encoding',
      'mcp-session-id',
      'mcp-protocol-version',
      'proxy-authorization',
      'bad header',
      // The relay sets these on the requests it sends: a credential named so never reaches it.
      'content-type',
      'Accept',
      'last-event-id',
    ]) {
      expect(mcpDraftProblems({ ...draft, header }, strict).map((p) => p.field)).toContain(
        'header',
      );
    }
    expect(mcpDraftProblems({ ...draft, header: 'X-Api-Key' }, strict)).toEqual([]);
  });

  it('refuses a key with a line break, or over 4096 characters', () => {
    for (const apiKey of ['a\nb', 'a\rb', 'x'.repeat(4097), '']) {
      expect(mcpDraftProblems({ ...draft, apiKey }, strict).map((p) => p.field)).toContain(
        'apiKey',
      );
    }
  });

  it('refuses a key the relay could not send: anything but visible ASCII, space and tab', () => {
    for (const apiKey of [
      'lin_api_\u00a0sprocket',
      'lin_api_\u200bsprocket',
      'lin_api_sprocket\u00e9',
      'lin_api_\u0000sprocket',
      'lin_api_\u001bsprocket',
      'lin_api_\u007fsprocket',
    ]) {
      expect(mcpDraftProblems({ ...draft, apiKey }, strict)).toEqual([
        {
          field: 'apiKey',
          message:
            'A key holds letters, digits, symbols and spaces only: remove the character you pasted with it.',
        },
      ]);
    }
    for (const apiKey of ['lin_api_sprocket~!@#$%^&*()', 'sprocket key\twith tab and space']) {
      expect(mcpDraftProblems({ ...draft, apiKey }, strict)).toEqual([]);
    }
  });

  it('refuses a bad name and an empty or long display name', () => {
    expect(mcpDraftProblems({ ...draft, name: 'Linear!' }, strict).map((p) => p.field)).toContain(
      'name',
    );
    for (const name of ['consola', 't3-code', 't3-code-direct', 'consola-tools', 't3code']) {
      expect(mcpDraftProblems({ ...draft, name }, strict)).toContainEqual({
        field: 'name',
        message: `\`${name}\` is Consola's own tools; name this server something else.`,
      });
    }
    expect(mcpDraftProblems({ ...draft, displayName: ' ' }, strict).map((p) => p.field)).toContain(
      'displayName',
    );
    expect(
      mcpDraftProblems({ ...draft, displayName: 'x'.repeat(101) }, strict)
        .map((p) => p.message)
        .join(),
    ).toMatch(/100/);
  });
});

describe('settingsOf and credentialHeaders', () => {
  it('sends a bearer key in Authorization by default', () => {
    expect(settingsOf(draft)).toEqual({
      url: draft.url,
      header: 'authorization',
      scheme: 'bearer',
      auth: 'api_key',
      oauth: null,
      serviceAccount: null,
    });
    expect(credentialHeaders(settingsOf(draft), 'k')).toEqual({ authorization: 'Bearer k' });
  });

  it('sends a raw key in the named header, lowercased', () => {
    const s = settingsOf({ ...draft, header: 'X-Api-Key', scheme: 'raw' });
    expect(s.header).toBe('x-api-key');
    expect(credentialHeaders(s, 'k')).toEqual({ 'x-api-key': 'k' });
  });
});

describe('sealBinding', () => {
  it('joins the workspace, the connection and the purpose', () => {
    expect(sealBinding('w1', 'c1', 'api_token')).toBe('w1|c1|api_token');
  });
});

describe('availableToFactory', () => {
  const lists = new Map([['c1', list(tool('a', true))]]);

  it('offers a workspace connection only to the factories it is granted to', () => {
    const conns = [stored('c1', 'linear', null)];
    const grants = [grant('c1', 'f1', 'read')];
    expect(availableToFactory('f1', conns, grants, lists)).toEqual([
      {
        connectionId: 'c1',
        name: 'linear',
        ownedByFactory: false,
        access: 'read',
        tools: lists.get('c1'),
        needsReconnect: false,
      },
    ]);
    expect(availableToFactory('f2', conns, grants, lists)).toEqual([]);
  });

  it('offers a factory its own connection through its grant, with null tools when unread', () => {
    const conns = [stored('c2', 'slack', 'f1')];
    const got = availableToFactory('f1', conns, [grant('c2', 'f1', 'write')], lists);
    expect(got).toEqual([
      {
        connectionId: 'c2',
        name: 'slack',
        ownedByFactory: true,
        access: 'write',
        tools: null,
        needsReconnect: false,
      },
    ]);
  });

  it('says which need reconnecting, whatever else their health is not', () => {
    const grants = [grant('c1', 'f1', 'read')];
    const needing = (health: StoredConnection['health']) =>
      availableToFactory('f1', [{ ...stored('c1', 'linear', null), health }], grants, lists)[0]
        ?.needsReconnect;
    expect(needing('needs_reconnect')).toBe(true);
    expect(needing('unreachable')).toBe(false);
  });

  it('never offers a connection another factory owns, even with a stray grant', () => {
    const conns = [stored('c3', 'slack', 'f2')];
    expect(availableToFactory('f1', conns, [grant('c3', 'f1', 'read')], lists)).toEqual([]);
  });
});

describe('resolveAgentServers', () => {
  const linear = list(tool('get_issue', true), tool('save_comment', false));

  it('prefers the factory’s own connection to a workspace one of the same name', () => {
    const own = { ...avail('linear', 'read', linear, true), connectionId: 'own' };
    const shared = { ...avail('linear', 'read', linear, false), connectionId: 'shared' };
    const out = resolveAgentServers([{ name: 'linear' }], [shared, own]);
    expect(out.resolved.map((r) => r.connectionId)).toEqual(['own']);
  });

  it('gives a bare name the read-only tools of the checked list', () => {
    const out = resolveAgentServers([{ name: 'linear' }], [avail('linear', 'read', linear)]);
    expect(out).toEqual({
      resolved: [{ name: 'linear', connectionId: 'c-linear', tools: ['get_issue'], bare: true }],
      problems: [],
    });
  });

  it('resolves named tools, writes included on a write grant', () => {
    const out = resolveAgentServers(
      [{ name: 'linear', tools: ['get_issue', 'save_comment'] }],
      [avail('linear', 'write', linear)],
    );
    expect(out.resolved[0]?.tools).toEqual(['get_issue', 'save_comment']);
    expect(out.resolved[0]?.bare).toBe(false);
    expect(out.problems).toEqual([]);
  });

  it('reports a named tool the checked list does not have', () => {
    const out = resolveAgentServers(
      [{ name: 'linear', tools: ['nope'] }],
      [avail('linear', 'read', linear)],
    );
    expect(out.resolved).toEqual([]);
    expect(out.problems).toEqual([
      {
        server: 'linear',
        code: 'unknown_tool',
        message: '`linear` does not list `nope`. Check the connection if the server added it.',
      },
    ]);
  });

  it('reports a named write tool on a read grant', () => {
    const out = resolveAgentServers(
      [{ name: 'linear', tools: ['save_comment'] }],
      [avail('linear', 'read', linear)],
    );
    expect(out.problems).toEqual([
      {
        server: 'linear',
        code: 'write_needs_grant',
        message:
          '`save_comment` changes things in `linear`, and this factory may only read it: grant it Read and write, or remove the tool.',
      },
    ]);
  });

  it('reports a connection whose tools were never read', () => {
    const out = resolveAgentServers([{ name: 'linear' }], [avail('linear', 'read', null)]);
    expect(out.problems).toEqual([
      {
        server: 'linear',
        code: 'tools_unread',
        message: "`linear`'s tools have not been read yet: press Check on it in Customize › MCPs.",
      },
    ]);
  });

  it('reports a bare name whose server has no read-only tools', () => {
    const out = resolveAgentServers(
      [{ name: 'linear' }],
      [avail('linear', 'read', list(tool('save_comment', false)))],
    );
    expect(out.problems).toEqual([
      {
        server: 'linear',
        code: 'no_read_only_tools',
        message: '`linear` has no read-only tools: name the tools this agent may use.',
      },
    ]);
  });

  it('reports a name with no connection', () => {
    const out = resolveAgentServers([{ name: 'linear' }], []);
    expect(out.problems).toEqual([
      {
        server: 'linear',
        code: 'not_connected',
        message:
          "`linear` is not connected for this factory: connect it, or grant the workspace's, in Customize › MCPs.",
      },
    ]);
  });

  it('gives an agent nothing of a connection that needs reconnecting, its own included', () => {
    const own = { ...avail('linear', 'write', linear), needsReconnect: true };
    const shared = { ...avail('linear', 'write', linear, false), connectionId: 'shared' };
    const out = resolveAgentServers([{ name: 'linear', tools: ['get_issue'] }], [own, shared]);
    // Never the workspace's in its place: the factory's own is the one it names.
    expect(out.resolved).toEqual([]);
    expect(out.problems).toEqual([
      {
        server: 'linear',
        code: 'needs_reconnect',
        message:
          '`linear` needs reconnecting: an owner or admin reconnects it in Customize › MCPs.',
      },
    ]);
  });

  it('reports every problem and resolves only the clean servers', () => {
    const servers: AgentServer[] = [{ name: 'linear', tools: ['x', 'y'] }, { name: 'slack' }];
    const out = resolveAgentServers(servers, [
      avail('linear', 'read', linear),
      avail('slack', 'read', list(tool('r', true))),
    ]);
    expect(out.problems.map((p) => p.code)).toEqual(['unknown_tool', 'unknown_tool']);
    expect(out.resolved.map((r) => r.name)).toEqual(['slack']);
  });
});

describe('agentServerProblems', () => {
  const agent = (mcpServers?: AgentServer[]): TeamAgent => ({ mcpServers }) as unknown as TeamAgent;

  it('has none for an agent with no servers', () => {
    expect(agentServerProblems(agent(), [])).toEqual([]);
    expect(agentServerProblems(agent([]), [])).toEqual([]);
  });

  it('has none for an agent whose servers resolve: cloud runs reach them', () => {
    expect(
      agentServerProblems(agent([{ name: 'linear' }]), [
        avail('linear', 'read', list(tool('get_issue', true))),
      ]),
    ).toEqual([]);
  });

  it('names a server that does not resolve, and nothing else', () => {
    expect(agentServerProblems(agent([{ name: 'linear' }]), []).map((p) => p.code)).toEqual([
      'not_connected',
    ]);
  });
});
