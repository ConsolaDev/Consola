import type { CallOutcome } from '../domain/calls.js';
import type { ModelHarness } from '../domain/sessionProxy.js';
import type { ToolDefinition } from '../domain/tools.js';

/**
 * What the use cases need of the world, which the adapters give them. A failure to talk to a
 * server is always an `UpstreamFailed` (`domain/words.ts`), with fixed words; only the caller's own
 * abort (its `signal`) stays the caller's.
 */

/** A server to connect to: its address, and the headers that carry its credential. */
export type UpstreamTarget = { url: string; headers: Record<string, string> };

/**
 * A tool call's answer as the MCP SDK's `CallToolResultSchema` read it. As with a
 * `ToolDefinition`, only what the relay reads is named here: a value carries every field the
 * parse kept, and those are what the run door passes back.
 */
export type CallResult = {
  content: unknown[];
  structuredContent?: object;
  /** The tool's own failure, which is its answer, not a failure to call it. */
  isError?: boolean;
};

/**
 * A resource read's answer as the MCP SDK's `ReadResourceResultSchema` read it (`resources/read`:
 * here, only an MCP app's `ui://` document). As with a `CallResult`, a value carries every field
 * the parse kept, the contents' `_meta` (an app's content security policy) among them.
 */
export type ReadResult = { contents: unknown[] };

/** How far a call has got, as the server says (MCP's `notifications/progress`, less its token). */
export type Progress = { progress: number; total?: number; message?: string };

/** One MCP session with one server, as its client. */
export type Upstream = {
  /**
   * Every tool the server lists, every page of it, as the SDK's parse read them, held to
   * `LIMITS` (past one, `UpstreamFailed('too_large')` with words that say which, and nothing of
   * the list is kept).
   */
  list(signal?: AbortSignal): Promise<ToolDefinition[]>;
  /**
   * Calls one tool with its arguments (an object, or none). `onProgress` hears the server's
   * progress on it, when the caller asks for it.
   */
  call(
    name: string,
    args: unknown,
    signal: AbortSignal,
    onProgress?: (progress: Progress) => void,
  ): Promise<CallResult>;
  /**
   * Reads one resource of the server (`resources/read`), held to the guard's cap on an answer
   * and `LIMITS.connectMs`. The use case asks only for an app's `ui://` document.
   */
  read(uri: string, signal: AbortSignal): Promise<ReadResult>;
  /** Ends the session with the server and every request still open. Never fails. */
  close(): Promise<void>;
};

/** What a session with a server tells its opener as it goes. */
export type UpstreamEvents = {
  /**
   * The server says its tool list changed. Best-effort: it can say so only on a request's
   * answer, since the relay holds no standing stream (`AGENTS.md`, "The upstream").
   */
  toolsChanged?(): void;
  /**
   * The session can no longer be used: the server ended it (a 404 to a request under its
   * session's id), or it closed by itself. Not heard when the opener closes it.
   */
  ended?(): void;
};

/** Connects to a server and opens an MCP session with it. */
export type UpstreamOpener = (
  target: UpstreamTarget,
  signal?: AbortSignal,
  events?: UpstreamEvents,
) => Promise<Upstream>;

/** SHA-256 of a text, as 64 lowercase hex digits. An adapter gives it. */
export type Hasher = (text: string) => string;

/**
 * Whether a run's token carries the tag the API puts on every token it makes, under
 * `RELAY_SECRET` (`relayTokenOf` in `apps/cloud-api`): a made-up token is refused by this alone,
 * before the API is asked. An adapter gives it, comparing in constant time.
 */
export type TokenCheck = (token: string) => boolean;

/** The time, and a timer: the use cases make neither. */
export type Clock = {
  /** The time now, in milliseconds since the epoch. */
  now(): number;
  /** Runs `run` once, `ms` from now. The function it returns stops it, if it has not run. */
  after(ms: number, run: () => void): () => void;
};

/**
 * What holds run tokens or credentials for a while. `held` lists the ones it holds now, which the
 * logger scrubs from every line (`relaySecrets` in `compose.ts`), so each is scrubbed for as long
 * as it is held.
 */
export type Holder = { held(): string[] };

/** Ids, kinds and counts; `err` is a failure's cause. */
export type LogFields = Readonly<Record<string, unknown>>;

/**
 * Where the relay says what it did: a server's or a tool's name, an outcome or a count in the
 * message, ids and kinds as fields, and a failure's cause as `err`, which the logger scrubs of
 * every secret the relay holds. Never a token, a header, an address, an argument or a result.
 */
