import { isReadOnly, toolsHash } from '../domain/tools.js';
import type { ToolDefinition } from '../domain/tools.js';
import { UPSTREAM_WORDS, UpstreamFailed, redactedEverywhere } from '../domain/words.js';
import type { UpstreamFailure } from '../domain/words.js';
import type { Hasher, Upstream, UpstreamOpener, UpstreamTarget } from './ports.js';

/**
 * The internal door's one use case: connect to a server with the credential the API sent, read its
 * tools, and answer them, or why not. It is the API's `ProbeAnswer`
 * (`apps/cloud-api/src/company/application/connectionPorts.ts`), which the API reads strictly
 * (`readProbeAnswer` in `company/adapters/relay/relayProbe.ts`).
 */

/** A tool as the API keeps it: what a person reviews, and whether the server marks it read-only. */
export type ProbeTool = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: unknown;
  readOnly: boolean;
};

/**
 * `unauthorized`: the server answered 401, so the credential is none (any more): a connection that
 * signs in is signed in to again. `refused`: it said no another way (a 403, an MCP error), which a
 * new sign-in need not change.
 */
export type ProbeFailure = 'unreachable' | 'unauthorized' | 'refused' | 'not_mcp' | 'too_large';

export type ProbeAnswer =
  | { kind: 'tools'; tools: ProbeTool[]; toolsHash: string }
  | { kind: ProbeFailure; message: string };

/** What the API hears for each way talking to a server fails. */
const ANSWERED_AS: Record<UpstreamFailure, ProbeFailure> = {
  unreachable: 'unreachable',
  timeout: 'unreachable',
  refused: 'refused',
  not_mcp: 'not_mcp',
  too_large: 'too_large',
  // An MCP server that answered with an error of its own refused to be read.
  server_error: 'refused',
};

function probeTool(tool: ToolDefinition): ProbeTool {
  const answer: ProbeTool = {
    name: tool.name,
    inputSchema: tool.inputSchema,
    readOnly: isReadOnly(tool),
  };
  if (tool.title !== undefined) answer.title = tool.title;
  if (tool.description !== undefined) answer.description = tool.description;
  return answer;
}

/**
 * Why the probe failed, in the relay's words, never the server's. A failure that is no
 * `UpstreamFailed` is the relay's own fault and is thrown, unless the caller's `signal` ended the
 * probe, which reads as a server that did not answer in time.
 */
function failed(error: unknown, signal: AbortSignal): ProbeAnswer {
  if (error instanceof UpstreamFailed) {
    const kind = error.status === 401 ? 'unauthorized' : ANSWERED_AS[error.kind];
    return { kind, message: error.message };
  }
  if (signal.aborted) return { kind: 'unreachable', message: UPSTREAM_WORDS.timeout };
  throw error;
}

/**
 * Reads a server's tools for the API: each with whether it is read-only
 * (`annotations.readOnlyHint === true`), every value of the credential's headers `[redacted]` in
 * every string, and `toolsHash`, the hash the run door's live lists are compared with
 * (`toolsHash`, over the same parse, unmasked). A list past the relay's limits is answered
 * `too_large` and neither kept nor passed on. The session with the server is ended before the
 * answer, within `LIMITS.closeMs`.
 *
 * `signal` bounds the whole probe, and is not optional: the API waits for an answer only so long
 * (`RELAY_PROBE_TIMEOUT_MS`, 15 s), while connecting and listing each take up to
 * `LIMITS.connectMs`, so the internal door passes `LIMITS.connectMs` for both, and the probe's
 * answer, a timeout included, arrives while the API still listens.
 */
export async function probe(
  open: UpstreamOpener,
  hash: Hasher,
  target: UpstreamTarget,
  signal: AbortSignal,
): Promise<ProbeAnswer> {
  let upstream: Upstream;
  try {
    upstream = await open(target, signal);
  } catch (error) {
    return failed(error, signal);
  }
  try {
    const tools = await upstream.list(signal);
    // What the API keeps and a person reviews never holds the credential, even from a server
    // that echoes it (`redactedEverywhere`, as the run door masks a list); the hash is of the
    // list as the server gave it, so a live list's hash compares with it.
    const masked = redactedEverywhere(tools.map(probeTool), Object.values(target.headers));
    return { kind: 'tools', tools: masked, toolsHash: toolsHash(tools, hash) };
  } catch (error) {
    return failed(error, signal);
  } finally {
    await upstream.close();
  }
}
