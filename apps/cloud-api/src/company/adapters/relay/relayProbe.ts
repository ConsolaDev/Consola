import type { ProbeAnswer, RelayProbe } from '../../application/connectionPorts.js';
import type { McpTool } from '../../domain/mcpConnections.js';
import type { Log } from '../../application/ports.js';

/** Where the relay's internal door reads a server's tools. */
export const RELAY_PROBE_PATH = '/internal/probe';

/**
 * How long the app waits for the relay to read a server's tools, in milliseconds: past the
 * relay's own connect timeout, so its answer of why arrives.
 */
export const RELAY_PROBE_TIMEOUT_MS = 15_000;

/** The most of the relay's answer the app reads, in bytes: past the relay's cap on a tool list. */
const ANSWER_MAX_BYTES = 4 * 1024 * 1024;

type FailureKind = Exclude<ProbeAnswer['kind'], 'tools' | 'relay_unavailable'>;
const FAILURE_KINDS: ReadonlySet<string> = new Set<FailureKind>([
  'unreachable',
  'unauthorized',
  'refused',
  'not_mcp',
  'too_large',
]);
const isFailureKind = (kind: string): kind is FailureKind => FAILURE_KINDS.has(kind);
const HASH = /^[0-9a-f]{64}$/;
/**
 * The most of a tool the app reads, in characters. The relay uses the same numbers (and answers a
 * longer list `too_large`), so what a person reviews is what an agent gets: a tool past them makes
 * the whole answer unreadable here, never cut.
 */
export const TOOL_NAME_MAX = 128;
export const TOOL_TITLE_MAX = 200;
export const TOOL_DESCRIPTION_MAX = 10_000;
/** A failure's words, cut: the relay's own, kept for the page. */
const MESSAGE_MAX = 500;
const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);
const UNAVAILABLE = { kind: 'relay_unavailable' } as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Where the probe gets the ID token the platform in front of the relay's internal door asks of
 * the app (Cloud Run's `X-Serverless-Authorization`), or why it has none, in words for a log line
 * that quote no token or header. It never throws.
 */
export type IdTokens = {
  idToken(): Promise<{ ok: true; token: string } | { ok: false; why: string; err?: unknown }>;
};

/** The header Cloud Run reads a caller's ID token from, leaving `Authorization` to the relay. */
export const SERVERLESS_AUTHORIZATION = 'x-serverless-authorization';

/** The answer's text, or null when it is longer than `max` bytes or cannot be read. */
export async function boundedText(response: Response, max: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (reader === undefined) return '';
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return null;
  }
}

function readTool(value: unknown): McpTool | null {
  if (!isRecord(value) || typeof value.name !== 'string') return null;
  if (value.name === '' || value.name.length > TOOL_NAME_MAX) return null;
  if (typeof value.readOnly !== 'boolean' || !('inputSchema' in value)) return null;
  if (value.title !== undefined) {
    if (typeof value.title !== 'string' || value.title.length > TOOL_TITLE_MAX) return null;
  }
  if (value.description !== undefined) {
    if (typeof value.description !== 'string') return null;
    if (value.description.length > TOOL_DESCRIPTION_MAX) return null;
  }
  const tool: McpTool = {
    name: value.name,
    inputSchema: value.inputSchema,
    readOnly: value.readOnly,
  };
  if (value.title !== undefined) tool.title = value.title;
  if (value.description !== undefined) tool.description = value.description;
  return tool;
}

/**
 * What the internal door answered, as the probe's port says it: the tools and their hash (each
 * tool's name, title, description, input schema and whether it is read-only, nothing more), or a
 * failure with the relay's words. Names are 1 to 128 characters and unique, a title is at most 200
 * characters and a description 10 000; a tool past a limit, a name out of range or twice is no
 * answer, never cut. A failure's message is cut to 500. Null for anything else.
 */
