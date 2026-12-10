/**
 * The session host's server: the core's (`rpcServer.ts`) behind a session pass. A client is let in
 * by a pass the cell signed for this session (`passVerifier.ts`), sent as the bearer token of t3's
 * calls before the socket, and opens the socket with a one-time ticket issued for it
 * (`socketTickets.ts`), never with the pass; the socket closes at the pass's `exp`. A session
 * with Consola's MCP server serves it to its threads' CLIs (`/mcp`, the core's `mcpHttp.ts`), and
 * an agent run adds a person's follow-ups from the cell (`followUpHttp.ts`).
 */
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import { isLoopback } from '../core/bind.ts';
import type { PassLifetime } from '../core/pass.ts';
import type { AgentRunSession, SessionMcp } from '../runtime/agentRunSession.ts';
import type { ThreadHandle } from '../../runtime/threadRuntime.ts';
import { FOLLOW_UP_PATH, serveFollowUp } from './followUpHttp.ts';
import { MCP_PATH, serveMcp } from '../../adapters/mcpHttp.ts';
import { parsePassKey, verifyPassWith } from './passVerifier.ts';
import type { PassKey, PassKeyInvalid } from './passVerifier.ts';
import { hostEnvironment, listenHost } from '../../adapters/rpcServer.ts';
import type {
  HostAccess,
  HostListenError,
  HostListening,
  ServedSession,
} from '../../adapters/rpcServer.ts';
import { makeSocketTickets } from './socketTickets.ts';

export interface SessionServerOptions {
  /** `0` asks for an ephemeral port; `listenSessionHost` answers the one it got. */
  readonly port: number;
  /** The address to bind. The caller chooses it; this server adds no default. */
  readonly host: string;
  /** The one session this host serves: a pass must name it, and it is the thread's id. */
  readonly sessionId: string;
  /** The cell's Ed25519 public key, as an SPKI PEM, that every pass is signed by. */
  readonly publicKeyPem: string;
  /** Already-parsed key for `publicKeyPem`, avoiding a duplicate `importSPKI` parse at startup. */
  readonly passKey?: PassKey;
  /**
   * A `--dev` host (`session/bin.ts`): its key pair is its own, and it takes the long pass it
   * signed with it (`PassLifetime` `dev`). Only on loopback: `listenSessionHost` refuses one bound
   * anywhere else.
   */
  readonly dev?: boolean;
  /**
   * The session, its agent run if it is one, and Consola's MCP server if it has one
   * (`agentRunSession.ts`).
   */
  readonly runtime: ThreadHandle & {
    readonly agentRun?: AgentRunSession | null;
    readonly mcp?: SessionMcp | null;
  };
}

/**
 * Where a client might put a pass. The socket takes none (a ticket alone opens it), but the name
 * is redacted wherever the server shows a URL, so a client that sends one leaves it in no log.
 */
const PASS_QUERY_PARAM = 'pass';
/**
 * Where t3's client puts the ticket it was issued (`authorization/remote.ts`
 * `resolveRemoteWebSocketConnectionUrl`): one of the host's own (`socketTickets.ts`).
 */
const WS_TICKET_QUERY_PARAM = 'wsTicket';
/**
 * The query parameters a pass or a ticket may travel in, which the core's server redacts wherever
 * Effect shows a URL it is handling (a request's inspection, a logger's or a tracer's URL),
 * beside Effect's own list (`hostRedactedUrlParams`).
 */
const CREDENTIAL_URL_PARAMS = [PASS_QUERY_PARAM, WS_TICKET_QUERY_PARAM] as const;

/** Why a socket is refused: no ticket, or one the host did not issue, used, or expired. */
const TICKET_REFUSED_REASON = 'A valid socket ticket is required.';
/** Why a connection the pass let in is closed (`4401`) at the pass's `exp`. */
const PASS_EXPIRED_REASON = 'The session pass has expired.';

/**
 * The session host is no t3 auth server: a connection is let in by its pass, and that is the only
 * session it holds. t3's client needs a descriptor; `sessionCookieName` is t3's name, and the host
 * sets no cookie.
 */
const SESSION_HOST_AUTH: HostAccess['auth'] = {
  policy: 'remote-reachable',
  bootstrapMethods: [],
  sessionMethods: ['bearer-access-token'],
  sessionCookieName: 't3_session',
};

/**
 * Whether the host names its machine to anyone who reaches its port: on loopback, or as a `--dev`
 * host. Bound past loopback (a sandbox's public port), its descriptor names no operating system,
 * architecture or version to scan for (`hostEnvironment`).
 */
const namesMachine = (options: Pick<SessionServerOptions, 'host' | 'dev'>): boolean =>
  options.dev === true || isLoopback(options.host);

/**
 * The session host as a t3 environment (`hostEnvironment`), for where it is bound, saying whether
 * its session offers side chats and its subagents' threads (an agent run's does neither:
 * `ThreadHandle.sideChats`, `ThreadHandle.subagents`).
 */
