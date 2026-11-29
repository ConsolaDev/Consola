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

/** One MCP session with one server, as its client. */
export type Upstream = {
  /**
   * Every tool the server lists, every page of it, as the SDK's parse read them, held to
   * `LIMITS` (past one, `UpstreamFailed('too_large')` with words that say which, and nothing of
   * the list is kept).
   */
  list(signal?: AbortSignal): Promise<ToolDefinition[]>;
  /** Calls one tool with its arguments (an object, or none). */
  call(name: string, args: unknown, signal: AbortSignal): Promise<CallResult>;
  /** Ends the session with the server and every request still open. Never fails. */
  close(): Promise<void>;
};

/** Connects to a server and opens an MCP session with it. */
export type UpstreamOpener = (target: UpstreamTarget, signal?: AbortSignal) => Promise<Upstream>;

/** SHA-256 of a text, as 64 lowercase hex digits. An adapter gives it. */
export type Hasher = (text: string) => string;
