/**
 * What the client says to a host beside the thread's own methods (`@consola/conversation`'s
 * `WsThreadRpcGroup`): the two methods a session needs to start and stay up, and the ticket a pass
 * opens the socket with.
 *
 * They are t3's (`contracts`' `rpc.ts`, `server.ts`, `environment.ts`, `auth.ts`,
 * `environmentHttp.ts`), with the same tags, paths and wire, so a host that serves t3's
 * `WsRpcGroup` answers them unchanged. Each answer is read only as far as the client reads it: a
 * struct keeps the fields named here and ignores the rest, as Effect's schemas do, so a config
 * carrying t3's keybindings or settings decodes into the narrow shape below. The host's config
 * is its environment, its providers and its clock; nothing else of t3's server reaches a
 * conversation.
 */
import {
  EnvironmentAuthorizationError,
  EnvironmentId,
  ForwardCompatibleArray,
  IsoDateTime,
  WsThreadRpcGroup,
} from "@consola/conversation";
import { AttachmentUploadRpcGroup } from "@consola/conversation/attachmentUpload";
import { ServerProvider } from "@consola/harness-core";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

/** t3's `WS_METHODS` for the two methods below. */
export const HOST_WS_METHODS = {
  serverProbe: "server.probe",
  subscribeServerConfig: "subscribeServerConfig",
} as const;

/** What a host says about itself: t3's `ExecutionEnvironmentDescriptor`, as far as it is read. */
export const HostEnvironmentDescriptor = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  serverVersion: Schema.optionalKey(Schema.String),
  orchestrationProtocolVersion: Schema.optionalKey(Schema.Int),
});
export type HostEnvironmentDescriptor = typeof HostEnvironmentDescriptor.Type;

/** A host's config: t3's `ServerConfig`, as far as a conversation reads it. */
export const HostConfig = Schema.Struct({
  environment: HostEnvironmentDescriptor,
  /** The folder the host's session works in. */
  cwd: Schema.String,
  providers: ForwardCompatibleArray(ServerProvider),
  /** The host's clock when it built the config; only a subscription's first snapshot is fresh. */
  serverTime: Schema.optionalKey(IsoDateTime),
});
export type HostConfig = typeof HostConfig.Type;

const HostConfigSnapshotEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("snapshot"),
  config: HostConfig,
});

const HostConfigProviderStatusesEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("providerStatuses"),
  payload: Schema.Struct({ providers: ForwardCompatibleArray(ServerProvider) }),
});

/**
 * t3's other config events, which a conversation does not read: only their kind is decoded, so a
 * host that sends one keeps the session up. An event of a kind t3 does not have fails to decode,
 * as it does in t3's client, and ends the session for its reconnect to settle.
 */
const HostConfigIgnoredEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literals([
    "keybindingsUpdated",
    "providerStatusDeltas",
    "settingsUpdated",
    "environmentThemesUpdated",
    "usageLimitSourcesUpdated",
    "hostPressureUpdated",
  ]),
});

/** t3's `ServerConfigStreamEvent`, as far as a conversation reads it. */
export const HostConfigStreamEvent = Schema.Union([
  HostConfigSnapshotEvent,
  HostConfigProviderStatusesEvent,
  HostConfigIgnoredEvent,
]);
export type HostConfigStreamEvent = typeof HostConfigStreamEvent.Type;

/** t3's `server.probe`: the session's liveness check, answered with the host's clock. */
export const WsServerProbeRpc = Rpc.make(HOST_WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ serverTime: Schema.optionalKey(IsoDateTime) }),
  error: EnvironmentAuthorizationError,
});

/**
 * t3's `subscribeServerConfig`. The client asks for on-demand workspace snapshots, as t3's
 * session does, and reads the first `snapshot` as the session's readiness.
 */
export const WsSubscribeServerConfigRpc = Rpc.make(HOST_WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
  }),
  success: HostConfigStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

/**
 * Every method the client calls: the thread's, the session's two, and an attachment's upload
 * (`@consola/conversation/attachmentUpload`, Consola's own: a host without it refuses it).
 */
export const ConversationRpcGroup = WsThreadRpcGroup.add(
  WsServerProbeRpc,
  WsSubscribeServerConfigRpc,
).merge(AttachmentUploadRpcGroup);

/** t3's `AuthWebSocketTicketUse`: the socket's ticket is asked for the RPC socket. */
export type AuthWebSocketTicketUse = "rpc" | "media";

/** t3's `AuthWebSocketTicketResult`: a ticket for one socket, and when it stops opening one. */
export const AuthWebSocketTicketResult = Schema.Struct({
  ticket: Schema.RedactedFromValue(Schema.NonEmptyString),
  expiresAt: Schema.DateTimeUtc,
});
export type AuthWebSocketTicketResult = typeof AuthWebSocketTicketResult.Type;

/** t3's `EnvironmentAuthInvalidError` body: why a host refused the pass a ticket was asked with. */
export const EnvironmentAuthInvalidBody = Schema.TaggedStruct("EnvironmentAuthInvalidError", {
  code: Schema.Literal("auth_invalid"),
  reason: Schema.Literals(["missing_credential", "invalid_credential"]),
});
export type EnvironmentAuthInvalidBody = typeof EnvironmentAuthInvalidBody.Type;
