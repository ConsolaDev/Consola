import { OUTCOME_OF, reportedTool } from '../domain/calls.js';
import type { CallOutcome } from '../domain/calls.js';
import { LIMITS } from '../domain/limits.js';
import { appOf, canonicalJson, onlyGranted, toolsHash, utf8Bytes } from '../domain/tools.js';
import type { ToolDefinition } from '../domain/tools.js';
import {
  RUN_WORDS,
  UpstreamFailed,
  redactedEverywhere,
  redactedText,
  refusalWords,
  secretsIn,
} from '../domain/words.js';
import type {
  CallReport,
  CallResult,
  Clock,
  Hasher,
  Holder,
  Log,
  Progress,
  ReadResult,
  ResolvePort,
  RunReach,
  Upstream,
  UpstreamOpener,
} from './ports.js';

/**
 * The run door's use case (`AGENTS.md`, "The run door"): an agent's MCP session on one server,
 * for a run's token. The door is an MCP server to the agent's CLI (`adapters/mcp/runServer.ts`)
 * and, through this, a client to the server, never a byte pipe:
 *
 * - **A session connects as it opens**: the token is resolved, and the server reached with the
 *   credential the API answered, before the agent hears its `initialize` answered, so a server
 *   that cannot be reached fails the session at once rather than listing nothing.
 * - **Every request that reaches the server asks the API again** (through the cache, so at most
 *   once a minute): a run that ended, or a grant taken away, ends the session; a connection whose
 *   address or key changed ends it too, so the agent's next session uses the new one.
 * - **The tools are the API's**: a list is the server's live list cut to the names the API gave
 *   (`onlyGranted`), and a call to any other tool is refused in words, never sent.
 * - **An MCP app goes through as its agent does** (`AGENTS.md`, "MCP apps"): a tool only an app
 *   may call (`appOf`'s `appOnly`) is left out of every list and its call refused in words, since
 *   no grant reaches those yet; the only resource read is the `ui://` document of a tool the run
 *   was given, read from the server the session reaches, as a call is. What a session's last list
 *   said decides both, and a session that never listed lists first.
 * - **At most `LIMITS.callsPerRun` requests to the server at once for one token**, every session
 *   of it together, a list and a session's handshake each counted as a call; and **one list at a
 *   time in a session**, every list asked meanwhile sharing its answer, so an agent cannot fill a
 *   server's connections, which every run shares.
 * - **The credential never reaches the agent.** In everything passed on (definitions, results,
 *   progress, a server's own words), every value of the credential's headers, whole or as its
 *   token, is `[redacted]`.
 * - **Every list and call is reported**, with how it ended; a list's report carries the hash of
 *   the list it read (`toolsHash`, the probe's function over the same parse), and a call's none,
 *   so the API can show that a server's tools changed, dated by the list's own start.
 */

/** Why the door answered a request with words instead of the server's answer. */
export type RefusalCode =
  /** The API no longer gives the token this server (404 or 410). */
  | 'access_ended'
  /** The API did not answer, and nothing kept says what the token reaches. */
  | 'api_unavailable'
  /** The connection's address or credential changed since the session opened. */
  | 'connection_changed'
  /** The session ended (its server ended it) before the request. */
  | 'session_ended'
  /** Talking to the server failed (`UpstreamFailed`). */
  | 'upstream_failed'
  /** A tool the run was not given. */
  | 'not_granted'
  /** A tool only an app may call, which no grant reaches yet. */
  | 'app_only'
  /** A read of anything but the `ui://` document of a tool the run was given. */
  | 'not_an_app_document'
  /** The run has `LIMITS.callsPerRun` requests (calls, lists, handshakes) open already. */
  | 'too_many_calls';

/**
 * The door's answer when it is no server's: a code, and the words an agent is shown. A class, so
 * nothing a server sends can pass for one.
 */
export class Refusal {
  constructor(
    readonly code: RefusalCode,
    readonly words: string,
  ) {}
}

/** What a session tells the MCP server that serves it. */
export type RunSessionEvents = {
  /** The server says its tools changed: the agent should list them again. */
  toolsChanged(): void;
  /** The session can go no further: close it, so the agent's next request opens another. */
  ended(): void;
};

