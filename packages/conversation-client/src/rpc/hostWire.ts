/**
 * What the client says to a host beside the thread's own methods (`@consola/conversation`'s
 * `WsThreadRpcGroup`): the two methods a session needs to start and stay up, the two the
 * composer's menus read (CON-262: the session folder's slash commands and skills, and its files),
 * and the ticket a pass opens the socket with.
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
  ProviderInstanceId,
  WsThreadRpcGroup,
} from '@consola/conversation';
import { AttachmentReadRpcGroup } from '@consola/conversation/attachmentRead';
import { AttachmentUploadRpcGroup } from '@consola/conversation/attachmentUpload';
import { RunningRpcGroup } from '@consola/conversation/running';
import { SideChatsRpcGroup } from '@consola/conversation/sideChats';
import { TurnItemImageRpcGroup } from '@consola/conversation/turnItemImage';
import { WorktreesRpcGroup } from '@consola/conversation/worktrees';
import { ProviderSetupError, ServerProvider } from '@consola/harness-core';
import * as Schema from 'effect/Schema';
import * as Rpc from 'effect/rpc/Rpc';

/** t3's `WS_METHODS` for the methods below. */
export const HOST_WS_METHODS = {
  serverProbe: 'server.probe',
  subscribeServerConfig: 'subscribeServerConfig',
  serverRefreshProviders: 'server.refreshProviders',
  projectsSearchEntries: 'projects.searchEntries',
} as const;

/**
 * What a host offers beyond the thread: t3's `ExecutionEnvironmentCapabilities`, as far as a
 * conversation reads them. `freshContext`: a message sent with `freshContext: true` starts a new
 * provider session in the same thread (the composer's `/clear`). `sideChats`: the host forks the
 * session's thread into side chats and serves them (`/side` and `/btw`, CON-262).
 * `subagentThreads`: the host lets the threads of the session's subagents be followed and read, not
 * written. `commandOutputStreaming`: the host streams a command's output
 * (`subscribeCommandOutput`). `worktrees`: the host makes a worktree for the session's thread when
 * its first message asks for one, and serves the setup's progress and actions
 * (`@consola/conversation/worktrees`; the desktop's machine host, started with a worktrees folder).
 * An older host says none of them.
 */
export const HostEnvironmentCapabilities = Schema.Struct({
  freshContext: Schema.optionalKey(Schema.Boolean),
  sideChats: Schema.optionalKey(Schema.Boolean),
  subagentThreads: Schema.optionalKey(Schema.Boolean),
  commandOutputStreaming: Schema.optionalKey(Schema.Boolean),
  worktrees: Schema.optionalKey(Schema.Boolean),
});
export type HostEnvironmentCapabilities = typeof HostEnvironmentCapabilities.Type;

/** What a host says about itself: t3's `ExecutionEnvironmentDescriptor`, as far as it is read. */
export const HostEnvironmentDescriptor = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  serverVersion: Schema.optionalKey(Schema.String),
  orchestrationProtocolVersion: Schema.optionalKey(Schema.Int),
  capabilities: Schema.optionalKey(HostEnvironmentCapabilities),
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
  type: Schema.Literal('snapshot'),
  config: HostConfig,
});

const HostConfigProviderStatusesEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal('providerStatuses'),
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
    'keybindingsUpdated',
    'providerStatusDeltas',
    'settingsUpdated',
    'environmentThemesUpdated',
    'usageLimitSourcesUpdated',
    'hostPressureUpdated',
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
 * t3's `server.refreshProviders`, as far as the composer asks it: one scan of the session's folder
 * on the thread's own instance (`fresh` after `/reload-skills`), answered with that folder's
 * snapshot alone (`workspaceSnapshotsOnDemand`). The host refuses another instance or folder.
 */
export const WsServerRefreshProvidersRpc = Rpc.make(HOST_WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    instanceId: Schema.optional(ProviderInstanceId),
    cwd: Schema.optional(Schema.String),
    fresh: Schema.optional(Schema.Boolean),
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({ providers: ForwardCompatibleArray(ServerProvider) }),
  error: Schema.Union([EnvironmentAuthorizationError, ProviderSetupError]),
});

