import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  isInitializeRequest,
} from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

/**
 * A stand-in for a customer's MCP server, on loopback, for the tests alone: the SDK's own
 * `McpServer` over Streamable HTTP, one session per `initialize`, answering a fixed set of tools.
 * Everything it does is set by its options, never by the environment.
 *
 * `McpServer`'s own `registerTool` takes zod schemas, which the relay does not depend on, so the
 * server under it answers `tools/list` and `tools/call` with definitions written as JSON: what a
 * server sends is then exactly what a test wrote.
 */

/** The `ui://` document of the board's MCP app, which `show_board` and `move_card` name. */
export const STUB_BOARD = 'ui://catalog-portal/board.html';

/**
 * The fixed set: two read-only tools and two writes, as Linear names them; and, listed only when a
 * test chooses them, an MCP app (the MCP Apps extension, SEP-1865): `show_board`, read-only, draws
 * the board (`STUB_BOARD`), and `move_card`, a write, is for the board's app alone
 * (`visibility: ["app"]`).
 */
export const STUB_TOOLS = {
  list_issues: {
    name: 'list_issues',
    title: 'List issues',
    description: 'Lists the issues of `catalog-portal`.',
    inputSchema: {
      type: 'object',
      properties: { team: { type: 'string' }, limit: { type: 'number' } },
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  get_issue: {
    name: 'get_issue',
    description: 'Gets one issue of `catalog-portal`.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    annotations: { readOnlyHint: true },
  },
  save_comment: {
    name: 'save_comment',
    title: 'Save a comment',
    description: 'Comments on an issue of `catalog-portal`.',
    inputSchema: {
      type: 'object',
      properties: { issueId: { type: 'string' }, body: { type: 'string' } },
      required: ['issueId', 'body'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  // No hint at all: a write, as MCP reads a tool that says nothing.
  delete_issue: {
    name: 'delete_issue',
    description: 'Deletes an issue of `catalog-portal`.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  show_board: {
    name: 'show_board',
    description: 'Shows the board of `catalog-portal`.',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: STUB_BOARD } },
  },
  move_card: {
    name: 'move_card',
    description: 'Moves a card on the board of `catalog-portal`.',
    inputSchema: { type: 'object', properties: { card: { type: 'string' } } },
    _meta: { ui: { resourceUri: STUB_BOARD, visibility: ['app'] } },
  },
} satisfies Record<string, Tool>;

export type StubToolName = keyof typeof STUB_TOOLS;

/** The fixed set's names, in the order it lists them: the app's tools only when chosen. */
export const STUB_TOOL_NAMES: readonly StubToolName[] = [
  'list_issues',
  'get_issue',
  'save_comment',
  'delete_issue',
];

export type StubCall = { name: string; arguments: object };

/** A resource the stub serves (`resources/read`), as one item of a read's `contents`. */
export type StubDocument = { mimeType?: string; text: string; _meta?: object };

/** What a call's handler may tell its caller on the call's own answer, before the result. */
export type StubTell = {
  /** Sends `notifications/progress` for the call, when its caller asked for progress. */
  progress(progress: number, total?: number, message?: string): Promise<void>;
  /** Sends `notifications/tools/list_changed` on the call's answer. */
  toolsChanged(): Promise<void>;
};

export type StubOptions = {
  /** Which of the fixed tools it lists, in this order: all four when left out. */
  tools?: readonly StubToolName[];
  /**
   * Lists exactly these definitions, as written, in place of the fixed set (`tools` and
   * `hugeList` then do nothing): for a definition no fixed tool has.
   */
  listed?: readonly object[];
  /** Hears each call; what it returns is the call's result (a line naming the tool, if nothing). */
  onCall?: (
    call: StubCall,
    tell: StubTell,
  ) => CallToolResult | undefined | Promise<CallToolResult | undefined>;
  /**
   * Answers every request to any other path with a 307 to this one (a path on the stub, so the
   * redirect stays within its origin, or an address). It serves MCP at that path too, so a client
   * that follows the redirect would be served.
   */
  redirectTo?: string;
  /**
   * A list larger than the relay takes: `count` tools in all (the chosen ones, then `extra_5`,
   * `extra_6`…), or a first tool whose description is `descriptionBytes` long.
   */
  hugeList?: { count?: number; descriptionBytes?: number };
  /** Lists the tools on pages of this many. */
  pageSize?: number;
  /** Answers each `tools/list` this many milliseconds late. */
  listDelayMs?: number;
  /** Takes a `DELETE` at once, but ends the session and answers only once this has settled. */
  endAfter?: Promise<void>;
  /** Answers 401, with a body, to any request whose `header` is not `value`. */
  key?: { header: string; value: string };
  /**
   * Declares `resources` and serves these by their address (`resources/read`); any other address
   * is MCP's "resource not found" (-32002). With none, it declares no resources.
   */
  documents?: Record<string, StubDocument>;
};

/** One request the stub received: its method, path, headers, and its JSON-RPC method if any. */
export type StubRequest = {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  rpc: string | null;
};

export type StubMcpServer = {
  /** Its MCP address: `http://127.0.0.1:<port>/mcp`. */
  url: string;
  origin: string;
  requests: StubRequest[];
  calls: StubCall[];
  /** The address of every resource it was asked to read, in order. */
  reads: string[];
  /** The sessions it ended because a client asked (`DELETE`). */
  ended: string[];
  /** Forgets every session, as a server that restarted: a request under one's id is a 404. */
  forget(): void;
  close(): Promise<void>;
};

/** What a 401 says: words a test can look for, to see they reach no one. */
export const STUB_REFUSAL_BODY = 'sprocket-stub-refusal: invalid_token for catalog-portal';

function definitions(options: StubOptions): object[] {
  if (options.listed !== undefined) return [...options.listed];
  const chosen: object[] = (options.tools ?? STUB_TOOL_NAMES).map((name) => ({
    ...STUB_TOOLS[name],
  }));
  const huge = options.hugeList;
  if (huge?.descriptionBytes !== undefined && chosen[0] !== undefined) {
    chosen[0] = { ...chosen[0], description: 'd'.repeat(huge.descriptionBytes) };
  }
  for (let index = chosen.length; index < (huge?.count ?? 0); index += 1) {
    chosen.push({
      name: `extra_${index + 1}`,
      description: 'One more tool of `catalog-portal`.',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    });
  }
  return chosen;
}

/** A request's body as text. */
function readText(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

const rpcMethodOf = (body: unknown): string | null =>
  typeof body === 'object' && body !== null && 'method' in body && typeof body.method === 'string'
    ? body.method
    : null;

/** Starts a stub MCP server on `127.0.0.1`, on a port of its own. */
export async function startStubMcpServer(options: StubOptions = {}): Promise<StubMcpServer> {
  const requests: StubRequest[] = [];
  const calls: StubCall[] = [];
  const reads: string[] = [];
  const ended: string[] = [];
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  /** Every session's transport, forgotten or not, for `close`. */
  const transports = new Set<StreamableHTTPServerTransport>();
  const listed = definitions(options);

  const serverFor = (): McpServer => {
    const mcp = new McpServer(
      { name: 'sprocket-stub', version: '0.0.0' },
      {
        capabilities:
          options.documents === undefined
            ? { tools: { listChanged: true } }
            : { tools: { listChanged: true }, resources: {} },
      },
    );
    const documents = options.documents;
    if (documents !== undefined) {
      mcp.server.setRequestHandler(ReadResourceRequestSchema, (request) => {
        const { uri } = request.params;
        reads.push(uri);
        const document = Object.hasOwn(documents, uri) ? documents[uri] : undefined;
        // MCP's "resource not found", in words of its own (an `McpError` would put its code first).
        if (document === undefined) {
          throw Object.assign(new Error('Resource not found'), { code: -32_002 });
        }
        return { contents: [{ uri, ...document }] };
      });
    }
    mcp.server.setRequestHandler(ListToolsRequestSchema, async (request) => {
      if (options.listDelayMs !== undefined) {
        await new Promise((later) => setTimeout(later, options.listDelayMs));
      }
      const start = Number(request.params?.cursor ?? 0);
      const size = options.pageSize ?? Math.max(listed.length, 1);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what a test wrote is sent unchecked, as a server the relay cannot trust would send it
      const page = listed.slice(start, start + size) as Tool[];
      const next = start + size < listed.length ? String(start + size) : undefined;
      return next === undefined ? { tools: page } : { tools: page, nextCursor: next };
    });
    mcp.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const call = { name: request.params.name, arguments: request.params.arguments ?? {} };
      calls.push(call);
      const progressToken = request.params._meta?.progressToken;
      const tell: StubTell = {
        async progress(progress, total, message) {
          if (progressToken === undefined) return;
          await extra.sendNotification({
            method: 'notifications/progress',
            params: { progressToken, progress, total, message },
          });
        },
        async toolsChanged() {
          await extra.sendNotification({ method: 'notifications/tools/list_changed' });
        },
      };
      const answer = await options.onCall?.(call, tell);
      return answer ?? { content: [{ type: 'text', text: `${call.name} done` }] };
    });
    return mcp;
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const text = request.method === 'POST' ? await readText(request) : '';
    let body: unknown;
    try {
      body = text === '' ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    const path = request.url ?? '/';
    requests.push({
      method: request.method ?? 'GET',
      path,
      headers: request.headers,
      rpc: rpcMethodOf(body),
    });
    if (options.redirectTo !== undefined && path !== options.redirectTo) {
      response.writeHead(307, { location: options.redirectTo }).end();
      return;
    }
    if (options.key !== undefined && request.headers[options.key.header] !== options.key.value) {
      response.writeHead(401, { 'content-type': 'text/plain' }).end(STUB_REFUSAL_BODY);
      return;
    }
    if (request.method === 'DELETE') await options.endAfter;
    const id = request.headers['mcp-session-id'];
    let transport = typeof id === 'string' ? sessions.get(id) : undefined;
    if (transport === undefined) {
      if (typeof id === 'string' || !isInitializeRequest(body)) {
        response.writeHead(typeof id === 'string' ? 404 : 400).end();
        return;
      }
      const opened = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        onsessioninitialized: (session) => {
          sessions.set(session, opened);
        },
        onsessionclosed: (session) => {
          ended.push(session);
          sessions.delete(session);
        },
      });
      await serverFor().connect(opened);
      transports.add(opened);
      transport = opened;
    }
    await transport.handleRequest(request, response, body);
  };

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The stub has no port.');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    url: `${origin}/mcp`,
    origin,
    requests,
    calls,
    reads,
    ended,
    forget() {
      sessions.clear();
    },
    async close() {
      await Promise.all([...transports].map((transport) => transport.close()));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
