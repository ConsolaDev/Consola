import { TOOL_NAME_PATTERN } from './tools.js';
import type { UpstreamFailure } from './words.js';

/**
 * The rules of the run door's calls: which servers it serves, how a call's end is recorded, and
 * which credential headers it takes from the API.
 */

/** A server's name, as an agent's file writes it and the run door's path holds it. */
export const SERVER_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

/**
 * A run's token, as the API makes one (`relayTokenOf` in `apps/cloud-api`): 32 random bytes and a
 * 16-byte tag of them under `RELAY_SECRET`, in base64url with no padding, so exactly 64 of its
 * letters. Anything else is no run's, and the run door refuses it before it checks the tag
 * (`TokenCheck`), reads a request's body or asks the API.
 */
export const RUN_TOKEN_PATTERN = /^[A-Za-z0-9_-]{64}$/;

/** How a call through the relay ended, as the API records it (its `RELAY_CALL_OUTCOMES`). */
export type CallOutcome =
  | 'ok'
  | 'tool_error'
  | 'refused'
  | 'upstream_unreachable'
  | 'timeout'
  | 'too_large';

/**
 * How each way of failing to talk to a server is recorded. A server that answered a call with an
 * MCP error of its own answered it, with an error: the tool's.
 */
export const OUTCOME_OF: Record<UpstreamFailure, CallOutcome> = {
  unreachable: 'upstream_unreachable',
  timeout: 'timeout',
  refused: 'upstream_unreachable',
  not_mcp: 'upstream_unreachable',
  too_large: 'too_large',
  server_error: 'tool_error',
};

/**
 * The tool's name as the API records it: one MCP allows (1 to 128 ASCII letters, digits, `_`,
 * `-` and `.`), or null. An agent can send any text as a name, and a name past MCP's rule names no
 * tool a run was given; recording it as sent could hand the API's database a character it does
 * not store, refusing the whole report each time it is sent again.
 */
export const reportedTool = (name: string): string | null =>
  TOOL_NAME_PATTERN.test(name) ? name : null;

/** The headers the relay sets itself, or a proxy's: never a credential's. */
const OWN_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'accept',
  'cookie',
  'connection',
  'transfer-encoding',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
]);
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
/** What a header's value may hold: visible ASCII, space and tab; no line break, no NUL. */
const HEADER_VALUE = /^[\t\x20-\x7e]{1,8192}$/;
/** The most credential headers a connection sends. */
const HEADERS_MAX = 8;

/**
 * Whether `value` is the headers that carry a connection's credential, as the API sends them: at
 * most `HEADERS_MAX`, each a name of letters, digits and dashes that is none of the relay's own
 * (`OWN_HEADERS`) or a proxy's, with a value of visible ASCII. The API refuses the same names, and
 * a key of other characters, as a connection is saved (`mcpDraftProblems`); the relay checks
 * again, since a header that is not a credential would change the request it sends.
 */
export function isCredentialHeaders(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > HEADERS_MAX) return false;
  const names = new Set<string>();
  for (const [name, text] of entries) {
    const lower = name.toLowerCase();
    if (!HEADER_NAME.test(name) || OWN_HEADERS.has(lower) || lower.startsWith('proxy-')) {
      return false;
    }
    if (names.has(lower)) return false;
    names.add(lower);
    if (typeof text !== 'string' || !HEADER_VALUE.test(text)) return false;
  }
  return true;
}

/**
 * A run, as one text: its workspace and its session. A run has a token for each of its agents, so
 * what the relay counts for a run it counts by this, never by a token.
 */
export const runKey = (run: { workspaceId: string; sessionId: string }): string =>
  JSON.stringify([run.workspaceId, run.sessionId]);
