import { SANDBOX_LINK_TOOL } from '@consola/conversation/sandboxLink';
import {
  isLinkPort,
  SANDBOX_LINKS_PER_SESSION_MAX,
  SANDBOX_PROVIDER_PORTS,
} from '@consola/runner-protocol';
import { toolError } from '../../core/mcpProtocol.ts';
import type { ToolAnswer, ToolListing } from '../../core/mcpProtocol.ts';

/**
 * `consola_sandbox_link` (42.49, CON-217): the agent asks for a link to a server it runs in this
 * session's sandbox (a dev server, a preview). The session host only asks its runner for it, with
 * a `sandbox-link` line; the runner exposes the port, the cloud app keeps the link, and the
 * conversation shows the person a card of Consola's own with the link, who may open it and when
 * it ends, from what the cloud app says. The tool takes a port and nothing else: who may open the
 * link is the person's choice on the card, never the agent's, so nothing here names anyone.
 *
 * Offered on the session host alone, to a session a person started (never an agent run, whose
 * links no person would own). A machine-host session runs on the person's Mac, whose servers the
 * person reaches on their own loopback: there is no sandbox to cross and nobody to share with.
 */
export const SANDBOX_LINK_TOOL_LISTING: ToolListing = {
  name: SANDBOX_LINK_TOOL,
  description:
    'Gives the person a link to a server you run in this sandbox, such as a dev server or a ' +
    'preview: the conversation shows them a card with the link. Start the server first, ' +
    'listening on all addresses (0.0.0.0) on `port`. Only the person can open the link until ' +
    'they choose to share it with their workspace, and it ends when this session ends. You do ' +
    'not get the link: tell the person what to look at.',
  inputSchema: {
    type: 'object',
    properties: {
      port: {
        type: 'integer',
        minimum: 1,
        maximum: 65_535,
        description: 'The port the server listens on in this sandbox.',
      },
    },
    required: ['port'],
  },
  annotations: {
    title: 'Sandbox link',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

/** What a call asks for: a port, or why it cannot. */
export type SandboxLinkAsk = { ok: true; port: number } | { ok: false; error: string };

/** Reads a call's arguments: exactly a `port`, a whole number from 1 to 65535. */
export function readSandboxLinkAsk(args: unknown): SandboxLinkAsk {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return { ok: false, error: 'Name the port: { "port": 5173 }.' };
  }
  const extra = Object.keys(args).find((key) => key !== 'port');
  if (extra !== undefined) {
    return {
      ok: false,
      error: `The tool takes a port and nothing else, not ${extra.slice(0, 32)}.`,
    };
  }
  const { port } = args as { readonly port?: unknown };
  if (!isLinkPort(port)) return { ok: false, error: 'The port is a whole number from 1 to 65535.' };
  return { ok: true, port };
}

/** What the session knows when a link is asked for: its own port, and the ports linked so far. */
export type SandboxLinkState = {
  /** The port the session's host serves on, once it listens. */
  readonly hostPort: number | null;
  readonly linked: ReadonlySet<number>;
};

/** What becomes of an ask: the runner asked, the port linked already, or a refusal in words. */
export type SandboxLinkDecision =
  | { readonly kind: 'ask-runner' }
  | { readonly kind: 'linked-already' }
  | { readonly kind: 'refuse'; readonly text: string };

/**
 * Whether the runner is asked for `port`'s link: never the host's own port (it serves the
 * conversation), never one the sandbox provider's own services hold (`SANDBOX_PROVIDER_PORTS`:
 * E2B's daemon, which runs commands and reads files, so a link to it would hand over the whole
 * sandbox; the runner refuses it too, and the host, which knows no provider, says so to the agent
 * rather than tell it of a card that never comes), and no more than
 * `SANDBOX_LINKS_PER_SESSION_MAX` ports, as the runner and the cloud app count them too. A port
 * asked for before is answered again, and the runner not asked.
 */
export function decideSandboxLink(state: SandboxLinkState, port: number): SandboxLinkDecision {
  if (state.hostPort === null) {
    return { kind: 'refuse', text: 'This session cannot give links yet. Try again in a moment.' };
  }
  if (port === state.hostPort) {
    return {
      kind: 'refuse',
      text: `Port ${port} is the one this session's conversation is served on, so it has no link.`,
    };
  }
  if (SANDBOX_PROVIDER_PORTS.includes(port)) {
    return {
      kind: 'refuse',
      text: `Port ${port} is the sandbox's own service's, not a server of yours, so it has no link.`,
    };
  }
  if (state.linked.has(port)) return { kind: 'linked-already' };
  if (state.linked.size >= SANDBOX_LINKS_PER_SESSION_MAX) {
    return {
      kind: 'refuse',
      text: `This session has links to ${SANDBOX_LINKS_PER_SESSION_MAX} ports already, the most it may have.`,
    };
  }
  return { kind: 'ask-runner' };
}

/** The model's answer once the link is asked for: what the person sees, never the link itself. */
export function sandboxLinkAnswer(port: number, again: boolean): ToolAnswer {
  const asked = again ? `Port ${port} has its link already.` : `Asked for port ${port}'s link.`;
  return {
    isError: false,
    text:
      `${asked} The person sees it on a card in the conversation, and only they can open it ` +
      'until they share it with their workspace. It ends when this session ends. If nothing ' +
      `answers on port ${port} yet, start the server, listening on 0.0.0.0.`,
    structured: { port },
  };
}

/** The answer for an ask that cannot be read or is refused. */
export const sandboxLinkRefusal = (text: string): ToolAnswer => toolError(text);
