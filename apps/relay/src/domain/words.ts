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
  too_deep: `The server lists a tool nested deeper than ${LIMITS.toolDepth} levels, more than the relay takes.`,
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
  sessionEnded: 'The server ended the session. Call the tool again.',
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
  readRefused: 'The server answered the request for the app’s document with an error.',
  looped: 'The server lists its tools in a loop: it gave a page it had given already.',
  tooManyRequests: `The server sent more than ${LIMITS.serverRequests} requests of its own in one answer, more than the relay answers.`,
} as const;

/** What a redacted credential reads as. */
const REDACTED = '[redacted]';

/** Escape sequences a terminal acts on: OSC (up to BEL or ST), CSI, and two-character ones. */
const ESCAPES =
  /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-_]?/g;
/** What breaks a line, or spaces it. */
const BREAKS = /[\t\n\v\f\r\u2028\u2029]/g;
/** What is no text to read: controls, C1 controls, and the marks that reorder text. */
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
/** A surrogate with no other half. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * What an agent hears from the run door when its request goes no further. `server` is a name the
 * door's path took (`SERVER_NAME_PATTERN`), so it can be quoted as it is.
 */
export const RUN_WORDS = {
  accessEnded: (server: string) =>
    `This run no longer reaches \`${server}\`: its run ended, or its access was taken away.`,
  apiUnavailable:
    'The relay could not check this run’s access with Consola just now. Try again in a minute.',
  connectionChanged: (server: string) =>
    `The connection \`${server}\` changed while this session was open. Call the tool again.`,
  sessionEnded: (server: string) =>
    `The session with \`${server}\` ended before this request. Call the tool again.`,
  tooManyCalls: `This run has ${LIMITS.callsPerRun} calls open already, the most the relay runs at once. Wait for one to finish.`,
  tooManyOpens: `This run has ${LIMITS.callsPerRun} requests open to its servers already, the most the relay runs at once. Try again shortly.`,
  tooManySessions: `This run has ${LIMITS.sessionsPerRun} sessions open, each busy. Try again shortly.`,
  tooManyUnresolved: `This agent has ${LIMITS.opensUnresolvedPerToken} sessions opening already. Try again shortly.`,
  relayFailed: 'The relay failed to make the call.',
  couldNotOpen: 'The relay could not open the session.',
  /**
   * A call to a tool only an app may call (`appOf`'s `appOnly`): whether a grant reaches those is
   * not decided yet, so none does.
   */
  appOnly: (tool: string) =>
    TOOL_NAME_PATTERN.test(tool)
      ? `\`${tool}\` is a tool only an app may call, and Consola gives no run those yet.`
      : 'That tool is one only an app may call, and Consola gives no run those yet.',
  /** A read of anything but the `ui://` document of a tool the run was given. */
  notAnAppDocument:
    'The relay reads only the app document (`ui://`) of a tool this factory’s file gives this agent.',
  oneMessage: 'The relay takes one JSON-RPC message a request, not a batch: send each on its own.',
  /** A failure, with the server's own words after it, marked as the server's. */
  serverSaid: (words: string, said: string) => `${words} The server said: ${said}`,
} as const;

/**
 * A credential header's value, and its token when it is `<scheme> <token>`: what to redact, and
 * what the logger scrubs while the relay holds the credential.
 */
export function secretsIn(headerValues: readonly string[]): string[] {
  const secrets = new Set<string>();
  for (const value of headerValues) {
    const whole = value.trim();
    if (whole.length >= 4) secrets.add(whole);
    const token = /^\S+\s+(\S+)$/.exec(whole)?.[1];
    if (token !== undefined && token.length >= 4) secrets.add(token);
  }
  // The longest first, so a whole value is redacted before the token inside it.
  return [...secrets].sort((a, b) => b.length - a.length);
}

/**
 * A server's own words, as an agent may be shown them: on one line, with no control character,
 * escape sequence or mark that reorders text, no lone surrogate, every credential the server was
 * sent (`headerValues`, whole or as its token) as `[redacted]`, and cut to
 * `LIMITS.serverSaidChars` whole characters.
 */
export function serverWords(text: string, headerValues: readonly string[]): string {
  let words = text
    .replaceAll(ESCAPES, '')
    .replaceAll(BREAKS, ' ')
    .replaceAll(UNSEEN, '')
    .replaceAll(LONE_SURROGATE, '')
    .replaceAll(/ {2,}/g, ' ')
    .trim();
  words = redactedWith(words, secretsIn(headerValues));
  return [...words].slice(0, LIMITS.serverSaidChars).join('');
}

const redactedWith = (text: string, secrets: readonly string[]): string => {
  let out = text;
  for (const secret of secrets) out = out.replaceAll(secret, REDACTED);
  return out;
};

/**
 * `text` with every credential the server was sent (`headerValues`, whole or as its token) as
 * `[redacted]`: what a server echoes of its key never reaches an agent.
 */
export const redactedText = (text: string, headerValues: readonly string[]): string =>
  redactedWith(text, secretsIn(headerValues));

/** What JSON calls an object. */
const isPlainObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A copy of `value` (what a server answered, as JSON reads it) with every credential the server
 * was sent as `[redacted]` in every string in it, its objects' keys included. Written with a list
 * of its own instead of recursion, so an answer nested deeper than the stack goes is still read.
 * The copy has the value's shape: strings stay strings, arrays arrays and objects objects.
 */
export function redactedEverywhere<T>(value: T, headerValues: readonly string[]): T {
  const secrets = secretsIn(headerValues);
  /** Where each copy goes, with what it copies: a container is filled as its turn comes. */
  const todo: Array<{ from: unknown; put: (copy: unknown) => void }> = [];
  let root: unknown;
  todo.push({
    from: value,
    put: (copy) => {
      root = copy;
    },
  });
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    const { from, put } = next;
    if (typeof from === 'string') {
      put(redactedWith(from, secrets));
    } else if (Array.isArray(from)) {
      const items: readonly unknown[] = from;
      const copy: unknown[] = Array.from({ length: items.length });
      put(copy);
      items.forEach((item, index) => {
        todo.push({
          from: item,
          put: (inner) => {
            copy[index] = inner;
          },
        });
      });
    } else if (isPlainObject(from)) {
      const copy = {};
      put(copy);
      for (const [key, item] of Object.entries(from)) {
        const name = redactedWith(key, secrets);
        todo.push({
          from: item,
          put: (inner) => {
            // Defined, not assigned: a key named `__proto__` is a key like any other.
            Object.defineProperty(copy, name, {
              value: inner,
              enumerable: true,
              writable: true,
              configurable: true,
            });
          },
        });
      }
    } else {
      put(from);
    }
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the copy has the value's shape, only its strings' text changed
  return root as T;
}

/**
 * A server that could not be talked to, and why: its `kind` and fixed words, never the server's.
 * For a `server_error` only, `serverSaid` holds the server's own message as `serverWords` cleans
 * it: the run door may show it to the agent, marked as the server's, and nothing else may show or
 * log it.
 */
export class UpstreamFailed extends Error {
  readonly kind: UpstreamFailure;
  readonly serverSaid: string | null;
  /** The HTTP status a `refused` one answered with (401 or 403); null for any other failure. */
  readonly status: number | null;

  constructor(
    kind: UpstreamFailure,
    words: string,
    serverSaid: string | null = null,
    status: number | null = null,
  ) {
    super(words);
    this.name = 'UpstreamFailed';
    this.kind = kind;
    this.serverSaid = serverSaid;
    this.status = status;
  }
}
