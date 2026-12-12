import { MCP_SERVER_NAME_PATTERN } from '@consola/factory-spec';
import type { Harness } from '@consola/runner-protocol';
import type { AvailableConnection, ResolvedServer } from './mcpConnections.js';
import type { GitPin } from './runnerLease.js';
import type { Sealed } from './slack.js';

/*
 * What the relay (`apps/relay`) asks the app about a session or run, and tells it: which server a
 * run's token reaches, with the credential to add (`RelayResolve`), which model key or narrowed
 * GitHub token a session's token reaches (`RelaySessionResolve`), and the calls agents made
 * through it (`RelayCall`). The relay is no person: it presents `RELAY_SECRET`. A session's token
 * is kept only as its hash, with the servers and tools a run was given when it started (`RelayRun`)
 * and any pinned git credential cached beside it.
 */

/** How long the relay may keep a resolve's answer, in seconds: then it asks again. */
export const RELAY_ANSWER_SECONDS = 60;

/** The longest a session's relay token may resolve credentials, in seconds (12 hours). */
export const RELAY_TOKEN_MAX_AGE_SECONDS = 12 * 60 * 60;

/** The session credentials the relay may ask for (`POST /api/relay/session/resolve`). */
export const RELAY_SESSION_TARGETS = ['model', 'git'] as const;
export type RelaySessionTarget = (typeof RELAY_SESSION_TARGETS)[number];

/** The most calls one report may hold; a relay holding more reports them in more calls. */
export const RELAY_CALLS_MAX = 500;

/** How a call ended, as the relay saw it. */
export const RELAY_CALL_OUTCOMES = [
  'ok',
  'tool_error',
  'refused',
  'upstream_unreachable',
  'timeout',
  'too_large',
] as const;
export type RelayCallOutcome = (typeof RELAY_CALL_OUTCOMES)[number];

/** A session's last narrowed git token, sealed under `SESSION_SECRETS_KEY`, with when it expires (epoch seconds). */
export type RelayGitToken = {
  sealed: Sealed;
  expiresAt: number;
};

/**
 * A session's relay token, as the app keeps it: never the token, only its hash's row. `factoryId`
 * is null (and `servers` empty) for an interactive cloud session with no factory; for a factory
 * run, `servers` are the servers the run's agents name, each with the connection it resolved to,
 * the tools it may call and whether the file named it bare, fixed when the run started. `gitPin`
 * and `gitToken` hold the session's pinned GitHub installation/repository and last sealed git
 * token when resolved.
 */
export type RelayRun = {
  workspaceId: string;
  sessionId: string;
  factoryId: string | null;
  servers: ResolvedServer[];
  createdAt: string;
  gitPin?: GitPin | null;
  gitToken?: RelayGitToken | null;
};

/**
 * What a run's token reaches on one server: the connection's address, the headers that carry its
 * credential, the tools the run may call there, and until when the relay may keep this answer.
 */
export type RelayResolve = {
  sessionId: string;
  workspaceId: string;
  factoryId: string;
  connectionId: string;
  url: string;
  headers: Record<string, string>;
  tools: string[];
  until: string;
};

/** A cloud session's workspace model key, for the relay to inject upstream. */
export type RelayModelResolve = {
  target: 'model';
  sessionId: string;
  workspaceId: string;
  harness: Harness;
  apiKey: string;
  until: string;
};

/** A cloud session's narrowed GitHub token, for the relay to inject upstream. */
export type RelayGitResolve = {
  target: 'git';
  sessionId: string;
  workspaceId: string;
  repository: string;
  token: string;
  expiresAt: string;
  until: string;
};

/** What a session's relay token reaches for a model or git target. */
export type RelaySessionResolve = RelayModelResolve | RelayGitResolve;

/**
 * One call an agent made through the relay. `tool` is null when the request named none (a list);
 * `liveHash` is the hash of the tool list this request read, on a list's report alone, dated by
 * its `startedAt`; null for any other request.
 */
export type RelayCall = {
  workspaceId: string;
  sessionId: string;
  connectionId: string;
  server: string;
  tool: string | null;
  startedAt: string;
  durationMs: number;
  outcome: RelayCallOutcome;
  refusal: string | null;
  responseBytes: number;
  liveHash: string | null;
};

/** A call as the app records it (`mcp_call`): its own id, and the run's factory. */
export type McpCallRecord = Omit<RelayCall, 'liveHash'> & { callId: string; factoryId: string };

/**
 * The tools a run may call on a connection now: those it was given as it started, narrowed by the
 * connection's checked list and the factory's grant as they are now, so nothing is ever added
 * (raising a grant mid-run gives nothing new). Under either grant, a tool the list no longer has
 * goes, and with no list read (an address edit whose probe listed nothing), all of them. A `read`
 * grant keeps only those the list marks read-only, so a grant lowered mid-run takes the write
 * tools away at the relay's next ask; and a server the file named bare keeps only those, whatever
 * the grant, since a bare name never gives a tool that writes.
 */
