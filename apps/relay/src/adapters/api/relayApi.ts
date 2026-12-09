import createClient from 'openapi-fetch';
import type {
  CallReport,
  Log,
  LogFields,
  ReportAnswer,
  ResolveAnswer,
  ResolvePort,
  RunReach,
} from '../../application/ports.js';
import { isCredentialHeaders } from '../../domain/calls.js';
import { LIMITS } from '../../domain/limits.js';
import type { paths } from './apiContract.js';

/**
 * The API's relay routes (`apps/cloud-api`, "The relay"), through an `openapi-fetch` client typed
 * by the API's contract (`apiContract.ts`), with `RELAY_SECRET` as bearer token. The one
 * connection out that is not the guard's: it goes to `API_URL` alone, with the global `fetch`.
 *
 * - **A redirect is never followed**, so the secret, and a run's token, go to the API alone.
 * - **Every answer is read strictly**, since the types check nothing that arrives: a resolve is
 *   exactly the API's `RelayResolve`, with a credential's headers (`isCredentialHeaders`) and an
 *   `until` as the API writes it; anything else is `unavailable`, which grants nothing.
 * - **A report's start is ISO 8601 UTC**, as `toISOString` writes it: the API refuses any other.
 * - **Nothing logs a token, the secret or a credential**: a line names a route and a status, with
 *   the failure's cause as `err` when the API did not answer, and is said when what is wrong
 *   changes, not on every request.
 */

/** How long the relay waits for the API, in milliseconds: a resolve holds an agent's request. */
export const API_CALL_TIMEOUT_MS = 5000;

/** The most of an answer the relay reads: a resolve is short. */
const ANSWER_MAX_BYTES = 64 * 1024;
const ID_MAX = 128;
const URL_MAX = 2048;
const UNTIL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const AUTH_KINDS = ['api_key', 'oauth', 'client_credentials'] as const;
/** `auth` is left out by an API from before it: deploying the relay first changes nothing. */
const RESOLVE_FIELDS = [
  'connectionId',
  'factoryId',
  'headers',
  'sessionId',
  'tools',
  'until',
  'url',
  'workspaceId',
] as const;

/** What JSON calls an object. */
const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= ID_MAX;

/** The resolve in `body`, read up to `ANSWER_MAX_BYTES` and strictly (`readReach`), or null. */
async function reachOf(
  body: ReadableStream<Uint8Array> | null | undefined,
): Promise<RunReach | null> {
  const reader = body?.getReader();
  if (reader === undefined) return null;
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > ANSWER_MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return readReach(JSON.parse(text + decoder.decode()));
  } catch {
    return null;
  }
}

/** The run a 410 names (`RelayEnded`), or null when it names none this reads. */
function readEnded(value: unknown): { workspaceId: string; sessionId: string } | null {
  if (!isObject(value) || !('workspaceId' in value) || !('sessionId' in value)) return null;
  const { workspaceId, sessionId } = value;
  return isId(workspaceId) && isId(sessionId) ? { workspaceId, sessionId } : null;
}

/** A resolve's answer as the API's `RelayResolve` is, or null. */
function readReach(value: unknown): RunReach | null {
  if (!isObject(value)) return null;
  const keys = Object.keys(value)
    .filter((key) => key !== 'auth')
    .sort();
  if (keys.length !== RESOLVE_FIELDS.length || keys.some((key, at) => key !== RESOLVE_FIELDS[at])) {
    return null;
  }
  if (
    !(
      'sessionId' in value &&
      'workspaceId' in value &&
      'factoryId' in value &&
      'connectionId' in value &&
      'url' in value &&
      'headers' in value &&
      'tools' in value &&
      'until' in value
    )
  ) {
    return null;
  }
  const { sessionId, workspaceId, factoryId, connectionId, url, headers, tools, until } = value;
  if (!isId(sessionId) || !isId(workspaceId) || !isId(factoryId) || !isId(connectionId)) {
    return null;
  }
  if (typeof url !== 'string' || url === '' || url.length > URL_MAX) return null;
  if (!isCredentialHeaders(headers)) return null;
  if (!Array.isArray(tools) || tools.length === 0 || tools.length > LIMITS.tools) return null;
  const names: string[] = [];
  for (const tool of tools as unknown[]) {
    if (typeof tool !== 'string' || tool === '' || tool.length > LIMITS.toolNameChars) return null;
    names.push(tool);
  }
  const said = 'auth' in value ? value.auth : undefined;
  const auth = AUTH_KINDS.find((kind) => kind === said) ?? null;
  if (said !== undefined && auth === null) return null;
  if (typeof until !== 'string' || !UNTIL.test(until)) return null;
  const untilMs = Date.parse(until);
  if (!Number.isFinite(untilMs)) return null;
  return {
    sessionId,
    workspaceId,
    factoryId,
    connectionId,
    url,
    headers: { ...headers },
    tools: names,
    auth,
    untilMs,
  };
}

