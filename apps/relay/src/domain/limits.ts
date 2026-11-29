/**
 * The relay's numbers, which the design leaves to its builder ("Cloud · Design: MCP connections
 * for agents in sandboxes", §6). Both doors use them, so a list the internal door answers is a
 * list the run door would pass.
 *
 * The three numbers for one tool are the API's (`TOOL_NAME_MAX`, `TOOL_TITLE_MAX` and
 * `TOOL_DESCRIPTION_MAX` in `apps/cloud-api/src/company/adapters/relay/relayProbe.ts`, counted as
 * JavaScript counts a string's length): the relay refuses what the API would refuse to read, so
 * what a person reviews is what an agent gets, never a list cut to fit.
 */
export const LIMITS = {
  /**
   * The most one answer from a server may hold, in bytes: the guard's cap on every answer, and
   * the run door's on a request in a session.
   */
  messageBytes: 4 * 1024 * 1024,
  /**
   * The most the run door reads of a request with no session (an `initialize`, a few hundred
   * bytes from a CLI), before it knows whose it is.
   */
  initializeBytes: 64 * 1024,
  /** The most a server's tool list may hold, every page of it, in bytes of its tools' JSON. */
  toolListBytes: 2 * 1024 * 1024,
  /** The most tools a server may list, and the most pages it may list them on. */
  tools: 1000,
  /** The longest a tool's name may be; MCP's own rule for its letters is `TOOL_NAME_PATTERN`. */
  toolNameChars: 128,
  /** The longest a tool's title may be. */
  toolTitleChars: 200,
  /** The longest a tool's description may be. */
  toolDescriptionChars: 10_000,
  /**
   * How deep a tool may nest, the tool itself the first level: past it, what reads JSON by
   * recursion (a database's JSON column, an agent's CLI) may fail on it.
   */
  toolDepth: 64,
  /** How long connecting to a server may take, and, apart, reading its whole tool list. */
  connectMs: 10_000,
  /**
   * The most connections the guard holds open to one server (one origin), every session's
   * together; past it a request waits for one. A bound on what one server can draw out of the
   * relay, set past `callsPerRun` so one run's calls cannot take every connection to a server
   * many factories share.
   */
  connectionsPerOrigin: 32,
  /** How long one tool call may take. */
  callMs: 120_000,
  /** How long ending a server's session may take: a courtesy, never waited on longer. */
  closeMs: 2000,
  /** The most of a server's own words, in its error answer to a call, an agent is shown. */
  serverSaidChars: 1000,
  /**
   * The most requests of its own a server may put in one answer, and the most the relay answers
   * over one session (it declares no capabilities and has nothing to tell a server): past them,
   * the request fails and the rest are answered without a word sent.
   */
  serverRequests: 8,
  /** The most calls one run may have open at once. */
  callsPerRun: 8,
  /**
   * The most MCP sessions one run may hold open, every server's together, each with its own
   * session with its server: past it, the run's least recently used idle one is ended (an agent's
   * CLI opens a few at a time as it recovers, and leaves them to the idle limit).
   */
  sessionsPerRun: 32,
  /** The longest the relay keeps the API's answer for a run's token. */
  resolveCacheMs: 60_000,
  /**
   * The most asks of the API at once for tokens the relay holds no answer for: past it, such a
   * token is answered `unavailable` without asking, so a flood of made-up tokens costs the API no
   * more than this, and a run whose answer is kept still asks.
   */
  resolvesInFlight: 32,
  /** How long the relay keeps the API's 404 for a token on a server, and how many it keeps. */
  unknownKeptMs: 5000,
  unknownKept: 1024,
  /** How often the relay sends the API the calls it made, and how many at most each time. */
  reportEveryMs: 5000,
  reportBatch: 100,
  /** How long an agent's MCP session may sit with no request before the relay ends it. */
  idleSessionMs: 600_000,
} as const;
