import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

import type { ConnectionTarget } from "./model.ts";
import type {
  ConnectionAttemptError,
  ConnectionAttemptStage,
  PreparedConnection,
} from "./model.ts";
import type * as RpcSession from "../rpc/session.ts";

/**
 * What one connection attempt reports as it goes, as t3's driver reports it: preparing (asking for
 * a ticket), then opening the socket and synchronizing the session's first config.
 */
export type ConnectionDriverProgress =
  | {
      readonly stage: "preparing";
    }
  | {
      readonly stage: Exclude<ConnectionAttemptStage, "preparing">;
      readonly prepared: PreparedConnection;
    };

/** A session that came up, and the connection it came up on. */
export interface EnvironmentConnectionLease {
  readonly prepared: PreparedConnection;
  readonly session: RpcSession.RpcSession;
  /**
   * Ends once the credential the session was opened with has been renewed before it runs out
   * (a WebSocket's pass, `./pass.ts`): the supervisor then opens a session with the new one in
   * this one's place, as it replaces a silent socket, with no failure and no backoff. A transport
   * with no credential (a port the app opened) leaves it out.
   */
  readonly renewed?: Effect.Effect<void>;
}

/**
 * Whether the host behind a live session answers a fresh request: `answered`, `silent` (no answer
 * in time), or `unchecked` when the transport has no way to ask besides its session.
 */
export type RouteCheck = "answered" | "silent" | "unchecked";

/**
 * How the supervisor reaches its host: t3's `ConnectionDriver`, for one host over one transport
 * rather than a catalog entry's routes. `connect` makes one attempt, authorized afresh (a ticket
 * for a fresh pass over a WebSocket, `./host.ts`; nothing over a port the app opened), in the
 * attempt's scope, which closes its socket. `checkHost` is what the supervisor asks when a
 * socket goes quiet: a host that answers while its socket says nothing has lost the socket.
 */
export class ConnectionDriver extends Context.Service<
  ConnectionDriver,
  {
    readonly connect: (
      target: ConnectionTarget,
      reportProgress: (progress: ConnectionDriverProgress) => Effect.Effect<void>,
    ) => Effect.Effect<EnvironmentConnectionLease, ConnectionAttemptError, Scope.Scope>;
    readonly checkHost: (prepared: PreparedConnection) => Effect.Effect<RouteCheck>;
  }
>()("@consola/conversation-client/connection/driver/ConnectionDriver") {}
