import { ThreadId } from '@consola/conversation';
import { MCP_APP_MIME_TYPE } from '@consola/conversation/mcpApp';
import * as Effect from 'effect/Effect';
import * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import { describe, expect, it } from 'vite-plus/test';
import { ARTIFACT_APP_URI, CHANGES_APP_URI, CONSOLA_APP_TOOLS } from '../core/consolaApps.ts';
import { toolValue } from '../core/mcpProtocol.ts';
import { consolaToolServer } from '../runtime/consolaMcp.ts';
import type { McpToolServer } from '../runtime/consolaMcp.ts';
import { MCP_IN_FLIGHT_PER_THREAD, MCP_PATH, serveMcp } from './mcpHttp.ts';

const TOKEN = 'a-token-for-the-sprocket-orchestrator';
const ORCHESTRATOR = ThreadId.make('session-sprocket-run');
const CHILD = 'session-sprocket-run-review-1';
const HOST = '127.0.0.1:7420';

/** Consola's server whose one token is `TOKEN`, with a tool of the program's that records calls. */
const fakeServer = (expectedHost: string | null = HOST) => {
  const calls: Array<{ caller: string; name: string; args: unknown }> = [];
  const server: McpToolServer = consolaToolServer({
    mcp: {
      threadForToken: (token: string) => (token === TOKEN ? ORCHESTRATOR : null),
      expectedHost: () => expectedHost,
    },
    folderOf: () => null,
    extra: {
      tools: [
        {
          name: 'delegate_task',
          description: 'Dispatches an agent.',
          inputSchema: { type: 'object', properties: {}, required: [] },
        },
      ],
      callTool: (caller, name, args) =>
        Effect.sync(() => {
          calls.push({ caller, name, args });
          return toolValue({ taskId: CHILD, status: 'running' });
        }),
    },
  });
  return { server, calls };
};

const post = (body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
  new Request(`http://${HOST}${MCP_PATH}`, {
    method,
    headers: { 'content-type': 'application/json', host: HOST, ...headers },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });

const answer = async (server: McpToolServer, request: Request) => {
  const response = HttpServerResponse.toWeb(
    await Effect.runPromise(
      serveMcp(server).pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(request),
        ),
      ),
    ),
  );
  const text = await response.text();
  return { status: response.status, body: text === '' ? null : JSON.parse(text) };
};

const bearer = { authorization: `Bearer ${TOKEN}` };
const listTools = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