/** t3's `PROJECT_SEARCH_ENTRIES_MAX_LIMIT` and its query's bound. */
export const PROJECT_SEARCH_ENTRIES_MAX_LIMIT = 200;
export const PROJECT_SEARCH_ENTRIES_QUERY_MAX_LENGTH = 256;

/** A file or folder of the session's folder, as t3's `ProjectEntry` names it (relative path). */
export const HostProjectEntry = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literals(['file', 'directory']),
  ignored: Schema.optional(Schema.Boolean),
});
export type HostProjectEntry = typeof HostProjectEntry.Type;

/** t3's `ProjectSearchEntriesError`, as far as a conversation reads it: its words. */
export class ProjectSearchEntriesError extends Schema.TaggedError<ProjectSearchEntriesError>()(
  'ProjectSearchEntriesError',
  {
    cwd: Schema.optional(Schema.String),
    failure: Schema.optional(Schema.String),
    detail: Schema.optional(Schema.String),
    message: Schema.String,
  },
) {}

/**
 * t3's `projects.searchEntries`: the files and folders of the session's own folder whose paths
 * match a query, ranked by t3's workspace index. The host refuses any other folder.
 */
export const WsProjectsSearchEntriesRpc = Rpc.make(HOST_WS_METHODS.projectsSearchEntries, {
  payload: Schema.Struct({
    cwd: Schema.String,
    query: Schema.String.check(Schema.isMaxLength(PROJECT_SEARCH_ENTRIES_QUERY_MAX_LENGTH)),
    limit: Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(PROJECT_SEARCH_ENTRIES_MAX_LIMIT),
    ),
  }),
  success: Schema.Struct({ entries: Schema.Array(HostProjectEntry), truncated: Schema.Boolean }),
  error: Schema.Union([ProjectSearchEntriesError, EnvironmentAuthorizationError]),
});

/**
 * Every method the client calls: the thread's, the session's two, the composer's two, an
 * attachment's upload (`@consola/conversation/attachmentUpload`), an attached image's read
 * (`@consola/conversation/attachmentRead`), an item's images
 * (`@consola/conversation/turnItemImage`), the session's side chats
 * (`@consola/conversation/sideChats`), what its agent has running
 * (`@consola/conversation/running`) and a worktree's setup (`@consola/conversation/worktrees`),
 * the last six Consola's own: a host without one refuses it.
 */
export const ConversationRpcGroup = WsThreadRpcGroup.add(
  WsServerProbeRpc,
  WsSubscribeServerConfigRpc,
  WsServerRefreshProvidersRpc,
  WsProjectsSearchEntriesRpc,
)
  .merge(AttachmentUploadRpcGroup)
  .merge(AttachmentReadRpcGroup)
  .merge(TurnItemImageRpcGroup)
  .merge(SideChatsRpcGroup)
  .merge(RunningRpcGroup)
  .merge(WorktreesRpcGroup);

/** t3's `AuthWebSocketTicketUse`: the socket's ticket is asked for the RPC socket. */
export type AuthWebSocketTicketUse = 'rpc' | 'media';

/** t3's `AuthWebSocketTicketResult`: a ticket for one socket, and when it stops opening one. */
export const AuthWebSocketTicketResult = Schema.Struct({
  ticket: Schema.RedactedFromValue(Schema.NonEmptyString),
  expiresAt: Schema.DateTimeUtc,
});
export type AuthWebSocketTicketResult = typeof AuthWebSocketTicketResult.Type;

/** t3's `EnvironmentAuthInvalidError` body: why a host refused the pass a ticket was asked with. */
export const EnvironmentAuthInvalidBody = Schema.TaggedStruct('EnvironmentAuthInvalidError', {
  code: Schema.Literal('auth_invalid'),
  reason: Schema.Literals(['missing_credential', 'invalid_credential']),
});
export type EnvironmentAuthInvalidBody = typeof EnvironmentAuthInvalidBody.Type;
