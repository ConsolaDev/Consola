import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  CallToolResultSchema,
  ErrorCode,
  ListToolsResultSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import type { RequestId } from '@modelcontextprotocol/sdk/types.js';
import type { CallResult, Upstream, UpstreamOpener } from '../../application/ports.js';
import { LIMITS } from '../../domain/limits.js';
import { Refused } from '../../domain/refused.js';
import { tallyTools } from '../../domain/tools.js';
import type { ToolDefinition } from '../../domain/tools.js';
import { UPSTREAM_WORDS, UpstreamFailed, tooLargeWords } from '../../domain/words.js';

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
 * **An answer that breaks off.** The SDK reads an event stream apart from the request it answers,
 * so a stream the guard cuts (past its cap or its time) or that breaks would leave the request
 * waiting for its time to run out, and one that carries what is not JSON-RPC only reaches
 * `onerror`. `watched` knows which request each answer is for (its JSON-RPC id), and hands the
 * SDK that request's error at once, carrying the failure (`BrokeOff`), so a request fails with
 * what happened, as soon as it does.
 */

/** A request's answer that broke off, with why: the error the SDK is handed for that request. */
class BrokeOff {
  constructor(readonly failure: unknown) {}
}

type Stage = 'handshake' | 'list' | 'call';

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

/** The JSON-RPC id of the request a POST carries, or undefined for a notification or a reply. */
function requestIdOf(body: unknown): RequestId | undefined {
  if (typeof body !== 'string') return undefined;
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!isObject(message) || !('method' in message) || typeof message.method !== 'string') {
    return undefined;
  }
  if (!('id' in message)) return undefined;
  return typeof message.id === 'number' || typeof message.id === 'string' ? message.id : undefined;
}

/** `body`, read on demand, saying when it ends and how it fails. */
function watch(
  body: ReadableStream<Uint8Array>,
  hooks: { ended(): void; failed(error: unknown): void },
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let step: ReadableStreamReadResult<Uint8Array>;
        try {
          step = await reader.read();
        } catch (error) {
          controller.error(error);
          hooks.ended();
          hooks.failed(error);
          return;
        }
        if (step.done) {
          controller.close();
          hooks.ended();
          return;
        }
        controller.enqueue(step.value);
      },
      async cancel(reason) {
        hooks.ended();
        await reader.cancel(reason).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

/** `signal`, ending too after `ms`. */
const bounded = (signal: AbortSignal | null | undefined, ms: number): AbortSignal =>
  signal == null ? AbortSignal.timeout(ms) : AbortSignal.any([signal, AbortSignal.timeout(ms)]);

/**
 * The guard, as the SDK's transport is handed it: no standing GET stream, a DELETE bounded by
 * `LIMITS.closeMs`, and each request's answer watched, so one that breaks off fails its request
 * (`brokeOff`). `streaming` holds the requests whose answer is an event stream still open.
 */
function watched(
  guarded: typeof fetch,
  hooks: { brokeOff(id: RequestId, failure: unknown): void; streaming: Set<RequestId> },
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'GET') return new Response(null, { status: 405 });
    if (method === 'DELETE') {
      return guarded(input, { ...init, signal: bounded(init?.signal, LIMITS.closeMs) });
    }
    const answer = await guarded(input, init);
    const id = requestIdOf(init?.body);
    // An error status's body is read by the SDK only for its words, which it never passes on.
    if (id === undefined || answer.body === null || !answer.ok) return answer;
    const stream = (answer.headers.get('content-type') ?? '').includes('text/event-stream');
    if (stream) hooks.streaming.add(id);
    const body = watch(answer.body, {
      ended: () => hooks.streaming.delete(id),
      failed: (error) => hooks.brokeOff(id, error),
    });
    return new Response(body, { status: answer.status, headers: answer.headers });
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
    return new UpstreamFailed('refused', UPSTREAM_WORDS.keyRefused(status));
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
};

/** The server's own words in its MCP error, without the SDK's `MCP error <code>: `. */
const serverSaid = (error: McpError): string => error.message.replace(/^MCP error -?\d+: /, '');

/**
 * What a failed request was, in the relay's words. `ended`: the session had closed, which explains
 * only the errors closing causes (the SDK's `ConnectionClosed`, an abort), never one with a cause
 * of its own: the SDK closes the session itself as a handshake fails, before it throws.
 */
