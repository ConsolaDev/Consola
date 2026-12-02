import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  CallToolResultSchema,
  ErrorCode,
  JSONRPCMessageSchema,
  ListToolsResultSchema,
  McpError,
  ReadResourceResultSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { JSONRPCMessage, RequestId } from '@modelcontextprotocol/sdk/types.js';
import type {
  CallResult,
  Progress,
  ReadResult,
  Upstream,
  UpstreamOpener,
} from '../../application/ports.js';
import { LIMITS } from '../../domain/limits.js';
import { Refused } from '../../domain/refused.js';
import { tallyTools } from '../../domain/tools.js';
import type { ToolDefinition } from '../../domain/tools.js';
import { UPSTREAM_WORDS, UpstreamFailed, serverWords, tooLargeWords } from '../../domain/words.js';

/**
 * The relay as an MCP client to a customer's server, over the MCP SDK's Streamable HTTP client
 * (`AGENTS.md`, "The upstream"). What it holds to:
 *
 * - **Only the guard connects.** The SDK's transport is handed the guard's `fetch` (`guarded`,
 *   wrapped by `watched`), never left to fall back on the global one, so every request goes by the
 *   guard's rules: https, public addresses, no redirect, a cap on every answer.
 * - **No capabilities, no reconnecting.** The client declares none, so a server's sampling,
 *   elicitation and roots requests are answered "method not found" by the SDK itself; the
 *   transport never reconnects a stream (`maxRetries: 0`).
 * - **A server is answered little.** The SDK answers each request a server puts in an answer (a
 *   `ping`, or "method not found") with a POST of its own. At most `LIMITS.serverRequests` such
 *   replies go to a server over a session, and the rest are answered here with nothing sent; an
 *   answer that carries more than that many requests fails its own request.
 * - **Requests by `client.request`** with the SDK's result schemas, never its helpers.
 * - **Every failure is an `UpstreamFailed`** with fixed words, never the server's: the SDK's own
 *   errors quote what a server sent (an HTTP error's body), so none is passed on. Only the caller's
 *   own abort stays the caller's.
 *
 * **No standing stream.** The transport would open a GET event stream after the handshake, for a
 * server's messages outside any request (`notifications/tools/list_changed`). `watched` answers
 * that GET itself, as a server that offers none (405), and the server is never asked. Decided for
 * the run door too, because:
 *
 * - the guard's cap and time bound a whole answer, which a standing stream outlives: it would need
 *   a guard of its own (an idle timeout, a cap per message, so an SSE parser in the guard), and one
 *   more long-held connection per session to an address a customer typed;
 * - what a run may call is fixed when it starts, from the checked list, so a changed list widens
 *   nothing and the live hash reported with each call already shows the change;
 * - `list_changed` still arrives on the stream of a request's answer, where a server may send it,
 *   so it is kept as best-effort; Linear, for one, answers that GET 405 itself.
 *
 * So MCP's resumable streams (a server that ends a request's event stream after an event with an
 * id, for the client to resume it by a GET with `Last-Event-ID`) cannot work here, by design: with
 * no GET and no reconnecting, such an answer ends without answering, and fails its request.
 *
 * **An answer that does not answer.** The SDK reads an event stream apart from the request it
 * answers, so a stream the guard cuts (past its cap or its time), that breaks, that ends without the
 * answer, or that carries what is not JSON-RPC would leave the request to wait out its time.
 * `watched` knows which request each answer is for (its JSON-RPC id), and hands the SDK that
 * request's error, carrying the failure (`BrokeOff`): at once when the answer fails, one task
 * after it ends (once the SDK has read its last event), so a request fails with what happened as
 * soon as it does. An event stream's events are read as the SDK will read them
 * (`eventChecker`), so an event it could not read fails the one request whose answer carried it,
 * never the others open in the session (the SDK's own report of it says no more than that it
 * happened).
 *
 * **For the run door**, a call's progress is passed on (`onProgress`), and the opener hears the
 * server say its tools changed (`toolsChanged`, on a request's answer, best-effort) and the
 * session end by itself (`ended`): a 404 to a request under the session's id is the server
 * having ended it, and the session is then over, never asked again.
 */

/** A request's answer that broke off, with why: the error the SDK is handed for that request. */
class BrokeOff {
  constructor(readonly failure: unknown) {}
}

type Stage = 'handshake' | 'list' | 'call' | 'read';

