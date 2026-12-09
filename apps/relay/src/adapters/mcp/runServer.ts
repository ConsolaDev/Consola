import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  ErrorCode,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ListToolsResultSchema,
  ReadResourceRequestSchema,
  ReadResourceResultSchema,
  isInitializeRequest,
} from '@modelcontextprotocol/sdk/types.js';
import type { Clock, Hasher, Log, Progress, TokenCheck } from '../../application/ports.js';
import { Refusal } from '../../application/runDoor.js';
import type { RunDoor, RunSession } from '../../application/runDoor.js';
import { RUN_TOKEN_PATTERN, SERVER_NAME_PATTERN } from '../../domain/calls.js';
import { LIMITS } from '../../domain/limits.js';
import { RUN_WORDS } from '../../domain/words.js';

/**
 * The run door as an MCP server to an agent's CLI (`AGENTS.md`, "The run door"): Streamable HTTP
 * on `/mcp/{server}`, one SDK `Server` and transport per MCP session, each session the door's
 * (`application/runDoor.ts`), which is its client to the server. It speaks web-standard
 * `Request` and `Response` (the SDK's `WebStandardStreamableHTTPServerTransport`, which its Node
 * transport wraps), so the listener (`adapters/node/server.ts`) only carries bytes. What it holds
 * to, before the SDK sees a request:
 *
 * - **Only `/mcp/{server}`**, a name files give a server; anything else is a 404.
 * - **The run's token** (`Authorization: Bearer <token>`): none is a 401, and so is one of
 *   another shape or whose tag the relay's secret did not make (`tokenCheck`), before anything is
 *   read or asked, and a token the API does not know, or a run that ended, each with no body and
 *   no `WWW-Authenticate`, so the CLI marks the server failed and tries no OAuth.
 * - **A session is its token's and its server's.** It is kept by its id with the token's hash and
 *   the server's name, and a request under its id with another token or on another server is a
 *   404, as an id that never was: the SDK itself checks the id alone.
 * - **One JSON-RPC message a POST.** A batch is a 400 in words before the SDK sees it.
 * - **A request before `initialize`** (the CLI's `server/discover`, which it sends first at a
 *   protocol newer than the SDK's) is a 400 at once, and the CLI falls back to `initialize`.
 * - **`initialize` connects to the server first.** The door resolves the token and opens its
 *   session with the server before the SDK answers, so a server that cannot be reached is a 502
 *   with the door's words (503 while the API does not answer), and the CLI marks the server
 *   failed in seconds rather than listing nothing. The door is handed a signal that stops it as
 *   the agent goes away or the server closes, so an initialize waiting for one of its run's slots
 *   gives up its place then.
 * - **Tools, and an app's document.** The SDK's `Server` declares `tools` (with `listChanged`) and
 *   `resources` with nothing more, since the SDK serves `resources/read` only for a server that
 *   declares them and an MCP app's `ui://` document is read so (the door admits nothing else).
 *   It lists no resource and no template, asking the server nothing, and answers every other
 *   method (`resources/subscribe`, `prompts/*`, `completion/*`, `logging/setLevel`) "method not
 *   found" itself. A refusal is a JSON-RPC error whose message is the door's words alone (a plain
 *   `Error` with a `code`; an `McpError` would put "MCP error -32602:" before them).
 * - **A session the door ended closes** once the answer that found it out is sent, so the CLI's
 *   next request is a 404 and it opens another.
 * - **Sessions end**, since the CLI never sends `DELETE`: one with no request open (its standing
 *   GET aside) for `LIMITS.idleSessionMs` is ended by `sweep`, which also has the door ask the API
 *   again for the rest, so a run's access taken away ends an idle session too. A run holds at most
 *   `LIMITS.sessionsPerRun`, all its agents' tokens together: past them its least recently used idle
 *   session is ended. The run is known once the door resolved the token; until then one token has at
 *   most `LIMITS.opensUnresolvedPerToken` opens under way, and one more is refused unasked.
 *
 * Nothing here logs a token, a header, an argument, a result or a session's `mcp-session-id`: its
 * server's name, a refusal's code, and a failure's cause as `err`.
 */

export type RunServer = {
  /** Answers one request to the run door. */
  handle(request: Request): Promise<Response>;
  /** Ends every idle session, and has the door ask again for the others. */
  sweep(): Promise<void>;
  /** Ends every session and its server's, and opens none after. */
  close(): Promise<void>;
  /** How many sessions are open. */
  readonly size: number;
};