/** One agent's MCP session on one server, for one run's token. */
export type RunSession = {
  /** Whether it ended: its access, its connection or its server's session did. */
  readonly ended: boolean;
  /**
   * The server's tools the run may call. Lists asked while one is open share its answer (one
   * list of the server's), so no one asker's stop ends it: it is bounded by its own time.
   */
  listTools(): Promise<ToolDefinition[] | Refusal>;
  callTool(
    name: string,
    args: unknown,
    signal: AbortSignal,
    onProgress?: (progress: Progress) => void,
  ): Promise<CallResult | Refusal>;
  /**
   * Reads the `ui://` document of an MCP app (`resources/read`), only one a tool the run was given
   * names in the session's last list.
   */
  readResource(uri: string, signal: AbortSignal): Promise<ReadResult | Refusal>;
  /** Asks the API again, as a request would (an idle session's): it ends on a 404 or a 410. */
  recheck(): Promise<void>;
  /** Ends the session and its server's. Says nothing: its opener closed it. */
  close(): Promise<void>;
};

export type RunDoor = {
  /** Opens a session for `token` on `server`, connected to the server, or why not. */
  open(
    token: string,
    server: string,
    events: RunSessionEvents,
    signal?: AbortSignal,
  ): Promise<RunSession | Refusal>;
};

export type RunDoorPorts = {
  resolve: ResolvePort;
  open: UpstreamOpener;
  hash: Hasher;
  report: (call: CallReport) => void;
  clock: Clock;
  /** Where a session that failed to open in a way the opener did not name is logged. */
  log: Log;
};

/**
 * What a session's last list said of the run's tools (`appOf`): the tools only an app may call,
 * and the `ui://` documents of the others, each with the tools that name it.
 */
type SessionApps = { appOnly: Set<string>; documents: Map<string, string[]> };

/** The words an agent is shown for a failure to talk to the server, its own marked as its. */
const wordsOf = (failure: UpstreamFailed): string =>
  failure.serverSaid === null
    ? failure.message
    : RUN_WORDS.serverSaid(failure.message, failure.serverSaid);

/** Whether two answers send the same request: the same connection, address and credential. */
const sameTarget = (a: RunReach, b: RunReach): boolean =>
  a.connectionId === b.connectionId &&
  a.url === b.url &&
  canonicalJson(a.headers) === canonicalJson(b.headers);

/**
 * The run door, and what its sessions hold (`held`): each one's token and credential, from the
 * moment it connects to its close.
 */