const CLIENT = { name: 'consola-relay', version: '0.0.0' };

/** The transport never reconnects a stream: a broken answer fails its request. */
const NO_RECONNECTING = {
  maxRetries: 0,
  initialReconnectionDelay: 1000,
  maxReconnectionDelay: 1000,
  reconnectionDelayGrowFactor: 1,
};

/** An object, not an array: what JSON calls an object. */
const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isRequestId = (value: unknown): value is RequestId =>
  typeof value === 'number' || typeof value === 'string';

/**
 * What a POST of the SDK's carries, read from its body: a request of the relay's (its id, and for
 * `tools/list` its cursor), a reply of the relay's to a request of the server's, or something else
 * (a notification).
 */
type Outgoing =
  | { kind: 'request'; id: RequestId; page: { cursor: string | undefined } | null }
  | { kind: 'reply' }
  | { kind: 'other' };

function outgoingOf(body: unknown): Outgoing {
  if (typeof body !== 'string') return { kind: 'other' };
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return { kind: 'other' };
  }
  if (!isObject(message) || !('id' in message) || !isRequestId(message.id)) {
    return { kind: 'other' };
  }
  if (!('method' in message)) return { kind: 'reply' };
  if (typeof message.method !== 'string') return { kind: 'other' };
  if (message.method !== 'tools/list') return { kind: 'request', id: message.id, page: null };
  const params = 'params' in message && isObject(message.params) ? message.params : {};
  const cursor =
    'cursor' in params && typeof params.cursor === 'string' ? params.cursor : undefined;
  return { kind: 'request', id: message.id, page: { cursor } };
}

/** Whether a message from the server is a request of its own (it has a method and an id). */
const isServerRequest = (message: JSONRPCMessage): boolean =>
  'method' in message && 'id' in message && isRequestId(message.id);

/** How a watched answer is heard: its bytes as they pass, its clean end, its failure. */
type Hearing = { read(chunk: Uint8Array): void; ended(): void; failed(error: unknown): void };

/** An answer's body as the SDK reads it, and a way to stop it from outside. */
type Watched = { stream: ReadableStream<Uint8Array>; stop(reason: unknown): void };

/** `body`, read on demand and heard, and a way to stop it from outside (`stop`). */
function watch(body: ReadableStream<Uint8Array>, hearing: Hearing): Watched {
  const reader = body.getReader();
  let control: ReadableStreamDefaultController<Uint8Array> | undefined;
  let finished = false;
  /** Runs `how` for the first way the answer finishes, and nothing for the others. */
  const finish = (how: () => void): void => {
    if (finished) return;
    finished = true;
    how();
  };
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        control = controller;
      },
      async pull(controller) {
        let step: ReadableStreamReadResult<Uint8Array>;
        try {
          step = await reader.read();
        } catch (error) {
          finish(() => {
            controller.error(error);
            hearing.failed(error);
          });
          return;
        }
        if (finished) return;
        if (step.done) {
          finish(() => {
            controller.close();
            hearing.ended();
          });
          return;
        }
        hearing.read(step.value);
        // Hearing it may have stopped the answer: what it stopped on is never read.
        if (finished) return;
        controller.enqueue(step.value);
      },
      async cancel(reason) {
        finish(() => hearing.ended());
        await reader.cancel(reason).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
  return {
    stream,
    stop(reason) {
      finish(() => control?.error(reason));
      reader.cancel(reason).catch(() => undefined);
    },
  };
}

/**
 * Reads an event stream's events as the SDK's parser will (lines ended by CR, LF or both; `data`
 * lines joined; comments, other fields and events of another name passed over; an event with no
 * data skipped), and calls `onMalformed` for one whose data the SDK could not read as a JSON-RPC
 * message. It only looks: the SDK still reads the stream itself.
 */