function failureOf(error: unknown, stage: Stage, ended: boolean): UpstreamFailed {
  const failure =
    error instanceof McpError && error.data instanceof BrokeOff ? error.data.failure : error;
  if (failure instanceof UpstreamFailed) return failure;
  if (failure instanceof Refused) return fromRefusal(failure);
  if (failure instanceof StreamableHTTPError) return fromStatus(failure.code ?? 0);
  if (failure instanceof McpError) {
    if (failure.code === ErrorCode.RequestTimeout) {
      return new UpstreamFailed('timeout', UPSTREAM_WORDS.timeout);
    }
    if (ended && failure.code === ErrorCode.ConnectionClosed) {
      return new UpstreamFailed('unreachable', UPSTREAM_WORDS.closed);
    }
    return new UpstreamFailed('server_error', REFUSED_AT[stage], serverSaid(failure));
  }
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
  if (ended) return new UpstreamFailed('unreachable', UPSTREAM_WORDS.closed);
  // What the SDK refuses to read (no JSON, no JSON-RPC, a protocol it does not speak).
  return new UpstreamFailed('not_mcp', UPSTREAM_WORDS.notMcp);
}

/** The caller's own reason for stopping, as `fetch` would give it. */
const callersOwn = (signal: AbortSignal): Error => {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException('The request was aborted.', 'AbortError');
};

/**
 * Opens MCP sessions with servers through `guarded`, the guard's `fetch` (named for what it is: a
 * value named `fetch` reads as the global one to the boundary test). A process makes one guard
 * and one opener.
 */
export function openUpstream(guarded: typeof fetch): UpstreamOpener {
  return async (target, signal) => {
    let url: URL;
    try {
      url = new URL(target.url);
    } catch {
      throw new UpstreamFailed('unreachable', UPSTREAM_WORDS.badAddress);
    }
    let ended = false;
    const streaming = new Set<RequestId>();
    const client = new Client(CLIENT, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(url, {
      fetch: watched(guarded, {
        streaming,
        // Handed to the SDK as the server's error answer to that request, with the failure
        // as its data: no server can send a `BrokeOff`.
        brokeOff: (id, failure) => {
          if (ended) return;
          transport.onmessage?.({
            jsonrpc: '2.0',
            id,
            error: {
              code: ErrorCode.ConnectionClosed,
              message: 'The answer broke off.',
              data: new BrokeOff(failure),
            },
          });
        },
      }),
      requestInit: { headers: target.headers },
      reconnectionOptions: NO_RECONNECTING,
    });
    // Nothing is logged here: the SDK's errors can quote what a server sent. An event stream that
    // carries what is not JSON-RPC fails the requests whose stream is open.
    client.onerror = (error) => {
      if (!isMalformed(error)) return;
      const notMcp = new UpstreamFailed('not_mcp', UPSTREAM_WORDS.notMcp);
      for (const id of [...streaming]) {
        transport.onmessage?.({
          jsonrpc: '2.0',
          id,
          error: {
            code: ErrorCode.ConnectionClosed,
            message: 'Not JSON-RPC.',
            data: new BrokeOff(notMcp),
          },
        });
      }
    };
    client.onclose = () => {
      ended = true;
    };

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
        throw failureOf(error, stage, ended);
      }
    };

    // The handshake: `initialize`, then `notifications/initialized`, which no request option
    // bounds, so the transport is closed when the time runs out.
    try {
      await within(LIMITS.connectMs, signal, 'handshake', async (options) => {
        const stop = () => void transport.close();
        options.signal.addEventListener('abort', stop, { once: true });
        try {
          await client.connect(transport, options);
        } finally {
          options.signal.removeEventListener('abort', stop);
        }
      });
    } catch (error) {
      ended = true;
      await client.close().catch(() => undefined);
      throw error;
    }

    let closing: Promise<void> | undefined;
    const upstream: Upstream = {
      async list(callers) {
        // A server that offers no tools lists none, and is not asked.
        if (client.getServerCapabilities()?.tools === undefined) return [];
        return within(LIMITS.connectMs, callers, 'list', async (options) => {
          const tally = tallyTools();
          const tools: ToolDefinition[] = [];
          let cursor: string | undefined;
          do {
            const page = await client.request(
              { method: 'tools/list', params: cursor === undefined ? {} : { cursor } },
              ListToolsResultSchema,
              options,
            );
            const problem = tally.add(page.tools);
            if (problem !== null) throw new UpstreamFailed('too_large', tooLargeWords(problem));
            for (const tool of page.tools) tools.push(tool);
            cursor = page.nextCursor;
          } while (cursor !== undefined);
          return tools;
        });
      },

      async call(name, args, callers): Promise<CallResult> {
        if (args !== undefined && !isObject(args)) {
          throw new TypeError('A tool’s arguments are an object, or none.');
        }
        return within(LIMITS.callMs, callers, 'call', (options) =>
          client.request(
            {
              method: 'tools/call',
              params: args === undefined ? { name } : { name, arguments: { ...args } },
            },
            CallToolResultSchema,
            options,
          ),
        );
      },

      close() {
        closing ??= (async () => {
          // A server that issued a session hears it end (`DELETE`, within `LIMITS.closeMs`);
          // then every request and stream still open is stopped.
          if (!ended) await transport.terminateSession().catch(() => undefined);
          ended = true;
          await client.close().catch(() => undefined);
        })();
        return closing;
      },
    };
    return upstream;
  };
}