export function createRelayApi(options: {
  apiUrl: string;
  secret: string;
  log: Log;
  timeoutMs?: number;
}): ResolvePort {
  const timeoutMs = options.timeoutMs ?? API_CALL_TIMEOUT_MS;
  const client = createClient<paths>({ baseUrl: options.apiUrl });
  const asRelay = () => ({
    headers: { authorization: `Bearer ${options.secret}`, accept: 'application/json' },
    redirect: 'error' as const,
    signal: AbortSignal.timeout(timeoutMs),
    parseAs: 'stream' as const,
  });

  /**
   * What was last wrong with each route, so a line is said once, as it changes: a warning, or an
   * error where the two apps disagree (a secret, an answer's shape).
   */
  const wrong = new Map<string, string>();
  const say = (
    route: string,
    problem: string | null,
    level: 'warn' | 'error' = 'warn',
    fields?: LogFields,
  ): void => {
    if (problem === null) {
      wrong.delete(route);
      return;
    }
    if (wrong.get(route) === problem) return;
    wrong.set(route, problem);
    options.log[level](`the API ${problem}`, fields);
  };
  const sayStatus = (route: string, status: number): void => {
    if (status === 401) {
      say(route, `answered a ${route} 401: its RELAY_SECRET and the relay’s differ`, 'error');
    } else say(route, `answered a ${route} ${status}`);
  };

  return {
    async resolve(token, server, refused): Promise<ResolveAnswer> {
      let response: Response;
      // What an answer that is no 200 says: the client has read it, as JSON when it is.
      let said: unknown;
      try {
        ({ response, error: said } = await client.POST('/api/relay/resolve', {
          body: { token, server, ...(refused === undefined ? {} : { refused }) },
          ...asRelay(),
        }));
      } catch (error) {
        say('resolve', 'did not answer a resolve', 'warn', { err: error });
        return { kind: 'unavailable' };
      }
      if (response.status === 410) {
        // Ended whatever it says: the run it names only says whose other tokens end too.
        say('resolve', null);
        return { kind: 'ended', run: readEnded(said) };
      }
      if (response.status === 404) {
        say('resolve', null);
        return { kind: 'unknown' };
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        sayStatus('resolve', response.status);
        return { kind: 'unavailable' };
      }
      const answer = await reachOf(response.body);
      if (answer === null) {
        say('resolve', 'answered a resolve with what is no resolve', 'error');
        return { kind: 'unavailable' };
      }
      say('resolve', null);
      return { kind: 'resolved', answer };
    },

    async report(calls: readonly CallReport[]): Promise<ReportAnswer> {
      let response: Response;
      try {
        ({ response } = await client.POST('/api/relay/calls', {
          body: {
            calls: calls.map((call) => ({
              workspaceId: call.workspaceId,
              sessionId: call.sessionId,
              connectionId: call.connectionId,
              server: call.server,
              tool: call.tool,
              startedAt: new Date(call.startedAtMs).toISOString(),
              durationMs: Math.max(0, Math.round(call.durationMs)),
              outcome: call.outcome,
              refusal: call.refusal,
              responseBytes: Math.max(0, Math.round(call.responseBytes)),
              liveHash: call.liveHash,
            })),
          },
          ...asRelay(),
        }));
      } catch (error) {
        say('report', 'did not answer a report', 'warn', { err: error });
        return 'unavailable';
      }
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 204) {
        say('report', null);
        return 'recorded';
      }
      sayStatus('report', response.status);
      return response.status === 400 ? 'refused' : 'unavailable';
    },
  };
}