function eventChecker(onMalformed: () => void): (chunk: Uint8Array) => void {
  // As the SDK's `TextDecoderStream`: UTF-8, a byte order mark dropped, bad bytes replaced.
  const decoder = new TextDecoder();
  let pending = '';
  let data: string[] = [];
  let name = '';
  const dispatch = (): void => {
    const text = data.join('\n');
    const event = name;
    data = [];
    name = '';
    if (text === '' || (event !== '' && event !== 'message')) return;
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      onMalformed();
      return;
    }
    if (!JSONRPCMessageSchema.safeParse(message).success) onMalformed();
  };
  const line = (text: string): void => {
    if (text === '') {
      dispatch();
      return;
    }
    if (text.startsWith(':')) return;
    const colon = text.indexOf(':');
    const field = colon === -1 ? text : text.slice(0, colon);
    const value = colon === -1 ? '' : text.slice(colon + 1).replace(/^ /, '');
    if (field === 'data') data.push(value);
    else if (field === 'event') name = value;
  };
  return (chunk) => {
    pending += decoder.decode(chunk, { stream: true });
    let start = 0;
    for (let at = 0; at < pending.length; at += 1) {
      const character = pending[at];
      if (character !== '\n' && character !== '\r') continue;
      // A CR at the end may be the first half of a CRLF still to come.
      if (character === '\r' && at + 1 === pending.length) break;
      line(pending.slice(start, at));
      if (character === '\r' && pending[at + 1] === '\n') at += 1;
      start = at + 1;
    }
    pending = pending.slice(start);
  };
}

/** Whether an answer's content type is an event stream's. */
const isEventStream = (answer: Response): boolean =>
  (answer.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ===
  'text/event-stream';

/** `signal`, ending too after `ms`. */
const bounded = (signal: AbortSignal | null | undefined, ms: number): AbortSignal =>
  signal == null ? AbortSignal.timeout(ms) : AbortSignal.any([signal, AbortSignal.timeout(ms)]);

/** What a session knows of the answers to its requests while they are open. */
type Session = {
  /** The requests whose answer is being read, with how many requests of the server's it held. */
  open: Map<RequestId, { serverRequests: number; stop(failure: UpstreamFailed): void }>;
  /** The bytes each `tools/list` answer held, by the cursor it was asked with. */
  pages: Map<string | undefined, { bytes: number }>;
  /** The replies to a server's requests sent so far. */
  replies: number;
  /** Hands the SDK a request's error, carrying `failure`. */
  fail(id: RequestId, failure: unknown): void;
  /** The server answered 404 to a request under the session's id: it ended the session. */
  serverEnded(): void;
};

/** What a request's answer that ends, or is let go, without answering fails with. */
const endedUnanswered = () => new UpstreamFailed('unreachable', UPSTREAM_WORDS.closed);

/**
 * The guard, as the SDK's transport is handed it: no standing GET stream, a DELETE bounded by
 * `LIMITS.closeMs`, the replies to a server's requests held to their budget, and each request's
 * answer watched, so one that fails, or ends without answering, fails its request.
 */
function watched(guarded: typeof fetch, session: Session): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'GET') return new Response(null, { status: 405 });
    if (method === 'DELETE') {
      return guarded(input, { ...init, signal: bounded(init?.signal, LIMITS.closeMs) });
    }
    const outgoing = outgoingOf(init?.body);
    if (outgoing.kind === 'reply') {
      // The relay has nothing to tell a server: past the budget, a reply is answered here.
      if (session.replies >= LIMITS.serverRequests) return new Response(null, { status: 202 });
      session.replies += 1;
      return guarded(input, init);
    }
    const answer = await guarded(input, init);
    if (answer.status === 404 && new Headers(init?.headers).has('mcp-session-id')) {
      session.serverEnded();
    }
    // An error status's body is read by the SDK only for its words, which it never passes on.
    if (outgoing.kind !== 'request' || !answer.ok) return answer;
    const { id } = outgoing;
    if (answer.body === null) {
      setTimeout(() => session.fail(id, endedUnanswered()), 0);
      return answer;
    }
    const page = outgoing.page === null ? undefined : session.pages.get(outgoing.page.cursor);
    const check = isEventStream(answer)
      ? eventChecker(() =>
          session.open.get(id)?.stop(new UpstreamFailed('not_mcp', UPSTREAM_WORDS.notMcp)),
        )
      : undefined;
    const watching = watch(answer.body, {
      read: (chunk) => {
        if (page !== undefined) page.bytes += chunk.byteLength;
        check?.(chunk);
      },
      ended: () => {
        session.open.delete(id);
        // One task on, once the SDK has read the answer's last event: if it held the answer,
        // the request is settled and this finds nothing.
        setTimeout(() => session.fail(id, endedUnanswered()), 0);
      },
      failed: (error) => {
        session.open.delete(id);
        session.fail(id, error);
      },
    });
    session.open.set(id, {
      serverRequests: 0,
      stop: (failure) => {
        session.open.delete(id);
        session.fail(id, failure);
        watching.stop(failure);
      },
    });
    return new Response(watching.stream, { status: answer.status, headers: answer.headers });
  };
}