export function toolsUnderGrant(
  given: Pick<ResolvedServer, 'tools' | 'bare'>,
  connection: Pick<AvailableConnection, 'access' | 'tools'>,
): string[] {
  const listed = connection.tools?.tools ?? [];
  const readOnlyAlone = given.bare || connection.access === 'read';
  return given.tools.filter((name) =>
    listed.some((tool) => tool.name === name && (tool.readOnly || !readOnlyAlone)),
  );
}

const ID_MAX = 128;
/**
 * As long as a tool's name may be: the relay reports a name past MCP's pattern (1 to 128 of the
 * letters MCP allows) as null, never cut.
 */
export const RELAY_TOOL_NAME_MAX = 128;
/** The earliest start a call may claim, and how far past now: a clock off by more is no clock. */
const EARLIEST_START = Date.parse('2020-01-01T00:00:00.000Z');
const LATEST_START_AHEAD_MS = 5 * 60 * 1000;
const INT_MAX = 2_147_483_647;
const REFUSAL = /^[a-z][a-z0-9_]{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const START = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CALL_FIELDS = [
  'workspaceId',
  'sessionId',
  'connectionId',
  'server',
  'tool',
  'startedAt',
  'durationMs',
  'outcome',
  'refusal',
  'responseBytes',
  'liveHash',
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= ID_MAX;
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= INT_MAX;
const isOutcome = (value: unknown): value is RelayCallOutcome =>
  typeof value === 'string' && (RELAY_CALL_OUTCOMES as readonly string[]).includes(value);
/**
 * A start as `new Date().toISOString()` writes it (UTC, with milliseconds), a date that exists,
 * not before 2020 and not more than five minutes past `now`.
 */
function isStart(value: unknown, now: number): value is string {
  if (typeof value !== 'string' || !START.test(value)) return false;
  const instant = Date.parse(value);
  if (Number.isNaN(instant) || new Date(instant).toISOString() !== value) return false;
  return instant >= EARLIEST_START && instant <= now + LATEST_START_AHEAD_MS;
}

function readCall(value: unknown, now: number): RelayCall | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== CALL_FIELDS.length || !CALL_FIELDS.every((name) => keys.includes(name))) {
    return null;
  }
  const { workspaceId, sessionId, connectionId, server, tool, startedAt } = value;
  const { durationMs, outcome, refusal, responseBytes, liveHash } = value;
  if (!isId(workspaceId) || !isId(sessionId) || !isId(connectionId)) return null;
  if (typeof server !== 'string' || !MCP_SERVER_NAME_PATTERN.test(server)) return null;
  if (
    tool !== null &&
    (typeof tool !== 'string' || tool === '' || tool.length > RELAY_TOOL_NAME_MAX)
  ) {
    return null;
  }
  if (!isStart(startedAt, now) || !isCount(durationMs) || !isCount(responseBytes)) return null;
  if (!isOutcome(outcome)) return null;
  if (refusal !== null && (typeof refusal !== 'string' || !REFUSAL.test(refusal))) return null;
  if (liveHash !== null && (typeof liveHash !== 'string' || !HASH.test(liveHash))) return null;
  return {
    workspaceId,
    sessionId,
    connectionId,
    server,
    tool,
    startedAt,
    durationMs,
    outcome,
    refusal,
    responseBytes,
    liveHash,
  };
}

/**
 * A report's body: exactly `{ calls }`, at most `RELAY_CALLS_MAX` of them, each exactly a
 * `RelayCall`: ids of at most 128 characters, a server's name as files write it, a tool's name of
 * at most `RELAY_TOOL_NAME_MAX` characters or null, a start in ISO 8601 UTC with milliseconds (as
 * `toISOString` writes it) between 2020 and five minutes past `now`, whole non-negative counts,
 * an outcome of `RELAY_CALL_OUTCOMES`, a refusal's code (`snake_case`) or null, and a SHA-256 in
 * hex or null. `now` is the clock's, in milliseconds. Never throws.
 */
export function readRelayCalls(
  body: unknown,
  now: number,
): { ok: true; value: RelayCall[] } | { ok: false } {
  if (!isRecord(body)) return { ok: false };
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'calls') return { ok: false };
  const { calls } = body;
  if (!Array.isArray(calls) || calls.length > RELAY_CALLS_MAX) return { ok: false };
  const read: RelayCall[] = [];
  for (const each of calls as unknown[]) {
    const call = readCall(each, now);
    if (call === null) return { ok: false };
    read.push(call);
  }
  return { ok: true, value: read };
}
