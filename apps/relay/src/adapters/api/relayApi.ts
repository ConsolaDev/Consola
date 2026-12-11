import createClient from 'openapi-fetch';
import type {
  CallReport,
  Log,
  LogFields,
  ReportAnswer,
  ResolveAnswer,
  ResolvePort,
  RunReach,
  SessionReach,
  SessionResolveAnswer,
  SessionResolvePort,
  SessionResolveTarget,
} from '../../application/ports.js';
import { isCredentialHeaders } from '../../domain/calls.js';
import { LIMITS } from '../../domain/limits.js';
import type { paths } from './apiContract.js';

export type RelayApi = ResolvePort & SessionResolvePort;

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
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const REPOSITORY = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;
const SECRET_VALUE = /^[\x21-\x7e]{1,8192}$/;
const MODEL_RESOLVE_FIELDS = [
  'apiKey',
  'harness',
  'sessionId',
  'target',
  'until',
  'workspaceId',
] as const;
const GIT_RESOLVE_FIELDS = [
  'expiresAt',
  'repository',
  'sessionId',
  'target',
  'token',
  'until',
  'workspaceId',
] as const;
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

/** Reads a capped JSON body from an API response and parses it with `parse`, or null. */
async function readCappedJson<T>(
  body: ReadableStream<Uint8Array> | null | undefined,
  parse: (value: unknown) => T | null,
): Promise<T | null> {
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
    return parse(JSON.parse(text + decoder.decode()));
  } catch {
    return null;
  }
}

/** The resolve in `body`, read up to `ANSWER_MAX_BYTES` and strictly (`readReach`), or null. */
const reachOf = (body: ReadableStream<Uint8Array> | null | undefined): Promise<RunReach | null> =>
  readCappedJson(body, readReach);

/** Parses an ISO 8601 UTC timestamp strictly, or null. */
function parseIsoUtc(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_UTC.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Whether sorted keys match `expected` exactly. */
function hasExactKeys(keys: readonly string[], expected: readonly string[]): boolean {
  return keys.length === expected.length && keys.every((key, at) => key === expected[at]);
}

/** A session resolve answer (`RelayModelResolve | RelayGitResolve`), checked field by field. */
function readSessionReach(
  value: unknown,
  expectedTarget: SessionResolveTarget,
): SessionReach | null {
  if (!isObject(value) || !('target' in value)) return null;
  const sortedKeys = Object.keys(value).sort();
  if (expectedTarget === 'model') {
    if (!hasExactKeys(sortedKeys, MODEL_RESOLVE_FIELDS)) return null;
    if (
      !(
        'sessionId' in value &&
        'workspaceId' in value &&
        'harness' in value &&
        'apiKey' in value &&
        'until' in value
      )
    ) {
      return null;
    }
    const { target, sessionId, workspaceId, harness, apiKey, until } = value;
    if (target !== 'model') return null;
    if (!isId(sessionId) || !isId(workspaceId)) return null;
    if (harness !== 'claude' && harness !== 'codex') return null;
    if (typeof apiKey !== 'string' || !SECRET_VALUE.test(apiKey)) return null;
    const untilMs = parseIsoUtc(until);
    if (untilMs === null) return null;
    return { target: 'model', sessionId, workspaceId, harness, apiKey, untilMs };
  }
  if (!hasExactKeys(sortedKeys, GIT_RESOLVE_FIELDS)) return null;
  if (
    !(
      'sessionId' in value &&
      'workspaceId' in value &&
      'repository' in value &&
      'token' in value &&
      'expiresAt' in value &&
      'until' in value
    )
  ) {
    return null;
  }
  const { target, sessionId, workspaceId, repository, token, expiresAt, until } = value;
  if (target !== 'git') return null;
  if (!isId(sessionId) || !isId(workspaceId)) return null;
  if (typeof repository !== 'string' || !REPOSITORY.test(repository)) return null;
  if (typeof token !== 'string' || !SECRET_VALUE.test(token)) return null;
  const expiresAtMs = parseIsoUtc(expiresAt);
  const untilMs = parseIsoUtc(until);
  if (expiresAtMs === null || untilMs === null) return null;
  return { target: 'git', sessionId, workspaceId, repository, token, expiresAtMs, untilMs };
}

const sessionReachOf = (
  body: ReadableStream<Uint8Array> | null | undefined,
  expectedTarget: SessionResolveTarget,
): Promise<SessionReach | null> =>
  readCappedJson(body, (value) => readSessionReach(value, expectedTarget));

/** A resolve's answer as the API's `RelayResolve` is, or null. */
function readReach(value: unknown): RunReach | null {
  if (!isObject(value)) return null;
  const keys = Object.keys(value).sort();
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
    untilMs,
  };
}

export function createRelayApi(options: {
  apiUrl: string;
  secret: string;
  log: Log;
  timeoutMs?: number;
}): RelayApi {
  const timeoutMs = options.timeoutMs ?? API_CALL_TIMEOUT_MS;
  const client = createClient<paths>({ baseUrl: options.apiUrl });
  const asRelay = (callerSignal?: AbortSignal) => ({
    headers: { authorization: `Bearer ${options.secret}`, accept: 'application/json' },
    redirect: 'error' as const,
    signal:
      callerSignal === undefined
        ? AbortSignal.timeout(timeoutMs)
        : AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)]),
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
    async resolve(token, server): Promise<ResolveAnswer> {
      let response: Response;
      try {
        ({ response } = await client.POST('/api/relay/resolve', {
          body: { token, server },
          ...asRelay(),
        }));
      } catch (error) {
        say('resolve', 'did not answer a resolve', 'warn', { err: error });
        return { kind: 'unavailable' };
      }
      if (response.status === 404 || response.status === 410) {
        await response.body?.cancel().catch(() => undefined);
        say('resolve', null);
        return { kind: response.status === 404 ? 'unknown' : 'ended' };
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

    async resolveSession(token, target, signal): Promise<SessionResolveAnswer> {
      let response: Response;
      try {
        ({ response } = await client.POST('/api/relay/session/resolve', {
          body: { token, target },
          ...asRelay(signal),
        }));
      } catch (error) {
        say('session resolve', 'did not answer a session resolve', 'warn', { err: error });
        return { kind: 'unavailable' };
      }
      if (response.status === 404 || response.status === 410) {
        await response.body?.cancel().catch(() => undefined);
        say('session resolve', null);
        return { kind: response.status === 404 ? 'unknown' : 'ended' };
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        sayStatus('session resolve', response.status);
        return { kind: 'unavailable' };
      }
      const answer = await sessionReachOf(response.body, target);
      if (answer === null) {
        say(
          'session resolve',
          'answered a session resolve with what is no session resolve',
          'error',
        );
        return { kind: 'unavailable' };
      }
      say('session resolve', null);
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