/** What the SDK reports when an answer is not JSON-RPC: the JSON's or the schema's error. */
const isMalformed = (error: unknown): boolean =>
  error instanceof SyntaxError || (error instanceof Error && error.name === 'ZodError');

const codeOf = (error: TypeError): string | undefined => {
  const cause: unknown = error.cause;
  return isObject(cause) && 'code' in cause && typeof cause.code === 'string'
    ? cause.code
    : undefined;
};

const fromRefusal = (refusal: Refused): UpstreamFailed => {
  if (refusal.reason === 'timeout') return new UpstreamFailed('timeout', UPSTREAM_WORDS.timeout);
  if (refusal.reason === 'too_large') return new UpstreamFailed('too_large', refusal.message);
  // not_https, private_address, redirect: the address leads nowhere the relay goes.
  return new UpstreamFailed('unreachable', refusal.message);
};

/** What an HTTP status the server answered with says. */
function fromStatus(status: number): UpstreamFailed {
  if (status === 401 || status === 403) {
    return new UpstreamFailed('refused', UPSTREAM_WORDS.keyRefused(status), null, status);
  }
  // The SDK's code for an answer that is neither JSON nor an event stream.
  if (status === -1) return new UpstreamFailed('not_mcp', UPSTREAM_WORDS.notMcpContent);
  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) {
    return new UpstreamFailed('unreachable', UPSTREAM_WORDS.serverFailed(status));
  }
  return new UpstreamFailed('not_mcp', UPSTREAM_WORDS.notMcpStatus(status));
}

const REFUSED_AT: Record<Stage, string> = {
  handshake: UPSTREAM_WORDS.handshakeRefused,
  list: UPSTREAM_WORDS.listRefused,
  call: UPSTREAM_WORDS.callRefused,
  read: UPSTREAM_WORDS.readRefused,
};

/** The server's own words in its MCP error, without the SDK's `MCP error <code>: `. */
const serverSaid = (error: McpError): string => error.message.replace(/^MCP error -?\d+: /, '');

/**
 * What a failed request was, in the relay's words. `closedByRelay`: the relay ended the session,
 * which explains only the errors ending it causes (the SDK's `ConnectionClosed`, an abort), never
 * one with a cause of its own. The SDK also ends a session itself as a handshake fails, before it
 * throws, so its own ending explains nothing. `credentials` are what the server was sent, which
 * its words never give back.
 */
function failureOf(
  error: unknown,
  stage: Stage,
  how: { closedByRelay: boolean; endedByServer: boolean },
  credentials: readonly string[],
): UpstreamFailed {
  const { closedByRelay, endedByServer } = how;
  const failure =
    error instanceof McpError && error.data instanceof BrokeOff ? error.data.failure : error;
  if (failure instanceof UpstreamFailed) return failure;
  // The server ended the session: its 404, and every request the ending cut off, say so.
  if (
    endedByServer &&
    ((failure instanceof StreamableHTTPError && failure.code === 404) ||
      (failure instanceof McpError && failure.code === ErrorCode.ConnectionClosed))
  ) {
    return new UpstreamFailed('unreachable', UPSTREAM_WORDS.sessionEnded);
  }
  if (failure instanceof Refused) return fromRefusal(failure);
  if (failure instanceof StreamableHTTPError) return fromStatus(failure.code ?? 0);
  if (failure instanceof McpError) {
    if (failure.code === ErrorCode.RequestTimeout) {
      return new UpstreamFailed('timeout', UPSTREAM_WORDS.timeout);
    }
    if (closedByRelay && failure.code === ErrorCode.ConnectionClosed) return endedUnanswered();
    const said = serverWords(serverSaid(failure), credentials);
    return new UpstreamFailed('server_error', REFUSED_AT[stage], said);
  }
  // What the SDK could not read: no JSON, no JSON-RPC, or not the answer MCP asks for.
  if (isMalformed(failure)) return new UpstreamFailed('not_mcp', UPSTREAM_WORDS.notMcp);
  if (failure instanceof TypeError && failure.message.startsWith('fetch failed')) {
    const code = codeOf(failure);
    if (code === 'ECONNREFUSED') {
      return new UpstreamFailed('unreachable', UPSTREAM_WORDS.connectionRefused);
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME') {
      return new UpstreamFailed('unreachable', UPSTREAM_WORDS.nameNotFound);
    }
    return new UpstreamFailed('unreachable', UPSTREAM_WORDS.unreachable);
  }
  if (closedByRelay) return endedUnanswered();
  // The SDK's other refusals of what a server said (a protocol version it does not speak, an
  // empty handshake).
  return new UpstreamFailed('not_mcp', UPSTREAM_WORDS.notMcp);
}

