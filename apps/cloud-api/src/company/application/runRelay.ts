import { readAgentRun } from '@consola/runner-protocol';
import type { AgentRun } from '@consola/runner-protocol';
import type { Sealed } from '../domain/slack.js';
import type { SessionSecrets } from './ports.js';

/**
 * An agent run's way to its MCP servers (`AgentRun.relay`) holds a token for each agent that names
 * a server, a bearer for the relay's run door. The shared pool keeps a start on its lease until a
 * runner claims it, so the relay is kept apart from the run, sealed under `SESSION_SECRETS_KEY`, as
 * what reaches a session's host is (`hostHeaders.ts`), and opened only for a claim, whose answer
 * alone carries it, as it carries the workspace's model key and the session's git token. No lease
 * row holds a token in the clear.
 */

/** A start as the pool keeps it: the run with no `relay`, and its relay sealed, or null. */
export type KeptRun = { agentRun: AgentRun | null; relay: Sealed | null };

/**
 * `agentRun` split for its lease: the run with no `relay`, and the relay sealed. Throws when the
 * run has a relay and there is no key to seal it with (no runner is configured then, so no pool
 * could take the start): the start is then not queued, never kept in the clear.
 */
export function sealRunRelay(secrets: SessionSecrets | null, agentRun: AgentRun | null): KeptRun {
  if (agentRun === null) return { agentRun: null, relay: null };
  const { relay, ...run } = agentRun;
  if (relay === undefined) return { agentRun, relay: null };
  if (secrets === null) {
    throw new Error('An agent run with relay tokens needs SESSION_SECRETS_KEY to be queued.');
  }
  return { agentRun: run, relay: secrets.seal(JSON.stringify(relay)) };
}

/**
 * The run a claim hands its runner: `agentRun` with its relay put back, read as the protocol reads
 * a start, or null when the relay cannot be opened (sealed under another key, changed, or no key)
 * or the run it makes is refused. With no relay, the run as it is.
 */
export function openRunRelay(
  secrets: SessionSecrets | null,
  agentRun: AgentRun | null,
  relay: Sealed | null,
): { ok: true; agentRun: AgentRun | null } | { ok: false } {
  if (relay === null) return { ok: true, agentRun };
  if (agentRun === null || secrets === null) return { ok: false };
  const text = secrets.open(relay);
  if (text === null) return { ok: false };
  let opened: unknown;
  try {
    opened = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  const read = readAgentRun({ ...agentRun, relay: opened });
  return read.ok ? { ok: true, agentRun: read.value } : { ok: false };
}
