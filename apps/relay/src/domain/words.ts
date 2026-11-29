import { LIMITS } from './limits.js';
import { TOOL_NAME_PATTERN } from './tools.js';
import type { ToolListProblem } from './tools.js';

/**
 * What the relay says. Every sentence here is fixed text, or a number, or a name MCP allows: none
 * quotes an address, a header or what a server sent, so each can be logged, stored by the API or
 * shown to an agent as it is.
 */

/** A number as the repository writes one: `10 000`, but `1000`. */
const grouped = (count: number): string =>
  count < 10_000 ? String(count) : String(count).replaceAll(/\B(?=(\d{3})+$)/g, ' ');

/** What an agent hears for a call to a tool its run was not given. */
export function refusalWords(tool: string): string {
  // A name the agent sent, quoted back only when it is one MCP allows: no backtick, no line break.
  return TOOL_NAME_PATTERN.test(tool)
    ? `This factory’s file does not give this agent \`${tool}\`.`
    : 'This factory’s file does not give this agent that tool.';
}

const TOO_LARGE: Record<ToolListProblem, string> = {
  too_many: `The server lists more than ${grouped(LIMITS.tools)} tools, more than the relay takes.`,
  too_many_pages: `The server lists its tools on more than ${grouped(LIMITS.tools)} pages, more than the relay reads.`,
  too_big: `The server’s tool list is larger than ${LIMITS.toolListBytes / 1024 / 1024} MiB, more than the relay takes.`,
  name: `The server lists a tool whose name is not 1 to ${LIMITS.toolNameChars} letters, digits, \`_\`, \`-\` or \`.\`, as MCP asks.`,
  title: `The server lists a tool whose title is longer than ${grouped(LIMITS.toolTitleChars)} characters, more than the relay takes.`,
  description: `The server lists a tool whose description is longer than ${grouped(LIMITS.toolDescriptionChars)} characters, more than the relay takes.`,
  duplicate: 'The server lists two tools of one name, which no grant or call can tell apart.',
};

/** Which of the relay's limits a server's tool list passed. */
export const tooLargeWords = (problem: ToolListProblem): string => TOO_LARGE[problem];

/** How talking to a server failed. */
export const UPSTREAM_FAILURES = [
  /** No answer: no connection, the guard refused the address, or it closed before answering. */
  'unreachable',
  /** No answer in time. */
  'timeout',
  /** The server refused the credential (HTTP 401 or 403). */
  'refused',
  /** The address answered, but not as an MCP server. */
  'not_mcp',
  /** The answer, or the tool list, was more than the relay takes. */
  'too_large',
  /** The server answered with an MCP error of its own. */
  'server_error',
] as const;
export type UpstreamFailure = (typeof UPSTREAM_FAILURES)[number];

/** The fixed words of each failure. */
export const UPSTREAM_WORDS = {
  badAddress: 'The server’s address is not one the relay can read. Check it.',
  connectionRefused: 'The server refused the connection. Check its address.',
  nameNotFound: 'The server’s name was not found. Check its address.',
  unreachable: 'The server could not be reached.',
  closed: 'The connection to the server closed before it answered.',
  timeout: 'The server did not answer in time.',
  notMcp: 'The address answered what is not MCP. Check that it is the server’s MCP address.',
  notMcpContent:
    'The address answered, but not as an MCP server does (with JSON or an event stream). Check that it is the server’s MCP address.',
  keyRefused: (status: number) =>
    `The server refused the key (HTTP ${status}). Check the key, and the header it goes in.`,
  serverFailed: (status: number) =>
    `The server answered with an error of its own (HTTP ${status}). Try again later.`,
  notMcpStatus: (status: number) =>
    `The address answered HTTP ${status}, not as an MCP server does. Check that it is the server’s MCP address.`,
  handshakeRefused: 'The server answered MCP’s handshake with an error.',
  listRefused: 'The server answered the request for its tools with an error.',
  callRefused: 'The server answered the call with an error.',
} as const;

/**
 * A server that could not be talked to, and why: its `kind` and fixed words, never the server's.
 * For a `server_error` only, `serverSaid` holds the server's own message, cut to
 * `LIMITS.serverSaidChars`: the run door may show it to the agent, marked as the server's, and
 * nothing else may show or log it.
 */
export class UpstreamFailed extends Error {
  readonly kind: UpstreamFailure;
  readonly serverSaid: string | null;

  constructor(kind: UpstreamFailure, words: string, serverSaid: string | null = null) {
    super(words);
    this.name = 'UpstreamFailed';
    this.kind = kind;
    this.serverSaid = serverSaid === null ? null : serverSaid.slice(0, LIMITS.serverSaidChars);
  }
}