/** The caller's own reason for stopping, as `fetch` would give it. */
const callersOwn = (signal: AbortSignal): Error => {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException('The request was aborted.', 'AbortError');
};

/** A server's progress, as MCP defines it: what else it sent is not passed on. */
function progressOf(progress: Progress): Progress {
  const heard: Progress = { progress: progress.progress };
  if (progress.total !== undefined) heard.total = progress.total;
  if (typeof progress.message === 'string') heard.message = progress.message;
  return heard;
}

/**
 * Opens MCP sessions with servers through `guarded`, the guard's `fetch` (named for what it is: a
 * value named `fetch` reads as the global one to the boundary test). A process makes one guard
 * and one opener.
 */
export function openUpstream(guarded: typeof fetch): UpstreamOpener {
  return async (target, signal, events) => {
    let url: URL;
    try {
      url = new URL(target.url);
    } catch {
      throw new UpstreamFailed('unreachable', UPSTREAM_WORDS.badAddress);
    }
    const credentials = Object.values(target.headers);
    /** The SDK's session is over (it closed it, or the relay did): nothing more is handed it. */
    let over = false;
    /** The relay ended the session itself. */
    let closedByRelay = false;
    /** The server ended the session (a 404 under its id). */
    let endedByServer = false;
    /** The handshake is done: from now on the opener hears the session end. */
    let connected = false;
    let endHeard = false;
    /** Tells the opener, once, that the session is over, unless the relay ended it. */
    const ended = (): void => {
      if (!connected || closedByRelay || endHeard) return;
      endHeard = true;
      // A task on, once the SDK has settled the request that found it out.
      setTimeout(() => events?.ended?.(), 0);
    };
    const session: Session = {
      open: new Map(),
      pages: new Map(),
      replies: 0,
      fail: (id, failure) => {
        if (over) return;
        // Handed to the SDK as the server's error answer to that request, with the failure as
        // its data: no server can send a `BrokeOff`.
        transport.onmessage?.({
          jsonrpc: '2.0',
          id,
          error: {
            code: ErrorCode.ConnectionClosed,
            message: 'The answer did not answer.',
            data: new BrokeOff(failure),
          },
        });
      },
      serverEnded: () => {
        endedByServer = true;
        ended();
      },
    };
    const client = new Client(CLIENT, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(url, {
      fetch: watched(guarded, session),
      requestInit: { headers: target.headers },
      reconnectionOptions: NO_RECONNECTING,
    });
    // Heard before the SDK hears it (it calls a handler set before it connects first): a request
    // of the server's counts against every answer open, as one of them carried it.
    transport.onmessage = (message) => {
      if (!isServerRequest(message)) return;
      for (const answer of [...session.open.values()]) {
        answer.serverRequests += 1;
        if (answer.serverRequests > LIMITS.serverRequests) {
          answer.stop(new UpstreamFailed('not_mcp', UPSTREAM_WORDS.tooManyRequests));
        }
      }
    };
    // Nothing is logged here: the SDK's errors can quote what a server sent. What it could not
    // read has failed its own request already: an event by `eventChecker`, a JSON answer by its
    // send.
    client.onerror = () => undefined;
    client.onclose = () => {
      over = true;
      ended();
    };
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      if (!closedByRelay) events?.toolsChanged?.();
    });

    /** `work`, held to `ms` and the caller's `signal`, its failure in the relay's words. */
    const within = async <T>(
      ms: number,
      callers: AbortSignal | undefined,
      stage: Stage,
      work: (options: { signal: AbortSignal; timeout: number }) => Promise<T>,
    ): Promise<T> => {
      const deadline = AbortSignal.timeout(ms);
      const both = callers === undefined ? deadline : AbortSignal.any([deadline, callers]);
      try {
        return await work({ signal: both, timeout: ms });
      } catch (error) {
        if (callers?.aborted === true) throw callersOwn(callers);
        if (deadline.aborted) throw new UpstreamFailed('timeout', UPSTREAM_WORDS.timeout);
        throw failureOf(error, stage, { closedByRelay, endedByServer }, credentials);
      }
    };

    /**
     * Ends a session the server issued, by a DELETE of the relay's own within `LIMITS.closeMs`:
     * the SDK's own `terminateSession` sends nothing once its transport is closed, as it is when a
     * handshake fails.
     */
    const endIssuedSession = async (): Promise<void> => {
      const issued = transport.sessionId;
      if (issued === undefined) return;
      // As the SDK's own requests carry them: its headers, then the credential's.
      const headers = new Headers({ 'mcp-session-id': issued });
      const version = transport.protocolVersion;
      if (version !== undefined) headers.set('mcp-protocol-version', version);
      for (const [name, value] of Object.entries(target.headers)) headers.set(name, value);
      const answer = await guarded(url, {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(LIMITS.closeMs),
      }).catch(() => undefined);
      await answer?.body?.cancel().catch(() => undefined);
    };

    // The handshake: `initialize`, then `notifications/initialized`, which no request option
    // bounds, so the transport is closed when the time runs out.
    try {
      await within(LIMITS.connectMs, signal, 'handshake', async (options) => {
        const stop = () => {
          closedByRelay = true;
          void transport.close();
        };
        options.signal.addEventListener('abort', stop, { once: true });
        try {
          await client.connect(transport, options);
        } finally {
          options.signal.removeEventListener('abort', stop);
        }
      });
    } catch (error) {
      closedByRelay = true;
      await client.close().catch(() => undefined);
      await endIssuedSession();
      throw error;
    }
    connected = true;

    let closing: Promise<void> | undefined;
    const upstream: Upstream = {
      async list(callers) {
        // A server that offers no tools lists none, and is not asked.
        if (client.getServerCapabilities()?.tools === undefined) return [];
        return within(LIMITS.connectMs, callers, 'list', async (options) => {
          const tally = tallyTools();
          const tools: ToolDefinition[] = [];
          const cursors = new Set<string>();
          let cursor: string | undefined;
          do {
            // What this page's answer holds as it arrives, counted toward the list's size.
            const asked = cursor;
            const page = { bytes: 0 };
            session.pages.set(asked, page);
            try {
              const answer = await client.request(
                { method: 'tools/list', params: asked === undefined ? {} : { cursor: asked } },
                ListToolsResultSchema,
                options,
              );
              const problem = tally.add(answer.tools, page.bytes);
              if (problem !== null) throw new UpstreamFailed('too_large', tooLargeWords(problem));
              for (const tool of answer.tools) tools.push(tool);
              cursor = answer.nextCursor;
            } finally {
              session.pages.delete(asked);
            }
            if (cursor !== undefined) {
              if (cursors.has(cursor)) throw new UpstreamFailed('not_mcp', UPSTREAM_WORDS.looped);
              cursors.add(cursor);
            }
          } while (cursor !== undefined);
          return tools;
        });
      },

      async call(name, args, callers, onProgress): Promise<CallResult> {
        if (args !== undefined && !isObject(args)) {
          throw new TypeError('A tool’s arguments are an object, or none.');
        }
        // Asked for only when the caller hears it: the SDK then puts its own token on the call.
        const onprogress =
          onProgress === undefined
            ? undefined
            : (progress: Progress) => onProgress(progressOf(progress));
        return within(LIMITS.callMs, callers, 'call', (options) =>
          client.request(
            {
              method: 'tools/call',
              params: args === undefined ? { name } : { name, arguments: { ...args } },
            },
            CallToolResultSchema,
            onprogress === undefined ? options : { ...options, onprogress },
          ),
        );
      },

      async read(uri, callers): Promise<ReadResult> {
        // An app's document, read as a list is: through the guard, within the list's time. A
        // server that offers no resources is asked all the same, as the agent's CLI would ask it,
        // and answers with its own error.
        return within(LIMITS.connectMs, callers, 'read', (options) =>
          client.request(
            { method: 'resources/read', params: { uri } },
            ReadResourceResultSchema,
            options,
          ),
        );
      },

      close() {
        closing ??= (async () => {
          // A server that issued a session hears it end (`DELETE`, within `LIMITS.closeMs`),
          // unless it ended it itself; then every request and stream still open is stopped.
          if (!over && !endedByServer) {
            await transport.terminateSession().catch(() => undefined);
          }
          closedByRelay = true;
          await client.close().catch(() => undefined);
        })();
        return closing;
      },
    };
    return upstream;
  };
}