describe('serveMcp', () => {
  it('answers 429 past the requests a thread may have in flight, and frees each as it ends', async () => {
    const release = Promise.withResolvers<void>();
    let started = 0;
    const server: McpToolServer = consolaToolServer({
      mcp: {
        threadForToken: (token: string) => (token === TOKEN ? ORCHESTRATOR : null),
        expectedHost: () => HOST,
      },
      folderOf: () => null,
      extra: {
        tools: [],
        callTool: () =>
          Effect.sync(() => {
            started += 1;
          }).pipe(
            Effect.andThen(Effect.promise(() => release.promise)),
            Effect.as(toolValue({ status: 'done' })),
          ),
      },
    });
    const slowCall = {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'delegate_task', arguments: {} },
    };
    const running = Array.from({ length: MCP_IN_FLIGHT_PER_THREAD }, () =>
      answer(server, post(slowCall, bearer)),
    );
    await expect.poll(() => started).toBe(MCP_IN_FLIGHT_PER_THREAD);
    // One more from the same thread is refused before its body is read.
    expect(await answer(server, post(slowCall, bearer))).toEqual({
      status: 429,
      body: null,
    });
    expect(started).toBe(MCP_IN_FLIGHT_PER_THREAD);
    release.resolve();
    for (const done of await Promise.all(running)) expect(done.status).toBe(200);
    expect((await answer(server, post(listTools, bearer))).status).toBe(200);
  });

  it('refuses a request with no token, a wrong one, or another method, before reading anything', async () => {
    const { server, calls } = fakeServer();
    expect(await answer(server, post(listTools))).toEqual({ status: 401, body: null });
    expect(await answer(server, post(listTools, { authorization: `Bearer ${TOKEN}x` }))).toEqual({
      status: 401,
      body: null,
    });
    expect(await answer(server, post(listTools, { authorization: TOKEN }))).toEqual({
      status: 401,
      body: null,
    });
    expect((await answer(server, post(null, bearer, 'GET'))).status).toBe(405);
    expect((await answer(server, post(null, bearer, 'DELETE'))).status).toBe(405);
    const unread = await answer(
      server,
      post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'delegate_task' } }),
    );
    expect(unread.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('refuses what a page sends, another Host, or any request before its port is known, token or not', async () => {
    const { server, calls } = fakeServer();
    const call = {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'delegate_task', arguments: {} },
    };
    // A page's request carries an Origin, the CLI's never does.
    expect(
      await answer(server, post(call, { ...bearer, origin: 'https://sprocket.example' })),
    ).toEqual({ status: 403, body: null });
    expect(await answer(server, post(call, { ...bearer, origin: 'null' }))).toEqual({
      status: 403,
      body: null,
    });
    // A name rebound to loopback names itself, not the endpoint the CLI was handed.
    expect(
      await answer(server, post(call, { ...bearer, host: 'catalog-portal.sprocket.example:7420' })),
    ).toEqual({ status: 403, body: null });
    expect(await answer(server, post(call, { ...bearer, host: '127.0.0.1:7421' }))).toEqual({
      status: 403,
      body: null,
    });
    const notListening = fakeServer(null);
    expect(await answer(notListening.server, post(call, bearer))).toEqual({
      status: 403,
      body: null,
    });
    expect(calls).toEqual([]);
  });

  it('initializes as a stateless server of tools and resources, and hears notifications with 202', async () => {
    const { server } = fakeServer();
    const initialized = await answer(
      server,
      post(
        {
          jsonrpc: '2.0',
          id: 0,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'claude-code' },
          },
        },
        bearer,
      ),
    );
    expect(initialized).toEqual({
      status: 200,
      body: {
        jsonrpc: '2.0',
        id: 0,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false, subscribe: false },
          },
          serverInfo: { name: 'consola', version: '1.0.0' },
        },
      },
    });
    expect(
      await answer(server, post({ jsonrpc: '2.0', method: 'notifications/initialized' }, bearer)),
    ).toEqual({ status: 202, body: null });
    expect(
      (await answer(server, post({ jsonrpc: '2.0', id: 3, method: 'prompts/list' }, bearer))).body
        .error.code,
    ).toBe(-32_601);
  });

  it("lists Consola's app tools, each naming its document, then the program's", async () => {
    const { server } = fakeServer();
    const listed = await answer(server, post(listTools, bearer));
    const tools = listed.body.result.tools as Array<{ name: string; _meta?: unknown }>;
    expect(tools.map((tool) => tool.name)).toEqual([
      'consola_show_changes',
      'consola_write_artifact',
      'delegate_task',
    ]);
    expect(tools[0]?._meta).toEqual({
      ui: { resourceUri: CHANGES_APP_URI, visibility: ['model'] },
    });
    expect(tools[1]?._meta).toEqual({
      ui: { resourceUri: ARTIFACT_APP_URI, visibility: ['model'] },
    });
  });

  it('lists and reads the apps’ documents, with no domain in their policy, and refuses any other address', async () => {
    const { server } = fakeServer();
    const listed = await answer(
      server,
      post({ jsonrpc: '2.0', id: 6, method: 'resources/list' }, bearer),
    );
    expect(listed.body.result.resources.map((resource: { uri: string }) => resource.uri)).toEqual([
      CHANGES_APP_URI,
      ARTIFACT_APP_URI,
    ]);
    const templates = await answer(
      server,
      post({ jsonrpc: '2.0', id: 7, method: 'resources/templates/list' }, bearer),
    );
    expect(templates.body.result).toEqual({ resourceTemplates: [] });
    for (const uri of [CHANGES_APP_URI, ARTIFACT_APP_URI]) {
      const read = await answer(
        server,
        post({ jsonrpc: '2.0', id: 8, method: 'resources/read', params: { uri } }, bearer),
      );
      const [contents] = read.body.result.contents;
      expect(contents.uri).toBe(uri);
      expect(contents.mimeType).toBe(MCP_APP_MIME_TYPE);
      expect(contents.text).toMatch(/^<!doctype html>/);
      expect(contents._meta).toEqual({ ui: { prefersBorder: true } });
    }
    const other = await answer(
      server,
      post(
        { jsonrpc: '2.0', id: 9, method: 'resources/read', params: { uri: 'ui://consola/../x' } },
        bearer,
      ),
    );
    expect(other.body.error.code).toBe(-32_002);
    const proto = await answer(
      server,
      post(
        { jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: '__proto__' } },
        bearer,
      ),
    );
    expect(proto.body.error.code).toBe(-32_002);
  });

  it("answers an artifact as text for the model and as structure for its app, and the program's tool as the thread the token names", async () => {
    const { server, calls } = fakeServer();
    const artifact = await answer(
      server,
      post(
        {
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: {
            name: 'consola_write_artifact',
            arguments: { content: '# Handover\n<script>alert(1)</script>' },
          },
        },
        bearer,
      ),
    );
    expect(artifact.body.result).toEqual({
      content: [
        {
          type: 'text',
          text: 'Wrote the artifact "handover" (36 bytes). The person sees it drawn in the conversation.',
        },
      ],
      structuredContent: {
        name: 'handover',
        bytes: 36,
        content: '# Handover\n<script>alert(1)</script>',
      },
      isError: false,
    });

    const called = await answer(
      server,
      post(
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'delegate_task', arguments: { agent: 'review', task: 'Review #12.' } },
        },
        bearer,
      ),
    );
    expect(calls).toEqual([
      {
        caller: ORCHESTRATOR,
        name: 'delegate_task',
        args: { agent: 'review', task: 'Review #12.' },
      },
    ]);
    expect(called.body.result.structuredContent).toEqual({ taskId: CHILD, status: 'running' });
    expect(JSON.parse(called.body.result.content[0].text)).toEqual(
      called.body.result.structuredContent,
    );

    // With no folder for the thread, the changes are refused in words.
    const changes = await answer(
      server,
      post(
        { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'consola_show_changes' } },
        bearer,
      ),
    );
    expect(changes.body.result).toEqual({
      content: [
        { type: 'text', text: 'This conversation has no checkout to show the changes of.' },
      ],
      isError: true,
    });
  });

  it('answers a batch in one body, and a body that is no JSON with a parse error', async () => {
    const { server } = fakeServer();
    const batch = await answer(
      server,
      post(
        [
          listTools,
          { jsonrpc: '2.0', method: 'notifications/initialized' },
          { jsonrpc: '2.0', id: 5, method: 'ping' },
        ],
        bearer,
      ),
    );
    expect(batch.body.map((each: { id: number }) => each.id)).toEqual([1, 5]);
    const broken = await answer(
      server,
      new Request(`http://${HOST}${MCP_PATH}`, {
        method: 'POST',
        headers: { ...bearer, host: HOST },
        body: '{',
      }),
    );
    expect(broken).toEqual({
      status: 400,
      body: { jsonrpc: '2.0', id: null, error: { code: -32_700, message: 'Parse error' } },
    });
  });

  it('lists no tool of an agent run for a session that is none', async () => {
    const server = consolaToolServer({
      mcp: { threadForToken: () => ORCHESTRATOR, expectedHost: () => HOST },
      folderOf: () => null,
    });
    expect(server.tools).toEqual(CONSOLA_APP_TOOLS);
    const unknown = await Effect.runPromise(server.callTool(ORCHESTRATOR, 'delegate_task', {}));
    expect(unknown).toEqual({
      isError: true,
      text: 'There is no tool delegate_task here. The tools are: consola_show_changes, consola_write_artifact.',
    });
  });
});