export type Log = {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  child(fields: LogFields): Log;
};

/**
 * What a run's token reaches on one server, as the API answered it (`RelayResolve` in its
 * contract): the connection's address and the headers that carry its credential, the tools the
 * run may call there, and until when the answer may be kept.
 */
export type RunReach = {
  sessionId: string;
  workspaceId: string;
  factoryId: string;
  connectionId: string;
  url: string;
  headers: Record<string, string>;
  /** The tools the run may call, worked out by the API: the relay applies no hint itself. */
  tools: string[];
  /** The answer's `until`, in milliseconds since the epoch. */
  untilMs: number;
};

/**
 * The API's answer for a run's token on a server: what it reaches; `unknown` (404: a token or a
 * server the run does not have, or a grant gone); `ended` (410: the run ended); or `unavailable`,
 * the API did not answer as it should, so nothing is known.
 */
export type ResolveAnswer =
  | { kind: 'resolved'; answer: RunReach }
  | { kind: 'unknown' }
  | { kind: 'ended' }
  | { kind: 'unavailable' };

/**
 * One call through the relay, as the API records it (`RelayCall`), never its arguments or its
 * result. `tool` is null for a request that named none (a list, a connect). Its start is a time
 * here; the API's adapter writes it as ISO 8601 UTC.
 */
export type CallReport = {
  workspaceId: string;
  sessionId: string;
  connectionId: string;
  server: string;
  tool: string | null;
  startedAtMs: number;
  durationMs: number;
  outcome: CallOutcome;
  /** Why the relay refused it, a `snake_case` code, when `outcome` is `refused`. */
  refusal: string | null;
  responseBytes: number;
  /**
   * The hash of the tool list this request read, on a list's report alone (dated by its
   * `startedAtMs`); null on a call's, and on a list that failed.
   */
  liveHash: string | null;
};

/** What became of a report: recorded; refused as a whole (400, never sent again); or not taken. */
export type ReportAnswer = 'recorded' | 'refused' | 'unavailable';

/** The API's relay routes (`apps/cloud-api`, "The relay"), asked with `RELAY_SECRET`. */
export type ResolvePort = {
  /** What `token` reaches on `server`. Never throws: a failure is `unavailable`. */
  resolve(token: string, server: string): Promise<ResolveAnswer>;
  /** Sends the API calls the relay made. Never throws. */
  report(calls: readonly CallReport[]): Promise<ReportAnswer>;
};

/** Which upstream credential family a session proxy request asks the API to resolve. */
export type SessionResolveTarget = 'model' | 'git';

/** The API's resolved model credential for an active cloud session. */
export type SessionModelReach = {
  target: 'model';
  sessionId: string;
  workspaceId: string;
  harness: ModelHarness;
  apiKey: string;
  untilMs: number;
};

/** The API's resolved Git/GitHub credential for an active cloud session. */
export type SessionGitReach = {
  target: 'git';
  sessionId: string;
  workspaceId: string;
  repository: string;
  token: string;
  expiresAtMs: number;
  untilMs: number;
};

export type SessionReach = SessionModelReach | SessionGitReach;

/** The API's answer for a session proxy token resolve (`POST /api/relay/session/resolve`). */
export type SessionResolveAnswer =
  | { kind: 'resolved'; answer: SessionReach }
  | { kind: 'unknown' }
  | { kind: 'ended' }
  | { kind: 'unavailable' };

/** Resolves a cloud session's model or git credential from the API. Never throws. */
export type SessionResolvePort = {
  resolveSession(
    token: string,
    target: SessionResolveTarget,
    signal?: AbortSignal,
  ): Promise<SessionResolveAnswer>;
};

/** One streaming HTTP request sent through the net adapter's guarded proxy client. */
export type ProxyStreamRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array> | null;
  maxResponseBytes: number;
  headersTimeoutMs: number;
  bodyTimeoutMs: number;
  timeoutMs: number;
  signal?: AbortSignal;
};

/**
 * Raw upstream HTTP response returned by `ProxyStream`, without auto-decompression or redirect
 * following so the application layer can enforce redirect policy and stream bytes untouched.
 */
export type ProxyStreamResponse = {
  kind: 'response';
  status: number;
  headers: Array<[string, string]>;
  body: ReadableStream<Uint8Array> | null;
};

/** Streaming guarded upstream HTTP client (`adapters/net/proxyStream.ts`). */
export type ProxyStream = (request: ProxyStreamRequest) => Promise<ProxyStreamResponse>;