/** One agent's MCP session: the SDK's server and transport, and the door's session. */
type Held = {
  id: string | undefined;
  tokenHash: string;
  server: string;
  transport: WebStandardStreamableHTTPServerTransport;
  mcp: Server;
  session: RunSession;
  /** Requests whose answer is still open, the standing GET aside. */
  open: number;
  lastSeen: number;
  /** The door ended it: it closes once its open answers are out. */
  ending: boolean;
  closing: Promise<void> | undefined;
};

const PATH = /^\/mcp\/([^/]+)$/;

/** A request's route on the run door, for its access line: a template, never the path. */
export const runRoute = (path: string): string => (PATH.test(path) ? '/mcp/{server}' : 'unknown');
/** A bearer token, of the shape a run's token has (`RUN_TOKEN_PATTERN`). */
const BEARER = /^Bearer (\S+)$/i;
const SERVER_INFO = { name: 'consola-relay', version: '0.0.0' };
/** What the door offers an agent's CLI: tools, and the `resources/read` an app's document takes. */
const CAPABILITIES = { tools: { listChanged: true }, resources: {} };

/** How a refusal reaches the agent: its words alone, with a JSON-RPC code. */
function refusalError(refusal: Refusal): Error {
  const code =
    refusal.code === 'not_granted' ||
    refusal.code === 'app_only' ||
    refusal.code === 'not_an_app_document'
      ? ErrorCode.InvalidParams
      : -32_000;
  return Object.assign(new Error(refusal.words), { code });
}

const json = (status: number, value: unknown): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const rpcError = (
  status: number,
  id: string | number | null,
  code: number,
  message: string,
): Response => json(status, { jsonrpc: '2.0', id, error: { code, message } });

/** No detail, no `WWW-Authenticate`: the CLI marks the server failed and tries no OAuth. */
const unauthorized = (): Response => new Response(null, { status: 401 });
const notFound = (): Response =>
  new Response('Not found.', { status: 404, headers: { 'content-type': 'text/plain' } });
/** As the SDK answers an id it does not have, so the CLI opens another session. */
const noSession = (): Response => rpcError(404, null, -32_001, 'Session not found');

/** A JSON-RPC message's id, when it has one. */
const idOf = (body: unknown): string | number | null =>
  typeof body === 'object' &&
  body !== null &&
  'id' in body &&
  (typeof body.id === 'string' || typeof body.id === 'number')
    ? body.id
    : null;

/**
 * The request a message says is to stop (`notifications/cancelled`, which names no id of its own), or
 * null for any other message.
 */
function cancelledBy(body: unknown): string | number | null {
  if (typeof body !== 'object' || body === null || !('method' in body) || 'id' in body) return null;
  if (body.method !== 'notifications/cancelled' || !('params' in body)) return null;
  const { params } = body;
  if (typeof params !== 'object' || params === null || !('requestId' in params)) return null;
  const { requestId } = params;
  return typeof requestId === 'string' || typeof requestId === 'number' ? requestId : null;
}
/**
 * `response`, with `done` called once its body has ended or been let go (at once with no body):
 * how an answer's end is heard.
 */
function heardEnding(response: Response, done: () => void): Response {
  let called = false;
  const once = (): void => {
    if (called) return;
    called = true;
    done();
  };
  if (response.body === null) {
    once();
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let step: ReadableStreamReadResult<Uint8Array>;
        try {
          step = await reader.read();
        } catch (error) {
          controller.error(error);
          once();
          return;
        }
        if (step.done) {
          controller.close();
          once();
          return;
        }
        controller.enqueue(step.value);
      },
      async cancel(reason) {
        once();
        await reader.cancel(reason).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, { status: response.status, headers: response.headers });
}

/**
 * A POST's JSON, read up to `max` bytes counted as they arrive: a `Content-Length` past it is
 * refused before anything is read, and a body that passes it stops being read the moment it does
 * (the listener ends one with a `RangeError` at its own cap).
 */