export function readProbeAnswer(value: unknown): ProbeAnswer | null {
  if (!isRecord(value) || typeof value.kind !== 'string') return null;
  if (value.kind === 'tools') {
    if (!Array.isArray(value.tools) || typeof value.toolsHash !== 'string') return null;
    if (!HASH.test(value.toolsHash)) return null;
    const tools: McpTool[] = [];
    for (const each of value.tools as unknown[]) {
      const tool = readTool(each);
      if (tool === null) return null;
      tools.push(tool);
    }
    // Two tools of one name cannot be told apart by a grant or a call: the answer is no answer.
    if (new Set(tools.map((tool) => tool.name)).size !== tools.length) return null;
    return { kind: 'tools', tools, toolsHash: value.toolsHash };
  }
  if (isFailureKind(value.kind) && typeof value.message === 'string') {
    return { kind: value.kind, message: cut(value.message, MESSAGE_MAX) };
  }
  return null;
}

/**
 * The relay's internal door over `fetch`: `POST <internalUrl>/internal/probe` with
 * `Authorization: Bearer <RELAY_SECRET>` and `{ url, headers }` (the server's address and the
 * headers that carry its credential), answered 200 with a probe answer as JSON (`readProbeAnswer`).
 * It is the app's one call out for MCP, and only to the configured `RELAY_INTERNAL_URL`: the app
 * never connects to a server itself. A redirect is never followed, the answer is read up to
 * `ANSWER_MAX_BYTES`, and the call gives up after `timeoutMs`. Every failure (no answer in time,
 * a redirect, another status, an answer too large, unreadable or of another shape) is
 * `relay_unavailable`, and `log` hears why at `warn`, in a line that quotes nothing the relay sent
 * (not the address, the headers, the credential or the answer), with a failed call's cause as
 * `err`.
 *
 * With `idTokens` (`RELAY_INTERNAL_ID_TOKEN=google`, a relay on Cloud Run that only the API's
 * service account may invoke), every call also carries `X-Serverless-Authorization: Bearer <ID
 * token>`, which Cloud Run checks and `Authorization` passes through to the relay unchanged. With
 * no token to send, the call is not made: `relay_unavailable`, and `log` hears why.
 */
export function createRelayProbe(options: {
  internalUrl: string;
  secret: string;
  idTokens?: IdTokens;
  timeoutMs?: number;
  log: Log;
}): RelayProbe {
  const timeoutMs = options.timeoutMs ?? RELAY_PROBE_TIMEOUT_MS;
  const endpoint = new URL(RELAY_PROBE_PATH, options.internalUrl);
  const { idTokens } = options;
  const unavailable = (why: string, fields?: { err: unknown }) => {
    options.log.warn(
      `The relay's internal door ${why}, so the server's tools were not read.`,
      fields,
    );
    return UNAVAILABLE;
  };
  /** Why the door refused the call, in words that say whose refusal it may be. */
  const refusal = (status: number): string => {
    if (status === 401) {
      return idTokens
        ? "answered 401: Cloud Run refused the API's ID token, or the relay and the API hold different RELAY_SECRETs"
        : 'refused RELAY_SECRET (401): the relay and the API hold different secrets';
    }
    if (status === 403 && idTokens) {
      return "answered 403: Cloud Run does not let the API's service account invoke it (it needs roles/run.invoker)";
    }
    return `answered ${status}`;
  };
  return {
    async probe(target) {
      const signed: Record<string, string> = {};
      if (idTokens) {
        const got = await idTokens.idToken();
        if (!got.ok) {
          return unavailable(
            `was not called: the API has no Google ID token for it (${got.why})`,
            got.err === undefined ? undefined : { err: got.err },
          );
        }
        signed[SERVERLESS_AUTHORIZATION] = `Bearer ${got.token}`;
      }
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${options.secret}`,
            ...signed,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({ url: target.url, headers: target.headers }),
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        return unavailable('could not be reached in time, or answered with a redirect', {
          err: error,
        });
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        return unavailable(refusal(response.status));
      }
      const text = await boundedText(response, ANSWER_MAX_BYTES);
      if (text === null) return unavailable('answered more than the app reads, or broke off');
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        return unavailable('answered what is no JSON');
      }
      return readProbeAnswer(value) ?? unavailable('answered what is no probe answer');
    },
  };
}
