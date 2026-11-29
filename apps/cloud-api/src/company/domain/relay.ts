import type { AvailableConnection, ResolvedServer } from './mcpConnections.js';

/*
 * What the relay (`apps/relay`) asks the app about a run, and tells it: which server a run's token
 * reaches, with the credential to add (`RelayResolve`), and the calls agents made through it
 * (`RelayCall`). The relay is no person: it presents `RELAY_SECRET`. A run's token is kept only as
 * its hash, with the servers and tools the run was given when it started (`RelayRun`).
 */

/** How long the relay may keep a resolve's answer, in seconds: then it asks again. */
export const RELAY_ANSWER_SECONDS = 60;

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

/**
 * A run's relay token, as the app keeps it: never the token, only its hash's row. `servers` are
 * the servers the run's agents name, each with the connection it resolved to and the tools it may
 * call, fixed when the run started.
 */
export type RelayRun = {
  workspaceId: string;
  sessionId: string;
  factoryId: string;
  servers: ResolvedServer[];
  createdAt: string;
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

/**
 * One call an agent made through the relay. `tool` is null when the request named none;
 * `liveHash` is the hash of the tool list the server gave live, when the relay read one.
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
 * factory's grant as it is now. A `write` grant keeps them all, and raising a grant mid-run
 * gives nothing new. A `read` grant keeps only those the connection's checked list marks
 * read-only, so a grant lowered mid-run takes the write tools away at the relay's next ask; a
 * tool the list no longer has goes too, and with no list read, all of them.
 */
export function toolsUnderGrant(
  given: readonly string[],
  connection: Pick<AvailableConnection, 'access' | 'tools'>,
): string[] {
  if (connection.access === 'write') return [...given];
  const listed = connection.tools?.tools ?? [];
  return given.filter((name) => listed.some((tool) => tool.name === name && tool.readOnly));
}