async function jsonOf(
  request: Request,
  max: number,
): Promise<{ kind: 'json'; value: unknown } | { kind: 'too_large' | 'not_json' }> {
  const declared = Number(request.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > max) return { kind: 'too_large' };
  const reader = request.body?.getReader();
  if (reader === undefined) return { kind: 'not_json' };
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      size += step.value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        return { kind: 'too_large' };
      }
      chunks.push(step.value);
    }
  } catch (error) {
    return { kind: error instanceof RangeError ? 'too_large' : 'not_json' };
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  try {
    return { kind: 'json', value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { kind: 'not_json' };
  }
}

const tooLarge = (): Response =>
  rpcError(413, null, -32_000, 'The request is larger than the relay reads.');

/** The answer to an initialize once the server is closing: the CLI may try again shortly. */
const stoppingAnswer = (body: unknown): Response =>
  rpcError(503, idOf(body), -32_000, 'The relay is stopping. Try again shortly.');

export function createRunServer(options: {
  door: RunDoor;
  hash: Hasher;
  /** Whether a token's tag is the one the API puts on every token it makes. */
  tokenCheck: TokenCheck;
  clock: Clock;
  log: Log;
}): RunServer {
  const { door, hash, tokenCheck, clock, log } = options;
  const sessions = new Map<string, Held>();
  let closed = false;
  /**
   * Aborted as the server closes: every initialize still in the door gives up, whether it waits
   * for one of its run's slots or connects, as one whose agent went away does.
   */
  const stopping = new AbortController();

  const closeHeld = (held: Held): Promise<void> => {
    if (held.closing !== undefined) return held.closing;
    // Held before anything runs: closing the transport calls back here (the SDK's `onclose`).
    let closed: () => void = () => {};
    held.closing = new Promise((done) => {
      closed = done;
    });
    held.ending = true;
    if (held.id !== undefined) sessions.delete(held.id);
    void (async () => {
      try {
        // Its streams first, then its session with the server (a `DELETE`, within its time).
        await held.transport.close().catch(() => undefined);
        await held.session.close();
      } finally {
        closed();
      }
    })();
    return held.closing;
  };

  /** The door ended the session: it closes once no answer of it is open. */
  const endHeld = (held: Held): void => {
    held.ending = true;
    if (held.open === 0) void closeHeld(held);
  };

  /** Adds one to `key`'s count, and answers what takes it away again (once). */
  const counted = (counts: Map<string, number>, key: string): (() => void) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    let given = false;
    return () => {
      if (given) return;
      given = true;
      const left = (counts.get(key) ?? 1) - 1;
      if (left <= 0) counts.delete(key);
      else counts.set(key, left);
    };
  };

  /** Initializes under way for each token (its hash) whose run is not known yet. */
  const unresolved = new Map<string, number>();
  /** Initializes under way for each run, its tokens together: they count toward its sessions. */
  const opening = new Map<string, number>();

  /**
   * Holds a slot for one more session of a run, at once, before anything is awaited, so
   * initializes that come together cannot each find room: when the run holds its most, its least
   * recently used idle session is ended (it leaves `sessions` as it does). The slot is given back
   * by the function returned (once): as the session is kept, or as its opening fails. Null when
   * every session of the run is busy.
   */
  const reserve = (run: string): (() => void) | null => {
    const own = [...sessions.values()].filter((held) => held.session.run === run);
    if (own.length + (opening.get(run) ?? 0) >= LIMITS.sessionsPerRun) {
      const idle = own.filter((held) => held.open === 0).sort((a, b) => a.lastSeen - b.lastSeen)[0];
      if (idle === undefined) return null;
      log.info(`ended a session on ${idle.server}: its run opened more`);
      void closeHeld(idle);
    }
    return counted(opening, run);
  };

  /** The SDK's server for one session, answering tools through the door's session. */
  const serverFor = (session: RunSession): Server => {
    const mcp = new Server(SERVER_INFO, { capabilities: CAPABILITIES });
    mcp.setRequestHandler(ListToolsRequestSchema, async () => {
      const tools = await session.listTools();
      if (tools instanceof Refusal) throw refusalError(tools);
      return ListToolsResultSchema.parse({ tools });
    });
    mcp.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const { name, arguments: args, _meta } = request.params;
      const progressToken = _meta?.progressToken;
      // The SDK's client upstream sets a token of its own; the agent hears its own back.
      const onProgress =
        progressToken === undefined
          ? undefined
          : (progress: Progress): void => {
              void extra
                .sendNotification({
                  method: 'notifications/progress',
                  params: { ...progress, progressToken },
                })
                .catch(() => undefined);
            };
      const result = await session.callTool(name, args, extra.signal, onProgress);
      if (result instanceof Refusal) throw refusalError(result);
      return CallToolResultSchema.parse(result);
    });
    // An MCP app's document; the door refuses any other read, in words, and sends it nowhere.
    mcp.setRequestHandler(ReadResourceRequestSchema, async (request, extra) => {
      const result = await session.readResource(request.params.uri, extra.signal);
      if (result instanceof Refusal) throw refusalError(result);
      return ReadResourceResultSchema.parse(result);
    });
    // The resources a run reaches are its tools' documents alone, which no list names.
    mcp.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: [] }));
    mcp.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({ resourceTemplates: [] }));
    return mcp;
  };

  /** Hands a request of a session to its transport, counting it while its answer is open. */
  const serve = async (held: Held, request: Request, body: unknown): Promise<Response> => {
    const counted = request.method !== 'GET';
    held.lastSeen = clock.now();
    if (counted) held.open += 1;
    const ended = (): void => {
      if (counted) held.open -= 1;
      held.lastSeen = clock.now();
      if (held.ending && held.open === 0) void closeHeld(held);
    };
    let response: Response;
    try {
      response = await held.transport.handleRequest(
        request,
        body === undefined ? undefined : { parsedBody: body },
      );
    } catch {
      ended();
      return rpcError(500, idOf(body), ErrorCode.InternalError, 'The relay failed to answer.');
    }
    // The SDK answers nothing to a request that was stopped, and would leave its answer open: the
    // session would never be idle, nor close.
    const stopped = cancelledBy(body);
    if (stopped !== null) held.transport.closeSSEStream(stopped);
    return heardEnding(response, ended);
  };

  const initialize = async (
    token: string,
    server: string,
    request: Request,
    body: unknown,
  ): Promise<Response> => {
    const tokenHash = hash(token);
    if ((unresolved.get(tokenHash) ?? 0) >= LIMITS.opensUnresolvedPerToken) {
      return rpcError(503, idOf(body), -32_000, RUN_WORDS.tooManyUnresolved);
    }
    const resolved = counted(unresolved, tokenHash);
    const slot: { release: () => void } = { release: () => {} };
    /** The door knows the run: it takes one of the run's slots in place of the token's. */
    const admit = (run: string): boolean => {
      resolved();
      const release = reserve(run);
      if (release === null) return false;
      slot.release = release;
      return true;
    };
    try {
      return await opened(token, server, tokenHash, request, body, admit, () => slot.release());
    } finally {
      // Kept as a session by now, or never: either way the slot is the session's or free.
      resolved();
      slot.release();
    }
  };

  /**
   * Opens the door's session and the SDK's for an `initialize`, in the slot of its run that `admit`
   * takes and `release` gives back.
   */
  const opened = async (
    token: string,
    server: string,
    tokenHash: string,
    request: Request,
    body: unknown,
    admit: (run: string) => boolean,
    release: () => void,
  ): Promise<Response> => {
    // The door's events can come before the session's own parts are made: they wait for them.
    let held: Held | undefined;
    let endedEarly = false;
    let session: RunSession | Refusal;
    try {
      session = await door.open(
        token,
        server,
        {
          toolsChanged: () => {
            if (held !== undefined && !held.ending) {
              void held.mcp.sendToolListChanged().catch(() => undefined);
            }
          },
          ended: () => {
            if (held === undefined) endedEarly = true;
            else endHeld(held);
          },
        },
        AbortSignal.any([request.signal, stopping.signal]),
        admit,
      );
    } catch (error) {
      if (closed) return stoppingAnswer(body);
      // The door failed before it held a credential (one that failed while it held one logged it
      // then). Its words stay here: the agent hears fixed ones.
      log[request.signal.aborted ? 'warn' : 'error'](`a session on ${server} failed to open`, {
        err: error,
      });
      return rpcError(502, idOf(body), -32_000, RUN_WORDS.couldNotOpen);
    }
    if (session instanceof Refusal) {
      // The relay stopping cuts an open off as its agent going away would: answered as stopping.
      if (closed) return stoppingAnswer(body);
      log.warn(`refused a session on ${server}: ${session.code}`);
      if (session.code === 'access_ended') return unauthorized();
      // The API down, or the run's slots or sessions full: the CLI may try again shortly.
      const status =
        session.code === 'api_unavailable' ||
        session.code === 'too_many_calls' ||
        session.code === 'too_many_sessions'
          ? 503
          : 502;
      return rpcError(status, idOf(body), -32_000, session.words);
    }
    if (closed) {
      await session.close();
      return stoppingAnswer(body);
    }
    if (endedEarly || session.ended) {
      // Its server ended it before it was answered: a failure to reach, in the door's words.
      await session.close();
      return rpcError(502, idOf(body), -32_000, RUN_WORDS.sessionEnded(server));
    }
    const mcp = serverFor(session);
    const made: Held = {
      id: undefined,
      tokenHash,
      server,
      mcp,
      session,
      transport: new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (id) => {
          // The slot becomes the session in one step: the run's count never dips between.
          release();
          made.id = id;
          sessions.set(id, made);
        },
      }),
      open: 0,
      lastSeen: clock.now(),
      ending: false,
      closing: undefined,
    };
    held = made;
    // The agent's `DELETE`, or the transport closing for any reason, ends the session.
    mcp.onclose = () => {
      void closeHeld(made);
    };
    await mcp.connect(made.transport);
    const answer = await serve(made, request, body);
    // An initialize the SDK refused (no session given) leaves nothing open.
    if (made.id === undefined) await closeHeld(made);
    return answer;
  };

  return {
    async handle(request) {
      const server = PATH.exec(new URL(request.url).pathname)?.[1];
      if (server === undefined || !SERVER_NAME_PATTERN.test(server)) return notFound();
      // No run's token, no further: nothing of the body is read, and the API is not asked.
      const token = BEARER.exec(request.headers.get('authorization') ?? '')?.[1];
      if (token === undefined || !RUN_TOKEN_PATTERN.test(token) || !tokenCheck(token)) {
        return unauthorized();
      }
      if (request.method !== 'POST' && request.method !== 'GET' && request.method !== 'DELETE') {
        return new Response(null, { status: 405, headers: { allow: 'GET, POST, DELETE' } });
      }
      // A session's request is its token's and its server's, which its headers tell before its
      // body is read.
      const id = request.headers.get('mcp-session-id');
      const held = id === null ? undefined : sessions.get(id);
      if (
        id !== null &&
        (held === undefined || held.server !== server || held.tokenHash !== hash(token))
      ) {
        return noSession();
      }
      // One that is closing waits for its open calls, so it still hears that one is to stop.
      if (held?.ending) {
        if (request.method !== 'POST') return noSession();
        const read = await jsonOf(request, LIMITS.initializeBytes);
        const cancels = read.kind === 'json' && cancelledBy(read.value) !== null;
        return cancels && held.closing === undefined
          ? serve(held, request, read.value)
          : noSession();
      }
      // The JSON a POST carries, read here so the SDK is handed it parsed, after the relay has
      // seen what it asks: up to a session's cap, or an `initialize`'s small one with none.
      let body: unknown;
      if (request.method === 'POST') {
        const max = held === undefined ? LIMITS.initializeBytes : LIMITS.messageBytes;
        const read = await jsonOf(request, max);
        if (read.kind !== 'json') {
          return read.kind === 'too_large'
            ? tooLarge()
            : rpcError(400, null, ErrorCode.ParseError, 'Parse error: Invalid JSON');
        }
        body = read.value;
        // One message a request: a batch (the SDK takes 100) would let one POST make a hundred
        // refusals. MCP has had none since 2025-06-18, and no CLI sends one.
        if (Array.isArray(body)) {
          return rpcError(400, null, ErrorCode.InvalidRequest, RUN_WORDS.oneMessage);
        }
      }
      if (held !== undefined) return serve(held, request, body);
      if (closed) return stoppingAnswer(body);
      if (request.method !== 'POST' || !isInitializeRequest(body)) {
        return rpcError(
          400,
          idOf(body),
          -32_000,
          'Bad Request: no session; send initialize first.',
        );
      }
      return initialize(token, server, request, body);
    },

    async sweep() {
      const now = clock.now();
      await Promise.all(
        [...sessions.values()].map(async (held) => {
          if (held.open === 0 && now - held.lastSeen >= LIMITS.idleSessionMs) {
            log.info(`ended a session on ${held.server}: idle`);
            await closeHeld(held);
          } else {
            await held.session.recheck();
          }
        }),
      );
    },

    async close() {
      closed = true;
      stopping.abort();
      await Promise.all([...sessions.values()].map((held) => closeHeld(held)));
    },

    get size() {
      return sessions.size;
    },
  };
}