export function createRunDoor(ports: RunDoorPorts): RunDoor & Holder {
  const { resolve, hash, report, clock } = ports;
  /** The calls open for each token, every session's together. */
  const callsOpen = new Map<string, number>();
  /** Each session's token and credential, while it holds them. */
  const holding = new Set<readonly string[]>();

  const release = (token: string): void => {
    const left = (callsOpen.get(token) ?? 1) - 1;
    if (left <= 0) callsOpen.delete(token);
    else callsOpen.set(token, left);
  };

  return {
    held: () => [...holding].flat(),

    async open(token, server, events, signal) {
      const first = await resolve.resolve(token, server);
      if (first.kind === 'unknown' || first.kind === 'ended') {
        return new Refusal('access_ended', RUN_WORDS.accessEnded(server));
      }
      if (first.kind === 'unavailable') {
        return new Refusal('api_unavailable', RUN_WORDS.apiUnavailable);
      }

      /** The session's own answer: what its server was opened with. */
      const opened = first.answer;
      const secrets = Object.values(opened.headers);
      let ended = false;
      let closing: Promise<void> | undefined;
      let upstream: Upstream | undefined;

      const reported = (
        startedAtMs: number,
        tool: string | null,
        outcome: CallOutcome,
        refusal: string | null,
        responseBytes: number,
        liveHash: string | null = null,
      ): void =>
        report({
          workspaceId: opened.workspaceId,
          sessionId: opened.sessionId,
          connectionId: opened.connectionId,
          server,
          tool,
          startedAtMs,
          durationMs: Math.max(0, Math.round(clock.now() - startedAtMs)),
          outcome,
          refusal,
          responseBytes,
          liveHash,
        });

      const held = [token, ...secretsIn(secrets)];
      const closeUpstream = (): Promise<void> => {
        closing ??= (async () => {
          ended = true;
          await upstream?.close();
          holding.delete(held);
        })();
        return closing;
      };

      /** The session goes no further: its MCP server hears it, and its server's session ends. */
      const end = (): void => {
        if (ended) return;
        ended = true;
        events.ended();
        void closeUpstream();
      };

      // The handshake is a request to the server like a call: it holds one of the run's slots
      // while it runs, so a run's opens cannot take every connection to a server many runs share.
      const busy = callsOpen.get(token) ?? 0;
      if (busy >= LIMITS.callsPerRun) {
        return new Refusal('too_many_calls', RUN_WORDS.tooManyOpens);
      }
      callsOpen.set(token, busy + 1);
      holding.add(held);
      const startedAt = clock.now();
      try {
        upstream = await ports.open({ url: opened.url, headers: { ...opened.headers } }, signal, {
          toolsChanged: () => {
            if (!ended) events.toolsChanged();
          },
          ended: end,
        });
      } catch (error) {
        if (error instanceof UpstreamFailed) {
          holding.delete(held);
          reported(startedAt, null, OUTCOME_OF[error.kind], null, 0);
          return new Refusal('upstream_failed', wordsOf(error));
        }
        // Any other failure (the agent hanging up, a fault) can quote the credential, so it is
        // logged while the session still holds it, and the agent hears fixed words.
        ports.log[signal?.aborted ? 'warn' : 'error'](`a session on ${server} failed to open`, {
          err: error,
        });
        holding.delete(held);
        return new Refusal('upstream_failed', RUN_WORDS.couldNotOpen);
      } finally {
        release(token);
      }
      const connected = upstream;
      /** The list open in this session, which every list asked meanwhile shares. */
      let listing: Promise<ToolDefinition[] | Refusal> | undefined;
      /** What the session's last list said of its apps: undefined until it lists. */
      let apps: SessionApps | undefined;
      const lastApps = (): SessionApps | undefined => apps;

      /** What the session's last list said of its apps, listing first when it never listed. */
      const appsKnown = async (): Promise<SessionApps | Refusal> => {
        const before = lastApps();
        if (before !== undefined) return before;
        const listed = await session.listTools();
        if (listed instanceof Refusal) return listed;
        return lastApps() ?? { appOnly: new Set(), documents: new Map() };
      };
      // A session its server ended before the opener returned is closed with it.
      if (ended) void connected.close();

      /** What the token reaches now, or why the session goes no further. */
      const now = async (): Promise<RunReach | Refusal> => {
        if (ended) return new Refusal('session_ended', RUN_WORDS.sessionEnded(server));
        const answer = await resolve.resolve(token, server);
        if (answer.kind === 'unknown' || answer.kind === 'ended') {
          end();
          return new Refusal('access_ended', RUN_WORDS.accessEnded(server));
        }
        if (answer.kind === 'unavailable') {
          return new Refusal('api_unavailable', RUN_WORDS.apiUnavailable);
        }
        if (!sameTarget(answer.answer, opened)) {
          end();
          return new Refusal('connection_changed', RUN_WORDS.connectionChanged(server));
        }
        // A request may have ended the session while this was asked.
        if (ended) return new Refusal('session_ended', RUN_WORDS.sessionEnded(server));
        return answer.answer;
      };

      const session: RunSession = {
        get ended() {
          return ended;
        },

        listTools() {
          listing ??= (async (): Promise<ToolDefinition[] | Refusal> => {
            const started = clock.now();
            const reach = await now();
            if (reach instanceof Refusal) {
              reported(started, null, 'refused', reach.code, 0);
              return reach;
            }
            // A list is a request to the server like a call: it takes one of the run's slots.
            const open = callsOpen.get(token) ?? 0;
            if (open >= LIMITS.callsPerRun) {
              reported(started, null, 'refused', 'too_many_calls', 0);
              return new Refusal('too_many_calls', RUN_WORDS.tooManyCalls);
            }
            callsOpen.set(token, open + 1);
            let tools: ToolDefinition[];
            try {
              tools = await connected.list();
            } catch (error) {
              if (!(error instanceof UpstreamFailed)) throw error;
              reported(started, null, OUTCOME_OF[error.kind], null, 0);
              return new Refusal('upstream_failed', wordsOf(error));
            } finally {
              release(token);
            }
            // The hash is of the list as the server gave it, on this list's report alone, dated by
            // its start: a call carries none, so a call made after a Check never brings back a
            // list read before it. The agent sees the list granted, masked, less the tools only an
            // app may call.
            const seen: SessionApps = { appOnly: new Set(), documents: new Map() };
            const agents: ToolDefinition[] = [];
            for (const tool of onlyGranted(tools, reach.tools)) {
              const app = appOf(tool);
              if (app.appOnly) {
                seen.appOnly.add(tool.name);
                continue;
              }
              agents.push(tool);
              if (app.document !== null) {
                seen.documents.set(app.document, [
                  ...(seen.documents.get(app.document) ?? []),
                  tool.name,
                ]);
              }
            }
            apps = seen;
            const granted = redactedEverywhere(agents, secrets);
            const bytes = utf8Bytes(JSON.stringify(granted));
            reported(started, null, 'ok', null, bytes, toolsHash(tools, hash));
            return granted;
          })().finally(() => {
            listing = undefined;
          });
          return listing;
        },

        async callTool(name, args, callers, onProgress) {
          const started = clock.now();
          const tool = reportedTool(name);
          const refuse = (refusal: Refusal): Refusal => {
            reported(started, tool, 'refused', refusal.code, 0);
            return refusal;
          };
          const reach = await now();
          if (reach instanceof Refusal) return refuse(reach);
          if (!reach.tools.includes(name)) {
            return refuse(new Refusal('not_granted', refusalWords(name)));
          }
          const known = await appsKnown();
          if (known instanceof Refusal) return refuse(known);
          if (known.appOnly.has(name)) {
            return refuse(new Refusal('app_only', RUN_WORDS.appOnly(name)));
          }
          const open = callsOpen.get(token) ?? 0;
          if (open >= LIMITS.callsPerRun) {
            return refuse(new Refusal('too_many_calls', RUN_WORDS.tooManyCalls));
          }
          callsOpen.set(token, open + 1);
          try {
            const heard =
              onProgress === undefined
                ? undefined
                : (progress: Progress) =>
                    onProgress(
                      progress.message === undefined
                        ? progress
                        : { ...progress, message: redactedText(progress.message, secrets) },
                    );
            const result = redactedEverywhere(
              await connected.call(name, args, callers, heard),
              secrets,
            );
            const outcome = result.isError === true ? 'tool_error' : 'ok';
            reported(started, tool, outcome, null, utf8Bytes(JSON.stringify(result)));
            return result;
          } catch (error) {
            if (error instanceof UpstreamFailed) {
              reported(started, tool, OUTCOME_OF[error.kind], null, 0);
              return new Refusal('upstream_failed', wordsOf(error));
            }
            if (callers.aborted) {
              // The agent stopped it, or its session closed: it went no further.
              reported(started, tool, 'refused', 'cancelled', 0);
              throw error;
            }
            reported(started, tool, 'upstream_unreachable', null, 0);
            // Never the error's own words: the agent hears fixed ones (the SDK sends only a
            // message), and the cause stays in the relay.
            throw new Error(RUN_WORDS.relayFailed, { cause: error });
          } finally {
            release(token);
          }
        },

        async readResource(uri, callers) {
          const started = clock.now();
          // A read names no tool: it is reported as a list is, with no tool and no hash.
          const refuse = (refusal: Refusal): Refusal => {
            reported(started, null, 'refused', refusal.code, 0);
            return refusal;
          };
          const reach = await now();
          if (reach instanceof Refusal) return refuse(reach);
          const known = await appsKnown();
          if (known instanceof Refusal) return refuse(known);
          // Only a document a tool of the run names, as the session's last list said and the API's
          // grant says now: never another resource, and never another server's.
          const named = known.documents.get(uri) ?? [];
          if (!named.some((tool) => reach.tools.includes(tool))) {
            return refuse(new Refusal('not_an_app_document', RUN_WORDS.notAnAppDocument));
          }
          const open = callsOpen.get(token) ?? 0;
          if (open >= LIMITS.callsPerRun) {
            return refuse(new Refusal('too_many_calls', RUN_WORDS.tooManyCalls));
          }
          callsOpen.set(token, open + 1);
          try {
            const result = redactedEverywhere(await connected.read(uri, callers), secrets);
            reported(started, null, 'ok', null, utf8Bytes(JSON.stringify(result)));
            return result;
          } catch (error) {
            if (error instanceof UpstreamFailed) {
              reported(started, null, OUTCOME_OF[error.kind], null, 0);
              return new Refusal('upstream_failed', wordsOf(error));
            }
            if (callers.aborted) {
              reported(started, null, 'refused', 'cancelled', 0);
              throw error;
            }
            reported(started, null, 'upstream_unreachable', null, 0);
            throw new Error(RUN_WORDS.relayFailed, { cause: error });
          } finally {
            release(token);
          }
        },

        async recheck() {
          if (!ended) await now();
        },

        close: closeUpstream,
      };
      return session;
    },
  };
}