export const sessionHostEnvironment = (
  options: Pick<SessionServerOptions, 'sessionId' | 'host' | 'dev'> & {
    readonly sideChats: boolean;
    readonly subagentThreads: boolean;
  },
) =>
  hostEnvironment({
    sessionId: options.sessionId,
    namesMachine: namesMachine(options),
    sideChats: options.sideChats,
    subagentThreads: options.subagentThreads,
  });

/** The one session the session host serves: every socket, and t3's calls before the socket. */
export const sessionHostServed = (
  options: Pick<SessionServerOptions, 'sessionId' | 'host' | 'dev' | 'runtime'>,
): ServedSession => ({
  sessionId: options.sessionId,
  environment: sessionHostEnvironment({
    ...options,
    sideChats: options.runtime.sideChats !== null,
    subagentThreads: options.runtime.subagents !== null,
  }),
  runtime: options.runtime,
});

/**
 * Who the session host lets in, as the core's server takes it (`HostAccess`): a pass the cell
 * signed for this session, then a one-time ticket for the socket, the URL parameters either may
 * travel in redacted, and an agent run's two routes. Fails with `PassKeyInvalid` when
 * `publicKeyPem` is not an Ed25519 public key. `listenSessionHost` serves with it.
 */
export const sessionHostAccess = (
  options: Pick<
    SessionServerOptions,
    'sessionId' | 'host' | 'publicKeyPem' | 'passKey' | 'dev' | 'runtime'
  >,
): Effect.Effect<HostAccess, PassKeyInvalid> =>
  Effect.gen(function* () {
    // The key is parsed once, before the port is bound: a key that does not parse fails the
    // start, rather than refusing every pass as it arrives.
    const key = options.passKey ?? (yield* parsePassKey(options.publicKeyPem));
    const lifetime: PassLifetime = options.dev === true ? 'dev' : 'cell';
    const verify = (pass: string) =>
      Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
        verifyPassWith(pass, key, options.sessionId, Math.floor(nowMs / 1000), lifetime),
      );
    const tickets = makeSocketTickets();
    const agentRun = options.runtime.agentRun ?? null;
    const mcp = options.runtime.mcp ?? null;
    const session = sessionHostServed(options);
    const access: HostAccess = {
      auth: SESSION_HOST_AUTH,
      verify: (pass) =>
        verify(pass).pipe(
          Effect.map((claims) => ({ expiresAtSeconds: claims.exp })),
          Effect.mapError((rejected) => ({ missing: rejected.reason === 'missing' })),
        ),
      issueTicket: (admission) =>
        Effect.map(Clock.currentTimeMillis, (nowMs) =>
          tickets.issue(admission.expiresAtSeconds, nowMs),
        ),
      // The socket opens with a ticket alone, used once (`socketTickets.ts`); never with a pass.
      // The pass bounds the connection: it is closed at the `exp` of the pass the ticket was for.
      admitSocket: (url) =>
        Effect.map(Clock.currentTimeMillis, (nowMs) => {
          const redeemed = tickets.redeem(url.searchParams.get(WS_TICKET_QUERY_PARAM) ?? '', nowMs);
          return redeemed === null
            ? { admitted: false, reason: TICKET_REFUSED_REASON }
            : {
                admitted: true,
                session,
                until: { atSeconds: redeemed.passExpiresAtSeconds, reason: PASS_EXPIRED_REASON },
                // The session lasts as long as its host.
                sessionEnd: null,
              };
        }),
      redactedUrlParams: CREDENTIAL_URL_PARAMS,
      // Consola's MCP server (its app tools, and an agent run's tools), for its threads' CLIs
      // alone: a thread's token, never a pass, and no CORS (`mcpHttp.ts`); and an agent run's
      // person's follow-up for its orchestrator, from the cell: a pass, and no CORS
      // (`followUpHttp.ts`). A session without either has it as the `404` of an unknown path.
      route: (url) => {
        if (url.pathname === MCP_PATH) return mcp === null ? null : serveMcp(mcp.server);
        if (agentRun === null) return null;
        if (url.pathname === FOLLOW_UP_PATH) {
          return serveFollowUp(agentRun, verify, options.sessionId);
        }
        return null;
      },
    };
    return access;
  });

/**
 * Serves one session's thread behind its pass (`sessionHostAccess`), in the caller's scope, as
 * `listenHost` does. Fails with `PassKeyInvalid` when `publicKeyPem` is not an Ed25519 public key,
 * before the port is bound, and with `HostListenError` when it cannot listen.
 */
export const listenSessionHost = (
  options: SessionServerOptions,
): Effect.Effect<HostListening, HostListenError | PassKeyInvalid, Scope.Scope> =>
  Effect.gen(function* () {
    // A dev host's long pass never reaches a public address (`session/bin.ts` refuses the flags
    // first).
    if (options.dev === true && !isLoopback(options.host)) {
      return yield* Effect.die(
        new Error(`A --dev host listens only on loopback, not on ${options.host}.`),
      );
    }
    return yield* listenHost({
      address: { port: options.port, host: options.host },
      access: yield* sessionHostAccess(options),
      httpSession: sessionHostServed(options),
    });
  });
