import { EnvironmentId } from "@consola/conversation";
import * as Schema from "effect/Schema";

import { MarkedText } from "../errors/translatable.ts";
import type { HostEnvironmentDescriptor } from "../rpc/hostWire.ts";

/**
 * The host a conversation's client connects to: one session's host, reached over the transport
 * the app hands in (`./transport.ts`). t3's client knew four kinds (its own server, a saved
 * bearer environment, one reached through T3 Connect, one over SSH), each with saved routes; a
 * conversation has one host and one way there, so its target names only that host.
 */
export class HostConnectionTarget extends Schema.TaggedClass<HostConnectionTarget>()(
  "HostConnectionTarget",
  {
    environmentId: EnvironmentId,
    label: Schema.String,
    /**
     * The host runs beside the client, as the desktop's machine host does behind its window, so
     * the device reporting offline (often wrongly) never parks the connection, as t3's client
     * never parks its own server. The report still probes the live session.
     */
    local: Schema.optionalKey(Schema.Boolean),
  },
) {}

export type ConnectionTarget = HostConnectionTarget;

export type NetworkStatus = "unknown" | "offline" | "online";

export const ConnectionTransientReason = Schema.Literals([
  "network",
  "timeout",
  "transport",
  "endpoint-unavailable",
  "remote-unavailable",
  "session-pending",
]);
export type ConnectionTransientReason = typeof ConnectionTransientReason.Type;

export const ConnectionBlockedReason = Schema.Literals([
  "authentication",
  "configuration",
  "permission",
  "unsupported",
]);
export type ConnectionBlockedReason = typeof ConnectionBlockedReason.Type;

/** A part of the path to a host: this device, or the host itself. */
export const ConnectionHop = Schema.Literals(["device", "server"]);
export type ConnectionHop = typeof ConnectionHop.Type;

/** Where a failure happened, when the code that saw it knows. */
const ConnectionFailureFields = {
  hop: Schema.optionalKey(ConnectionHop),
  httpStatus: Schema.optionalKey(Schema.Number),
};

export class ConnectionTransientError extends Schema.TaggedError<ConnectionTransientError>()(
  "ConnectionTransientError",
  {
    reason: ConnectionTransientReason,
    detail: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    traceId: Schema.optionalKey(Schema.String),
    ...ConnectionFailureFields,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export class ConnectionBlockedError extends Schema.TaggedError<ConnectionBlockedError>()(
  "ConnectionBlockedError",
  {
    reason: ConnectionBlockedReason,
    detail: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    traceId: Schema.optionalKey(Schema.String),
    ...ConnectionFailureFields,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export type ConnectionAttemptError = ConnectionTransientError | ConnectionBlockedError;

/** One connection attempt, prepared: where its socket goes, and what the host said of itself. */
export interface PreparedConnection {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly target: ConnectionTarget;
  /** The host's HTTP origin, where its routes before the socket are, or null over a port. */
  readonly httpBaseUrl: string | null;
  /** What the host said about itself while this connection was prepared. */
  readonly descriptor?: HostEnvironmentDescriptor;
}

export type SupervisorConnectionPhase =
  | "available"
  | "offline"
  | "connecting"
  | "backoff"
  | "connected"
  | "blocked";

export type ConnectionAttemptStage = "preparing" | "opening" | "synchronizing";

export interface SupervisorConnectionState {
  readonly desired: boolean;
  readonly network: NetworkStatus;
  readonly phase: SupervisorConnectionPhase;
  readonly stage: ConnectionAttemptStage | null;
  readonly attempt: number;
  readonly generation: number;
  readonly lastFailure: ConnectionAttemptError | null;
  readonly retryAt: number | null;
}

export type ConnectionProjectionPhase = "disconnected" | "synchronizing" | "ready";

export function connectionProjectionPhase(
  state: SupervisorConnectionState,
): ConnectionProjectionPhase {
  switch (state.phase) {
    case "connecting":
      return "synchronizing";
    case "connected":
      return "ready";
    case "available":
    case "offline":
    case "backoff":
    case "blocked":
      return "disconnected";
  }
}

export const AVAILABLE_CONNECTION_STATE: SupervisorConnectionState = Object.freeze({
  desired: false,
  network: "unknown",
  phase: "available",
  stage: null,
  attempt: 0,
  generation: 0,
  lastFailure: null,
  retryAt: null,
});
