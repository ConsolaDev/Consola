import { OUTCOME_OF, reportedTool, runKey } from '../domain/calls.js';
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
 * for that agent's token (a run has one for each of its agents). The door is an MCP server to the agent's CLI (`adapters/mcp/runServer.ts`)
 * and, through this, a client to the server, never a byte pipe:
 *
 * - **A session connects as it opens**: the token is resolved, and the server reached with the
 *   credential the API answered, before the agent hears its `initialize` answered, so a server
 *   that cannot be reached fails the session at once rather than listing nothing.
 * - **Every request that reaches the server asks the API again** (through the cache, so at most
 *   once a minute): a run that ended, or a grant taken away, ends the session at once; a connection
 *   whose address or credential changed closes it, so the agent's next session uses the new one.
 * - **A session that closes cuts off nothing** (`drain`): it takes no new request, and its session
 *   with the server ends once the requests open on it have ended, each held to its own time
 *   (`LIMITS.callMs`). A write cut off is one nobody knows the end of.
 * - **The tools are the API's**: a list is the server's live list cut to the names the API gave
 *   (`onlyGranted`), and a call to any other tool is refused in words, never sent.
 * - **An MCP app goes through as its agent does** (`AGENTS.md`, "MCP apps"): a tool only an app
 *   may call (`appOf`'s `appOnly`) is left out of every list and its call refused in words, since
 *   no grant reaches those yet; the only resource read is the `ui://` document of a tool the run
 *   was given, read from the server the session reaches, as a call is. What a session's last list
 *   said decides both, and a session that never listed lists first.
 * - **At most `LIMITS.callsPerRun` requests to the server at once for one run**, every agent's
 *   token and every session together, a list and a session's handshake each counted as a call; and
 *   **one list at a time in a session**, every list asked meanwhile sharing its answer, so an agent
 *   cannot fill a server's connections, which every run shares. An open and a list find a slot by
 *   waiting for one (`LIMITS.connectMs` at most, in the order they came, whichever agent asked),
 *   since an agent's CLI marks a server failed for good when its connect or its first list is
 *   refused; a call and a read never wait, since an agent hears their refusal and goes on. At most
 *   `LIMITS.sessionsPerRun` of a run's requests wait: past them, one is refused at once. **A request
 *   that has its slot asks the API again** before it reaches the server: its run may have ended, or
 *   its grant gone, while it waited.
 * - **A service account's token its server answers 401 to as a session opens** is said to the API,
 *   by its hash, and the session opens with what the API answers, if it is another. What was kept
 *   may be older than what the API holds, which may be refused too, and so may the one the API then
 *   gets: so it is said up to `CREDENTIALS_TRIED` times, and the last tells the API the connection
 *   needs a person. A 401 in an open session closes it, so the agent's next one opens that way. A
 *   key or a person's token is renewed by no run: a 401 is that one request's error alone, since a
 *   server may answer one to a tool the credential may not use.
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
  | 'too_many_calls'
  /** The run has `LIMITS.sessionsPerRun` sessions open, each busy. */
  | 'too_many_sessions';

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

/** One agent's MCP session on one server, for that agent's token. */
export type RunSession = {
  /** The run it belongs to (`runKey`): what a run's sessions are counted by. */
  readonly run: string;
  /** Whether it ended, or takes no new request: its access, its connection or its server's session did. */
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
  /**
   * Asks the API again, as a request would (an idle session's, or one that is closing): it ends at
   * once on a 404 or a 410.
   */
  recheck(): Promise<void>;
  /** Ends the session and its server's. Says nothing: its opener closed it. */
  close(): Promise<void>;
};

export type RunDoor = {
  /**
   * Opens a session for `token` on `server`, connected to the server, or why not. `admit` is told
   * the run as soon as the API says which it is, before anything else is done: false when the run
   * may hold no more sessions, and the open is then refused.
   */
  open(
    token: string,
    server: string,
    events: RunSessionEvents,
    signal?: AbortSignal,
    admit?: (run: string) => boolean,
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

/**
 * How many credentials a session tries to open with, each refused one said to the API: the one kept,
 * the one the API holds by now, and the one it gets once that is refused.
 */
const CREDENTIALS_TRIED = 3;

/** Whether a server answered 401: it does not take the credential. */
const isUnauthorized = (error: unknown): boolean =>
  error instanceof UpstreamFailed && error.status === 401;

/** Whether the API renews what this answer carries once its server refuses it: a service account's. */
const isRenewable = (reach: RunReach): boolean => reach.auth === 'client_credentials';

/** Whether two answers send the same request: the same connection, address and credential. */
const sameTarget = (a: RunReach, b: RunReach): boolean =>
  a.connectionId === b.connectionId &&
  a.url === b.url &&
  canonicalJson(a.headers) === canonicalJson(b.headers);

/**
 * How a wait for one of a run's slots ended: it holds one (`taken`), none freed within
 * `LIMITS.connectMs` or the run's line was full (`busy`), or its caller gave it up (`stopped`).
 */
type SlotWait = 'taken' | 'busy' | 'stopped';

/**
 * The run door, and what its sessions hold (`held`): each one's token and credential, from the
 * moment it connects to its close.
 */
export function createRunDoor(ports: RunDoorPorts): RunDoor & Holder {
  const { resolve, hash, report, clock } = ports;
  /** The calls open for each run (`runKey`), every token's and every session's of it together. */
  const callsOpen = new Map<string, number>();
  /**
   * The requests of each run waiting for one of its slots, in the order they came. A slot given
   * back goes to the first of them (`release`), so none goes to a request that came later; one
   * given up leaves its line at once, so none is ever handed to it.
   */
  const waiting = new Map<string, Array<() => void>>();

  /** Takes one of the run's slots, when one is free. */
  const take = (run: string): boolean => {
    const open = callsOpen.get(run) ?? 0;
    if (open >= LIMITS.callsPerRun) return false;
    callsOpen.set(run, open + 1);
    return true;
  };

  /** Gives a slot back: to the first request waiting for one, which then holds it, or to the run. */
  const release = (run: string): void => {
    const line = waiting.get(run);
    const next = line?.shift();
    if (line?.length === 0) waiting.delete(run);
    if (next !== undefined) {
      next();
      return;
    }
    const left = (callsOpen.get(run) ?? 1) - 1;
    if (left <= 0) callsOpen.delete(run);
    else callsOpen.set(run, left);
  };
  /** Each session's token and credential, while it holds them. */
  const holding = new Set<readonly string[]>();

  /**
   * Takes one of the run's slots, waiting for one to be given back for at most
   * `LIMITS.connectMs`, until `stop` is aborted. At most `LIMITS.sessionsPerRun` of a run's
   * requests wait, which is what its sessions can ask (an open holds one of their places, and a
   * session waits for one list at a time); past them a request is `busy` at once. A request whose
   * wait ends without a slot has left its line by then: it holds nothing, and is handed nothing.
   */
  const slotFor = (run: string, stop: AbortSignal | undefined): Promise<SlotWait> => {
    if (take(run)) return Promise.resolve('taken');
    if (stop?.aborted === true) return Promise.resolve('stopped');
    const line = waiting.get(run) ?? [];
    if (line.length >= LIMITS.sessionsPerRun) return Promise.resolve('busy');
    waiting.set(run, line);
    return new Promise((settle) => {
      let cancelTimer: () => void = () => {};
      const leave = (how: SlotWait): void => {
        cancelTimer();
        stop?.removeEventListener('abort', stopped);
        const at = line.indexOf(given);
        if (at !== -1) line.splice(at, 1);
        if (line.length === 0 && waiting.get(run) === line) waiting.delete(run);
        settle(how);
      };
      // Handed the slot by `release`, which has already taken it off the line.
      const given = (): void => leave('taken');
      const stopped = (): void => leave('stopped');
      line.push(given);
      cancelTimer = clock.after(LIMITS.connectMs, () => leave('busy'));
      stop?.addEventListener('abort', stopped, { once: true });
    });
  };

  /**
   * The one way a request reaches a server: it waits for what `slot` says, asks what the token
   * reaches now, and only then acts, on that answer alone. Its run may have ended, or its grant been
   * lowered, since it was first asked. The slot goes back whatever happens. Answers how the wait
   * ended when it got none.
   */
  const inSlot = async <T extends object>(
    run: string,
    slot: SlotWait | Promise<SlotWait>,
    ask: () => Promise<RunReach | Refusal>,
    act: (reach: RunReach) => Promise<T | Refusal>,
  ): Promise<T | Refusal | Exclude<SlotWait, 'taken'>> => {
    const wait = await slot;
    if (wait !== 'taken') return wait;
    try {
      const reach = await ask();
      return reach instanceof Refusal ? reach : await act(reach);
    } finally {
      release(run);
    }
  };

  return {
    held: () => [...holding].flat(),

    async open(token, server, events, signal, admit = () => true) {
      const first = await resolve.resolve(token, server);
      if (first.kind === 'unknown' || first.kind === 'ended') {
        return new Refusal('access_ended', RUN_WORDS.accessEnded(server));
      }
      if (first.kind === 'unavailable') {
        return new Refusal('api_unavailable', RUN_WORDS.apiUnavailable);
      }

      const run = runKey(first.answer);
      if (!admit(run)) return new Refusal('too_many_sessions', RUN_WORDS.tooManySessions);

      /** The session's own answer: what its server was opened with. */
      let opened = first.answer;
      let secrets = Object.values(opened.headers);
      let ended = false;
      /** It takes no new request, and ends once none is open on the server. */
      let draining = false;
      /** The requests open on the server. */
      let working = 0;
      let closing: Promise<void> | undefined;
      let upstream: Upstream | undefined;
      /** Aborted as the session ends or closes: a list waiting for a slot then gives it up. */
      const stopping = new AbortController();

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

      /** What the session holds now: its token, and the credential it connected with last. */
      let held: readonly string[] = [token, ...secretsIn(secrets)];
      const hold = (): void => {
        holding.delete(held);
        held = [token, ...secretsIn(secrets)];
        holding.add(held);
      };
      const closeUpstream = (): Promise<void> => {
        closing ??= (async () => {
          ended = true;
          stopping.abort();
          await upstream?.close();
          holding.delete(held);
        })();
        return closing;
      };

      /** The session goes no further, at once: its MCP server hears it, and its server's session ends. */
      const end = (): void => {
        if (ended) return;
        ended = true;
        if (!draining) events.ended();
        void closeUpstream();
      };

      /** The session takes no new request, and ends once those open on the server have ended. */
      const drain = (): void => {
        if (ended || draining) return;
        draining = true;
        events.ended();
        stopping.abort();
        if (working === 0) void closeUpstream();
      };

      /** A request's failure: a service account's token refused closes the session, as it opens another. */
      const heardRefusal = (error: UpstreamFailed): void => {
        if (isUnauthorized(error) && isRenewable(opened)) drain();
      };

      // The handshake is a request to the server like a call: it holds one of the run's slots
      // while it runs, so a run's opens cannot take every connection to a server many runs share.
      // It waits for one, since an agent's CLI whose connect is refused marks the server failed.
      let startedAt = clock.now();
      let reached: Upstream | Refusal | Exclude<SlotWait, 'taken'>;
      try {
        reached = await inSlot(
          run,
          slotFor(run, signal),
          async () => {
            const again = await resolve.resolve(token, server);
            if (again.kind === 'resolved') return again.answer;
            return again.kind === 'unavailable'
              ? new Refusal('api_unavailable', RUN_WORDS.apiUnavailable)
              : new Refusal('access_ended', RUN_WORDS.accessEnded(server));
          },
          async (reach) => {
            const connect = async (to: RunReach): Promise<Upstream> => {
              signal?.throwIfAborted();
              // What it connects with is what the API says now.
              opened = to;
              secrets = Object.values(to.headers);
              hold();
              startedAt = clock.now();
              upstream = await ports.open({ url: to.url, headers: { ...to.headers } }, signal, {
                toolsChanged: () => {
                  if (!ended && !draining) events.toolsChanged();
                },
                ended: end,
              });
              return upstream;
            };
            /** What the token reaches once the API knows this credential was refused. */
            const told = async (used: RunReach): Promise<RunReach | null> => {
              const answer = await resolve.resolve(
                token,
                server,
                hash(canonicalJson(used.headers)),
              );
              return answer.kind !== 'resolved' || sameTarget(answer.answer, used)
                ? null
                : answer.answer;
            };
            let used = reach;
            for (let tried = 1; ; tried += 1) {
              try {
                return await connect(used);
              } catch (error) {
                if (!isUnauthorized(error) || !isRenewable(used)) throw error;
                const other = await told(used);
                if (other === null || tried >= CREDENTIALS_TRIED) throw error;
                used = other;
              }
            }
          },
        );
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
      }
      // The agent went away as it waited: its own abort, as one during the handshake would be.
      if (reached === 'stopped') signal?.throwIfAborted();
      if (reached === 'stopped' || reached === 'busy') {
        return new Refusal('too_many_calls', RUN_WORDS.tooManyOpens);
      }
      if (reached instanceof Refusal) return reached;
      const connected = reached;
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
        if (ended || draining) return new Refusal('session_ended', RUN_WORDS.sessionEnded(server));
        const answer = await resolve.resolve(token, server);
        if (answer.kind === 'unknown' || answer.kind === 'ended') {
          end();
          return new Refusal('access_ended', RUN_WORDS.accessEnded(server));
        }
        if (answer.kind === 'unavailable') {
          return new Refusal('api_unavailable', RUN_WORDS.apiUnavailable);
        }
        if (!sameTarget(answer.answer, opened)) {
          drain();
          return new Refusal('connection_changed', RUN_WORDS.connectionChanged(server));
        }
        // A request may have ended the session while this was asked.
        if (ended || draining) return new Refusal('session_ended', RUN_WORDS.sessionEnded(server));
        return answer.answer;
      };

      /** A request of this session's to its server, in one of the run's slots (`inSlot`). */
      const onServer = <T extends object>(
        slot: SlotWait | Promise<SlotWait>,
        act: (reach: RunReach) => Promise<T | Refusal>,
      ) =>
        inSlot(run, slot, now, async (reach) => {
          working += 1;
          try {
            return await act(reach);
          } finally {
            working -= 1;
            if (draining && working === 0) void closeUpstream();
          }
        });
      /** A call and a read never wait for a slot: the agent hears the refusal, and goes on. */
      const slotNow = (): SlotWait => (take(run) ? 'taken' : 'busy');

      const session: RunSession = {
        run,
        get ended() {
          return ended || draining;
        },

        listTools() {
          listing ??= (async (): Promise<ToolDefinition[] | Refusal> => {
            const started = clock.now();
            const refuse = (refusal: Refusal): Refusal => {
              reported(started, null, 'refused', refusal.code, 0);
              return refusal;
            };
            // Refused at once when the session goes no further, before it waits for anything.
            const reach = await now();
            if (reach instanceof Refusal) return refuse(reach);
            // A list is a request to the server like a call: it takes one of the run's slots,
            // waiting for one, since an agent's CLI whose first list is refused marks the server
            // failed.
            let listed: { tools: ToolDefinition[]; allowed: string[] };
            try {
              const got = await onServer(slotFor(run, stopping.signal), async (still) => ({
                allowed: still.tools,
                tools: await connected.list(),
              }));
              if (got === 'busy') {
                return refuse(new Refusal('too_many_calls', RUN_WORDS.tooManyCalls));
              }
              // The session ended as the list waited.
              if (got === 'stopped') {
                return refuse(new Refusal('session_ended', RUN_WORDS.sessionEnded(server)));
              }
              if (got instanceof Refusal) return refuse(got);
              listed = got;
            } catch (error) {
              if (!(error instanceof UpstreamFailed)) throw error;
              reported(started, null, OUTCOME_OF[error.kind], null, 0);
              heardRefusal(error);
              return new Refusal('upstream_failed', wordsOf(error));
            }
            const { tools, allowed } = listed;
            // The hash is of the list as the server gave it, on this list's report alone, dated by
            // its start: a call carries none, so a call made after a Check never brings back a
            // list read before it. The agent sees the list granted, masked, less the tools only an
            // app may call.
            const seen: SessionApps = { appOnly: new Set(), documents: new Map() };
            const agents: ToolDefinition[] = [];
            for (const tool of onlyGranted(tools, allowed)) {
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
            const answered = await onServer(slotNow(), async (still) =>
              // Its first list, or a grant lowered meanwhile, may have taken the tool away.
              still.tools.includes(name)
                ? connected.call(name, args, callers, heard)
                : new Refusal('not_granted', refusalWords(name)),
            );
            if (answered === 'busy' || answered === 'stopped') {
              return refuse(new Refusal('too_many_calls', RUN_WORDS.tooManyCalls));
            }
            if (answered instanceof Refusal) return refuse(answered);
            const result = redactedEverywhere(answered, secrets);
            const outcome = result.isError === true ? 'tool_error' : 'ok';
            reported(started, tool, outcome, null, utf8Bytes(JSON.stringify(result)));
            return result;
          } catch (error) {
            if (error instanceof UpstreamFailed) {
              reported(started, tool, OUTCOME_OF[error.kind], null, 0);
              heardRefusal(error);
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
          const admitted = (may: RunReach) => named.some((tool) => may.tools.includes(tool));
          const refused = () => new Refusal('not_an_app_document', RUN_WORDS.notAnAppDocument);
          if (!admitted(reach)) return refuse(refused());
          // Refused when the run's slots are full, the app's tool stays a plain row.
          try {
            const answered = await onServer(slotNow(), async (still) =>
              admitted(still) ? connected.read(uri, callers) : refused(),
            );
            if (answered === 'busy' || answered === 'stopped') {
              return refuse(new Refusal('too_many_calls', RUN_WORDS.tooManyCalls));
            }
            if (answered instanceof Refusal) return refuse(answered);
            const result = redactedEverywhere(answered, secrets);
            reported(started, null, 'ok', null, utf8Bytes(JSON.stringify(result)));
            return result;
          } catch (error) {
            if (error instanceof UpstreamFailed) {
              reported(started, null, OUTCOME_OF[error.kind], null, 0);
              heardRefusal(error);
              return new Refusal('upstream_failed', wordsOf(error));
            }
            if (callers.aborted) {
              reported(started, null, 'refused', 'cancelled', 0);
              throw error;
            }
            reported(started, null, 'upstream_unreachable', null, 0);
            throw new Error(RUN_WORDS.relayFailed, { cause: error });
          }
        },

        async recheck() {
          if (ended) return;
          if (!draining) {
            await now();
            return;
          }
          // Closing anyway: only access taken away ends what is still open on the server.
          const answer = await resolve.resolve(token, server);
          if (answer.kind === 'unknown' || answer.kind === 'ended') end();
        },

        close: closeUpstream,
      };
      return session;
    },
  };
}
