// @effect-diagnostics nodeBuiltinImport:off - The host listens with Node's HTTP server.
import { createServer } from 'node:http';
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer';
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
  ProjectSearchEntriesError,
  serverProviderDeltas,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  WS_METHODS,
  WsRpcGroup,
} from '@consola/orchestration/serverWire.ts';
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  MCP_APPS_WS_METHODS,
  McpAppRequestError,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetThreadProjectionError,
  RpcScopeAuthorization,
  ThreadId,
} from '@consola/conversation';
import type {
  ExecutionEnvironmentDescriptor,
  ServerAuthDescriptor,
  ServerConfig,
  ServerConfigStreamEvent,
} from '@consola/orchestration/serverWire.ts';
import { ProviderSetupError } from '@consola/harness-core';
import type { ServerProvider } from '@consola/harness-core';
import type {
  OrchestrationV2Command,
  OrchestrationV2SubscribeThreadInput,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  ProviderInstanceId,
} from '@consola/conversation';
import {
  ATTACHMENT_READ_WS_METHODS,
  AttachmentReadError,
  AttachmentReadRpcGroup,
} from '@consola/conversation/attachmentRead';
import {
  ATTACHMENT_UPLOAD_WS_METHODS,
  AttachmentUploadError,
  AttachmentUploadRpcGroup,
} from '@consola/conversation/attachmentUpload';
import { dedupeSnapshotBodies } from '@consola/conversation/orchestrationV2DedupedBodies';
import {
  RUNNING_WS_METHODS,
  RunningRpcGroup,
  RunningStopError,
} from '@consola/conversation/running';
import { SIDE_CHATS_WS_METHODS, SideChatsRpcGroup } from '@consola/conversation/sideChats';
import { WORKTREES_WS_METHODS, WorktreesRpcGroup } from '@consola/conversation/worktrees';
import {
  SOCKET_FRAME_PARTS_QUERY_PARAM,
  splitLargeSocketFrames,
} from '@consola/conversation/socketFrameParts';
import {
  TURN_ITEM_IMAGE_WS_METHODS,
  TurnItemImageError,
  TurnItemImageRpcGroup,
} from '@consola/conversation/turnItemImage';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as DateTime from 'effect/DateTime';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import type * as Types from 'effect/Types';
import * as HttpMiddleware from 'effect/http/HttpMiddleware';
import * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import * as UrlParams from 'effect/http/UrlParams';
import { RpcGroup, RpcSchema, RpcSerialization, RpcServer } from 'effect/rpc';
import type * as Rpc from 'effect/rpc/Rpc';
import * as Socket from 'effect/socket/Socket';
import {
  coalesceLiveUpdatedEvents,
  coalesceThreadLiveStream,
} from '@consola/orchestration/orchestration-v2/ThreadLiveEventCoalescer.ts';
import { withCreationProvenance } from '@consola/orchestration/orchestration-v2/ThreadManagementService.ts';
import { userFacingDispatchErrorMessage } from '@consola/orchestration/orchestration-v2/UserFacingErrors.ts';
import {
  decideThreadResume,
  THREAD_RESUME_MAX_REPLAY_EVENTS,
  threadReplayEncodedBytes,
} from '@consola/orchestration/orchestration-v2/ThreadStream.ts';
import {
  makeLiveBodyDeduper,
  projectThreadProjectionForWire,
  threadStreamEventItem,
} from '@consola/orchestration/orchestration-v2/WireProjection.ts';
import { rpcInitialItems } from '@consola/orchestration/rpcInitialItems.ts';
import { redactServerSettingsForClient } from '@consola/orchestration/serverSettings.ts';
import { providerSecretFieldsOf } from '@consola/orchestration/provider/ProviderSettingsCatalog.ts';
import { sentImageOf } from '../core/attachmentRead.ts';
import { hostRefusalWords } from '../core/commandPolicy.ts';
import { HOST_SETTINGS_FORMS } from '../runtime/drivers.ts';
import type { SettingsClient } from '@consola/orchestration/serverSettings.ts';
import { withSocketHeartbeat } from '@consola/orchestration/socketHeartbeat.ts';
import { withOutputWindow } from '@consola/orchestration/terminal/OutputProtocol.ts';
import type * as ProviderRegistry from '@consola/orchestration/provider/ProviderRegistry.ts';
import type { WorkspaceEntriesError } from '@consola/orchestration/workspace/WorkspaceEntries.ts';
import { commandOutputRefused, readableThread } from '../runtime/threadRuntime.ts';
import type { ReadableThread, ThreadHandle, ThreadItems } from '../runtime/threadRuntime.ts';
import { serveHostHttp } from './hostHttp.ts';
import type { HostHttp } from './hostHttp.ts';
import { prepareSocketPath, sealSocket } from './socketPath.ts';

/**
 * The methods of t3's `WsRpcGroup` this host serves; it answers every other with
 * `NotOfferedByHost`. The list is what `@consola/conversation-client` calls (the client
 * `@consola/conversation-ui` draws over, in the cloud web app and the desktop):
 *
 * - `orchestration.subscribeThread`, `orchestration.dispatchCommand`: the thread and its
 *   commands (`decideCommand` over the program's list) (conversation-client `state/thread.ts`,
 *   `operations/commands.ts`), and the same for each of the session's side chats (CON-262,
 *   `ThreadHandle.sideChats`: a thread t3 forked from the session's as a side chat, read from the
 *   record), with `thread.fork` to start one from the session's thread alone and `thread.delete`
 *   to remove an unused one (conversation-client `operations/sideChat.ts`). The threads of the
 *   session's subagents (`ThreadHandle.subagents`, read from the record too) and an agent run's
 *   dispatched agents' threads are read, never written.
 * - `subscribeServerConfig`: the client's session (`rpc/session.ts`) subscribes as it connects
 *   and is ready only once its first snapshot arrives; it carries the host's provider list.
 * - `server.probe`: the session's liveness check (`rpc/session.ts`).
 * - `mcpApps.callTool`, `mcpApps.toolInfo`, `mcpApps.readResource`,
 *   `mcpApps.updateModelContext`: what an MCP app's frame asks of its server
 *   (conversation-client `state/mcpApps.ts`, which `@consola/conversation-ui`'s frame runs
 *   through the app that holds the connection), for an app drawn in the session's own thread,
 *   answered by the orchestration's `McpAppRequests` (`ThreadHandle.mcpApps`).
 * - `orchestration.getTurnItem`: one item, of the session's thread, its side chats or its
 *   subagents' threads, read whole on demand (`ThreadHandle.turnItem`): what the thread's
 *   projection leaves out, for a row the person opens (conversation-client
 *   `state/itemSource.ts`) and for an MCP app's frame, which hands the app the result its tool
 *   returned (`state/mcpApps.ts`).
 * - `orchestration.subscribeCommandOutput`: one command's output while a client shows its row open
 *   (`ThreadHandle.commandOutput`, conversation-client `state/itemSource.ts`): the bounded tail,
 *   what it prints as it runs, then its final output. The host refused it from CON-222 until the
 *   work log drew it.
 * - `turnItems.readImage`: Consola's own (`@consola/conversation/turnItemImage`): one image of one
 *   of the items of the same threads, a chunk at a time, which a view draws under the item's row
 *   (`ThreadHandle.turnItemImage`, conversation-client `state/itemSource.ts`). The client names an
 *   item, never a path.
 * - `attachments.upload`: Consola's own, beside t3's (`@consola/conversation/attachmentUpload`,
 *   CON-232): an attachment's chunks, which conversation-client sends before the message that
 *   names it (`operations/commands.ts`), stored for the thread (`ThreadHandle.attachments`).
 * - `attachments.read`: Consola's own (`@consola/conversation/attachmentRead`): the bytes of an
 *   image a message of the session's thread, or of one of its side chats, carries, which a view
 *   draws the message with (conversation-client `operations/attachmentRead.ts`).
 * - `server.refreshProviders`: the session folder's slash commands and skills, which the
 *   composer's `/` and `$` menus list (CON-262; conversation-client `state/composerCatalog.ts`).
 *   The host refused it from CON-222 until then. It refreshes the thread's own instance alone
 *   and scans the session's own folder alone: a folder's probe loads the instance's setting
 *   sources, so another instance's (on the machine host `harness-<id>` beside a no's
 *   `nofolder-<id>`) would load what the person's no kept out.
 * - `projects.searchEntries`: the files and folders of the session's own folder, which the
 *   composer's `@` menu lists (CON-262; conversation-client `state/composerCatalog.ts`), over t3's
 *   workspace index (`ThreadServerView.searchEntries`). Any other folder is refused.
 * - `sideChats.subscribe`: Consola's own (`@consola/conversation/sideChats`, CON-262): the
 *   session's side chats, then the list again each time it changes (conversation-client
 *   `state/sideChats.ts`), which a client finds them by: t3's client read them from its shell,
 *   which the host no longer serves (CON-222). A session that offers none lists none.
 * - `running.subscribeServers`, `running.stopServer`, `running.stopCommand`: Consola's own
 *   (`@consola/conversation/running`): the local servers the session's agent has open, then the
 *   list again each time it changes, and the stop of one of them, or of one command the agent left
 *   running (`ThreadHandle.running`; conversation-client `state/running.ts`). Only the machine
 *   host lists or stops any. Nothing of another session is listed, or stopped.
 * - `worktrees.subscribeSetup`, `worktrees.setupAction`: Consola's own
 *   (`@consola/conversation/worktrees`): the preparation of the worktree the session's first
 *   message asked for, as its stages go, and the setup card's actions (conversation-client
 *   `state/worktreeSetup.ts`, `operations/worktreeSetup.ts`), for the session's own thread alone
 *   (`ThreadHandle.worktrees`). A session whose program makes no worktrees refuses both, as it
 *   refuses a method it does not serve.
 *
 * t3's client called one more, which the host served until no client called it (42.55, CON-223,
 * removed it) and refuses like any other since (CON-222): `orchestration.subscribeShell` (the
 * thread list's shell).
 */
export const SERVED_METHODS = [
  ORCHESTRATION_V2_WS_METHODS.subscribeThread,
  ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
  WS_METHODS.subscribeServerConfig,
  WS_METHODS.serverProbe,
  ORCHESTRATION_V2_WS_METHODS.getTurnItem,
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  MCP_APPS_WS_METHODS.mcpAppsCallTool,
  MCP_APPS_WS_METHODS.mcpAppsToolInfo,
  MCP_APPS_WS_METHODS.mcpAppsReadResource,
  MCP_APPS_WS_METHODS.mcpAppsUpdateModelContext,
  ATTACHMENT_UPLOAD_WS_METHODS.upload,
  ATTACHMENT_READ_WS_METHODS.read,
  TURN_ITEM_IMAGE_WS_METHODS.read,
  WS_METHODS.serverRefreshProviders,
  WS_METHODS.projectsSearchEntries,
  SIDE_CHATS_WS_METHODS.subscribe,
  RUNNING_WS_METHODS.subscribeServers,
  RUNNING_WS_METHODS.stopServer,
  RUNNING_WS_METHODS.stopCommand,
  WORKTREES_WS_METHODS.subscribeSetup,
  WORKTREES_WS_METHODS.setupAction,
] as const;

/** What the worktree setup's methods say of a thread that is not the session's own. */
export const SETUP_OF_ITS_OWN_THREAD =
  'This host serves the worktree setup of its session’s own thread alone.';

/** `NotOfferedByHost`'s name, which is what a client sees of it (below). */
export const NOT_OFFERED_BY_HOST = 'NotOfferedByHost';

/**
 * A `WsRpcGroup` method this host does not serve. Every method declares t3's own failures and
 * t3's unchanged client decodes only those, so this travels as the request's defect: the client
 * receives a defect named `NotOfferedByHost` whose message names the method, and the socket keeps
 * serving (`disableFatalDefects`).
 */
export class NotOfferedByHost extends Schema.TaggedError<NotOfferedByHost>()(NOT_OFFERED_BY_HOST, {
  method: Schema.String,
}) {
  override get message(): string {
    return `This host does not offer ${this.method}.`;
  }
}

/** The host could not listen at the address it was given. */
export class HostListenError extends Schema.TaggedError<HostListenError>()('HostListenError', {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return 'The host could not listen at its address.';
  }
}

/** A listening host: its port, and how many clients it serves now. */
export interface HostListening {
  /** The port it listens on; `0` for a host on a Unix socket (`HostAddress`). */
  readonly port: number;
  /** The RPC connections open now: each socket `HostAccess` let in, until it closes. */
  readonly connectedClients: () => number;
}

/** Whether a socket may open (`HostAccess.admitSocket`), and until when. */
export type SocketAdmission =
  | {
      readonly admitted: true;
      /** The session the socket is served: one per connection, which the program chooses. */
      readonly session: ServedSession;
      /**
       * When the socket is closed (`4401`), in epoch seconds, and the reason it is closed with:
       * the end of the credential that let it in. `null` keeps it open until it closes.
       */
      readonly until: { readonly atSeconds: number; readonly reason: string } | null;
      /**
       * When the session it is served ends before the host does (the machine host's, closed by
       * its client or stopped): an effect that completes then, and the socket is closed with
       * `4401` and `reason`. `null` for a session that lasts as long as its host.
       */
      readonly sessionEnd: { readonly ended: Effect.Effect<void>; readonly reason: string } | null;
    }
  | {
      readonly admitted: false;
      /** Why: the socket is upgraded and closed with `4401` and this reason. */
      readonly reason: string;
    };

/**
 * Who the host lets in, which its program decides (the session host's: a pass, then a one-time
 * ticket for the socket, `session/adapters/sessionServer.ts`). The core serves t3's calls with it
 * and keeps no credential of its own.
 */
export interface HostAccess {
  /** t3's auth descriptor, which a client reads in the config. */
  readonly auth: ServerAuthDescriptor;
  /** Verifies the bearer credential of t3's calls before the socket (`hostHttp.ts`). */
  readonly verify: HostHttp['verify'];
  /** A ticket for the socket, for a credential just verified (`hostHttp.ts`). */
  readonly issueTicket: HostHttp['issueTicket'];
  /** Whether the socket a request opens may open, by its URL (where t3's client puts a ticket). */
  readonly admitSocket: (url: URL) => Effect.Effect<SocketAdmission>;
  /**
   * The query parameters a credential may travel in, which the server redacts wherever it shows a
   * URL (`hostRedactedUrlParams`).
   */
  readonly redactedUrlParams: readonly string[];
  /**
   * The program's own routes, answered before the core's, before anything else is looked at;
   * `null` for a path that is none of them.
   */
  readonly route?: (
    url: URL,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    HttpServerRequest.HttpServerRequest
  > | null;
}

/**
 * Where a host listens: a port on an address (`0` asks for an ephemeral port, which `listenHost`
 * answers; the caller chooses the address, and this server adds no default), or a Unix socket
 * only this user may open (`socketPath.ts`: mode `0600`, in a folder of mode `0700`).
 */
export type HostAddress =
  | { readonly port: number; readonly host: string }
  | { readonly socketPath: string };

/**
 * A session a connection is served: its thread's id (its environment's too), the host as a t3
 * environment (`hostEnvironment`), and its thread.
 */
export interface ServedSession {
  readonly sessionId: string;
  readonly environment: ExecutionEnvironmentDescriptor;
  readonly runtime: ThreadHandle;
}

export interface HostServerOptions {
  readonly address: HostAddress;
  /** Who it lets in, and which session each socket is served (`HostAccess`). */
  readonly access: HostAccess;
  /**
   * The session t3's calls before the socket serve (`hostHttp.ts`: the descriptor, which anyone
   * who reaches the host reads, and a ticket), or `null` for a host that serves none of them:
   * each is then the `404` of an unknown path.
   */
  readonly httpSession: ServedSession | null;
  /**
   * The largest frame a client may send, in bytes: `ws` closes a socket that sends a larger one
   * (`1009`) before buffering past it. Absent, `ws`'s own default (100 MiB).
   */
  readonly incomingFrameMaxBytes?: number;
}

/** The path t3's client connects to (`connection/resolver.ts`, t3's `ws.ts` route). */
const WS_PATH = '/ws';
/**
 * The query parameters Effect redacts wherever it shows a URL the server is handling (a request's
 * inspection, a logger's or a tracer's URL): Effect's own list, which a custom list replaces, and
 * the ones a credential may travel in (`HostAccess.redactedUrlParams`).
 */
export const hostRedactedUrlParams = (
  credentialParams: readonly string[],
): ReadonlyArray<string | RegExp> => [
  ...UrlParams.CurrentRedactedNames.defaultValue(),
  ...credentialParams,
];
/**
 * t3's `WS_RPC_SERVER_OPTIONS`, as its `ws.ts` set it: a defect ends its request only, not every
 * request on the socket.
 */
const WS_RPC_SERVER_OPTIONS = { disableTracing: true, disableFatalDefects: true } as const;
/** t3's `PROVIDER_STATUS_DEBOUNCE_MS` (its `ws.ts`): changes that arrive together are sent once. */
const PROVIDER_STATUS_DEBOUNCE = Duration.millis(200);
/** How long a refused socket is given to answer its close frame. */
const CLOSE_HANDSHAKE_TIMEOUT = Duration.seconds(5);

/**
 * The host's own version, which its descriptor names as the server's (`serverVersion`):
 * `packages/host/package.json` `version` (`rpcServer.test.ts` checks they agree). It was t3's
 * server version until 42.51; the orchestration still keeps t3's as its own, which t3's model
 * manifest rates harnesses by (`packages/orchestration/AGENTS.md`).
 */
export const HOST_VERSION = '0.0.0';

/** The registered harnesses' secret settings fields, which a client is shown redacted. */
const HOST_SECRET_FIELDS = providerSecretFieldsOf(HOST_SETTINGS_FORMS);

/** t3's `WsRpcGroup`, with Consola's own methods beside it. */
const HostRpcGroup = WsRpcGroup.merge(AttachmentUploadRpcGroup)
  .merge(AttachmentReadRpcGroup)
  .merge(TurnItemImageRpcGroup)
  .merge(SideChatsRpcGroup)
  .merge(RunningRpcGroup)
  .merge(WorktreesRpcGroup);

type WsRpc = RpcGroup.Rpcs<typeof HostRpcGroup>;
type ServedMethod = (typeof SERVED_METHODS)[number];
type ServedRpc = Extract<WsRpc, { readonly _tag: ServedMethod }>;
type OtherRpc = Exclude<WsRpc, ServedRpc>;

const servedMethods: ReadonlySet<string> = new Set(SERVED_METHODS);
const isServed = (rpc: WsRpc): rpc is ServedRpc => servedMethods.has(rpc._tag);
const isOther = (rpc: WsRpc): rpc is OtherRpc => !isServed(rpc);
const wsRpcs = Array.from(HostRpcGroup.requests.values());
// Two groups, as t3's `ws.ts` splits its own: typing every handler against every RPC at once
// costs the type checker handlers × RPCs. The refusals are one handler each for some 250
// methods, typed against no method (a refusal reads no payload and answers nothing).
const ServedRpcGroup = RpcGroup.make(...wsRpcs.filter(isServed));
const otherRpcs = wsRpcs.filter(isOther);
const OtherRpcGroup = RpcGroup.make(...otherRpcs) as unknown as RpcGroup.RpcGroup<Rpc.Any>;

/** A handler for a method this host does not serve: a stream or a single answer, as declared. */
const notOffered = (rpc: WsRpc) => {
  const refusal = new NotOfferedByHost({ method: rpc._tag });
  return RpcSchema.isStreamSchema(rpc.successSchema)
    ? () => Stream.die(refusal)
    : () => Effect.die(refusal);
};

/** The client's settings capabilities, read from its socket's URL as t3's `ws.ts` read them. */
const readSettingsClient = (url: URL): SettingsClient => {
  const capabilities = url.searchParams.get(CLIENT_CAPABILITIES_QUERY_PARAM)?.split(',') ?? [];
  return {
    secretReferences: capabilities.includes(SETTINGS_SECRET_REFERENCES_CAPABILITY),
    httpUsageLimitSources: capabilities.includes(HTTP_USAGE_LIMIT_SOURCES_CAPABILITY),
  };
};

const platformOs = (): ExecutionEnvironmentDescriptor['platform']['os'] => {
  switch (process.platform) {
    case 'darwin':
      return 'darwin';
    case 'linux':
      return 'linux';
    case 'win32':
      return 'windows';
    default:
      return 'unknown';
  }
};

const platformArch = (): ExecutionEnvironmentDescriptor['platform']['arch'] =>
  process.arch === 'arm64' || process.arch === 'x64' ? process.arch : 'other';

/**
 * What the descriptor says for `serverVersion` on a host that names none: t3's schema needs a
 * value, and t3's client reads it only to show it and to tell one host's builds apart (whether it
 * can talk to a host is the orchestration protocol's to say).
 */
export const GENERIC_SERVER_VERSION = 'unknown';

/**
 * The host as a t3 environment: one per session, so the session id is its environment id (the
 * id a client checks the config against). It advertises no optional capability but the one every
 * protocol-2 server sends, `freshContext` (a message sent with `freshContext: true` starts a
 * new provider session in the same thread, which the composer's `/clear` arms: CON-262),
 * `commandOutputStreaming` (`orchestration.subscribeCommandOutput`) and, where the session offers
 * them, `sideChats` (`/side` and `/btw`: `ThreadHandle.sideChats`), `subagentThreads` (its
 * subagents' threads may be followed and read: `ThreadHandle.subagents`) and `worktrees` (a
 * worktree its first message may ask for: `ThreadHandle.worktrees`): what it does not serve, a
 * client does not offer.
 *
 * Anyone who reaches the port reads it, before any credential (`/.well-known/consola/environment`), so
 * a host that does not name its machine (the session host bound past loopback: a sandbox's, its
 * port public) names no operating system, architecture or version to scan for: `unknown`, `other`
 * and `GENERIC_SERVER_VERSION`. One that does names its own. The config a client it let in reads
 * carries the same environment.
 */
export const hostEnvironment = (options: {
  readonly sessionId: string;
  /** Whether it names this machine's platform and the host's version (on loopback, say). */
  readonly namesMachine: boolean;
  /** Whether the session offers side chats (`ThreadHandle.sideChats`): `/side` and `/btw`. */
  readonly sideChats: boolean;
  /** Whether the session's subagents' threads may be read (`ThreadHandle.subagents`). */
  readonly subagentThreads: boolean;
  /** Whether the session makes a worktree its first message asks for (`ThreadHandle.worktrees`). */
  readonly worktrees?: boolean;
}): ExecutionEnvironmentDescriptor => {
  const named = options.namesMachine;
  const capabilities: Types.Mutable<ExecutionEnvironmentDescriptor['capabilities']> = {
    repositoryIdentity: false,
    inlineMessageContext: true,
    freshContext: true,
    commandOutputStreaming: true,
  };
  if (options.sideChats) capabilities.sideChats = true;
  if (options.subagentThreads) capabilities.subagentThreads = true;
  if (options.worktrees === true) capabilities.worktrees = true;
  return {
    environmentId: EnvironmentId.make(options.sessionId),
    label: 'Consola host',
    platform: named ? { os: platformOs(), arch: platformArch() } : { os: 'unknown', arch: 'other' },
    serverVersion: named ? HOST_VERSION : GENERIC_SERVER_VERSION,
    orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
    capabilities,
  };
};

/**
 * Providers without their workspace snapshots, for a client that asks for them on demand (t3's
 * `ws.ts` `withoutWorkspaceSnapshots`, less its on-demand machine-catalog branches): such a
 * client asks for the session folder's with `server.refreshProviders`.
 */
const withoutWorkspaceSnapshots = (providers: readonly ServerProvider[]): ServerProvider[] =>
  providers.map(({ workspaceSnapshots: _workspaceSnapshots, ...provider }) => provider);

/**
 * Provider changes as deltas from the list this client last received, as t3's `ws.ts` sends them
 * (`withProviderStatusDeltas`).
 */
export const withProviderStatusDeltas =
  (sent: readonly ServerProvider[]) =>
  <E, R>(updates: Stream.Stream<ServerConfigStreamEvent, E, R>) =>
    updates.pipe(
      Stream.mapAccum(
        () => sent,
        (
          previous,
          event,
        ): readonly [readonly ServerProvider[], readonly ServerConfigStreamEvent[]] => {
          if (event.type === 'snapshot') return [event.config.providers, [event]];
          if (event.type !== 'providerStatuses') return [previous, [event]];
          const { providers } = event.payload;
          return [
            providers,
            [
              {
                version: 1,
                type: 'providerStatusDeltas',
                payload: { providers: serverProviderDeltas(previous, providers) },
              },
            ],
          ];
        },
      ),
    );

type StreamItem = OrchestrationV2ThreadStreamItem;

/** t3's failure kinds for a workspace search that could not run, by the orchestration's error. */
const SEARCH_FAILURES = {
  WorkspaceEntriesReadDirectoryError: 'directory_list_failed',
  WorkspaceRootNotExistsError: 'workspace_root_not_found',
  WorkspaceRootCreateFailedError: 'workspace_root_create_failed',
  WorkspaceRootStatFailedError: 'workspace_root_stat_failed',
  WorkspaceRootNotDirectoryError: 'workspace_root_not_directory',
  WorkspaceSearchIndexCreateFailed: 'search_index_create_failed',
  WorkspaceSearchIndexScanTimedOut: 'search_index_scan_timed_out',
  WorkspaceSearchIndexSearchFailed: 'search_index_search_failed',
} as const satisfies Record<WorkspaceEntriesError['_tag'], ProjectSearchEntriesError['failure']>;

/** What `projects.searchEntries` says of a folder that is not the session's. */
export const SEARCHES_ONLY_ITS_FOLDER = 'This host searches only its session’s folder.';

/** What a stop says on a host that does not list what its agent has running. */
const notStoppedHere = new RunningStopError({
  reason: 'unsupported',
  message: 'This host stops nothing its agent has running.',
});

/** What `server.refreshProviders` says of a folder that is not the session's. */
export const SCANS_ONLY_ITS_FOLDER = 'This host scans only its session’s folder.';

/**
 * t3's `server.refreshProviders` flags that act past one folder's snapshot: a model rediscovery, the
 * model manifest, usage limits, secret references (the host keeps none), the machine catalogs and a
 * reply with no providers. No client of the host's sends them (the composer asks only for its
 * folder's snapshot, `fresh` after `/reload-skills`), so each is refused rather than run on every
 * instance a composition holds.
 */
export const REFUSED_REFRESH_FLAGS = [
  'refreshModels',
  'modelCatalogOnly',
  'limitsOnly',
  'reloadSecrets',
  'usageLimitsCommand',
  'providerCatalogsOnDemand',
  'omitProviders',
  'machineCatalog',
] as const;

/** What a client may ask `server.refreshProviders` (t3's payload, as far as the host reads it). */
export type RefreshProvidersInput = {
  readonly instanceId?: ProviderInstanceId | undefined;
  readonly cwd?: string | undefined;
  readonly fresh?: boolean | undefined;
  readonly workspaceSnapshotsOnDemand?: boolean | undefined;
} & { readonly [Flag in (typeof REFUSED_REFRESH_FLAGS)[number]]?: boolean | undefined };

/**
 * What `server.refreshProviders` may reach of a session: its thread's own instance, its folder, and
 * the registry's scan of one folder on one instance. Nothing else of the registry is handed in, so
 * no refresh can fall back to one that acts on every instance a composition holds.
 */
export interface RefreshedSession {
  readonly instanceId: ProviderInstanceId;
  readonly cwd: string;
  readonly refreshWorkspaceSnapshot: ProviderRegistry.ProviderRegistry['Service']['refreshWorkspaceSnapshot'];
}

/**
 * The composer's folder snapshot (t3's `ws.ts` handler, cut down to the one refresh a client of
 * the host makes): the slash commands and skills of the session's own folder, scanned on the
 * thread's own instance. An instance or folder left out is the session's; any other is refused,
 * as is every flag of `REFUSED_REFRESH_FLAGS`. A folder's probe loads the instance's setting
 * sources, so another instance's (on the machine host, `harness-<id>` beside a no's
 * `nofolder-<id>`) would load the folder's settings, and run the commands they name. The answer
 * names the session's instance alone; with `workspaceSnapshotsOnDemand`, only its folder's
 * snapshot, as t3 answers it (the config stream carries the rest).
 */
export const refreshSessionProviders = Effect.fn('host.refreshSessionProviders')(function* (
  session: RefreshedSession,
  input: RefreshProvidersInput,
) {
  const instanceId = input.instanceId ?? session.instanceId;
  const refused = (detail: string) =>
    new ProviderSetupError({ instanceId, operation: 'refresh', detail });
  if (instanceId !== session.instanceId) {
    return yield* refused(
      `This session runs on ${session.instanceId}; it refreshes no other instance.`,
    );
  }
  const cwd = input.cwd ?? session.cwd;
  if (cwd !== session.cwd) return yield* refused(SCANS_ONLY_ITS_FOLDER);
  const flags = REFUSED_REFRESH_FLAGS.filter((flag) => input[flag] === true);
  if (flags.length > 0) {
    return yield* refused(
      `This host refreshes only its session’s folder, not ${flags.join(', ')}.`,
    );
  }
  const providers = (yield* session.refreshWorkspaceSnapshot({
    instanceId,
    cwd,
    fresh: input.fresh === true,
  })).filter((provider) => provider.instanceId === instanceId);
  if (input.workspaceSnapshotsOnDemand !== true) return { providers };
  return {
    providers: providers.map((provider) => ({
      ...provider,
      models: [],
      slashCommands: [],
      skills: [],
      workspaceSnapshots: (provider.workspaceSnapshots ?? []).filter(
        (snapshot) => snapshot.cwd === cwd,
      ),
    })),
  };
});

/** One connection's handlers: the served methods for its session's thread, and the refusals. */
const layerHandlers = (
  session: ServedSession,
  auth: ServerAuthDescriptor,
  settingsClient: SettingsClient,
) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const { runtime, sessionId, environment } = session;
      const threadId = ThreadId.make(sessionId);
      const { server } = runtime;

      const loadServerConfig = Effect.fn('host.loadServerConfig')(function* (
        workspaceSnapshotsOnDemand: boolean,
      ) {
        const providers = yield* server.providers.getProviders;
        const settings = redactServerSettingsForClient(
          yield* server.settings,
          settingsClient,
          HOST_SECRET_FIELDS,
        );
        const config: ServerConfig = {
          environment,
          auth,
          cwd: server.cwd,
          keybindingsConfigPath: server.keybindingsConfigPath,
          keybindings: [],
          issues: [],
          providers: workspaceSnapshotsOnDemand ? withoutWorkspaceSnapshots(providers) : providers,
          availableEditors: [],
          observability: {
            logsDirectoryPath: server.logsDir,
            localTracingEnabled: false,
            otlpTracesEnabled: false,
            otlpMetricsEnabled: false,
            otlpLogsEnabled: false,
          },
          settings,
          threadResumeCompletionMarker: true,
          // t3's field, kept as t3's server sets it. conversation-client does not read it: it
          // opens a thread over the socket alone, every time (a snapshot first, then, after a
          // reconnect, a resume from the last sequence it holds: `state/thread.ts`), and t3's
          // client, which read a cold thread's bounded snapshot over HTTP on a later open, left in
          // 42.55, so the host serves that route no more (CON-222). The host's snapshot is the
          // whole thread anyway: a window with no older history to page.
          threadSnapshotPagination: true,
          serverTime: DateTime.formatIso(yield* DateTime.now),
        };
        return config;
      });

      const projectionError = (message: string, cause?: unknown) =>
        new OrchestrationV2GetThreadProjectionError({
          threadId,
          message,
          ...(cause === undefined ? {} : { cause }),
        });

      // The threads a client may read beside the session's own: its side chats and its subagents'.
      const readableThreads = [runtime.sideChats, runtime.subagents].filter(
        (threads) => threads !== null,
      );

      // The thread a client may read by id: the session's, an agent run's dispatched agent's
      // (read-only), one of the session's side chats, or a subagent's (read-only), each of the last
      // two read from the record now.
      const servedThread = Effect.fn('host.servedThread')(function* (id: ThreadId) {
        const own = readableThread(runtime, sessionId, id);
        if (own !== undefined) return own;
        for (const threads of readableThreads) {
          const readable = yield* threads
            .readable(id)
            .pipe(Effect.orElseSucceed((): ReadableThread | undefined => undefined));
          if (readable !== undefined) return readable;
        }
        return undefined;
      });

      // The reads of a thread's items a client may make: the session's own thread's, or those of
      // one of the same threads, but not of an agent run's dispatched agent's.
      const itemsOf = Effect.fn('host.itemsOf')(function* (id: ThreadId) {
        if (id === threadId) return runtime;
        for (const threads of readableThreads) {
          const items = yield* threads
            .items(id)
            .pipe(Effect.orElseSucceed((): ThreadItems | undefined => undefined));
          if (items !== undefined) return items;
        }
        return undefined;
      });

      // The thread an MCP app's request or an upload may reach: the session's own, or one of its
      // side chats (whose MCP apps a side chat's provider sessions ran). Never a subagent's, which
      // is only read.
      const ownOrSideChat = (id: ThreadId) =>
        id === threadId
          ? Effect.succeed(true)
          : runtime.sideChats === null
            ? Effect.succeed(false)
            : runtime.sideChats.has(id).pipe(Effect.orElseSucceed(() => false));

      // t3's `ws.ts` `subscribeOrchestrationV2Thread`, over the session's handle (or another thread
      // it may read: `servedThread`): a snapshot and the live events after its sequence, or a
      // replay of what followed a client's cursor.
      const subscribeThread = (input: OrchestrationV2SubscribeThreadInput) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const thread = yield* servedThread(input.threadId);
            if (thread === undefined) {
              return Stream.fail(
                new OrchestrationV2GetThreadProjectionError({
                  threadId: input.threadId,
                  message: `This host serves one thread, not ${input.threadId}.`,
                }),
              );
            }
            const threadId = input.threadId;
            const dedupeBodies = input.acceptDedupedBodies === true;
            // Replay, snapshot and live tail share one deduper: it must see every record sent.
            const withLiveDedupe = <E>(stream: Stream.Stream<StreamItem, E>) =>
              dedupeBodies
                ? Stream.suspend(() => Stream.map(stream, makeLiveBodyDeduper()))
                : stream;
            const eventStreamFrom = (afterSequence: number) =>
              thread.events(afterSequence).pipe(
                Stream.map(threadStreamEventItem),
                coalesceThreadLiveStream,
                Stream.mapError((cause) =>
                  projectionError(
                    `Failed while streaming orchestration V2 thread ${threadId}`,
                    cause,
                  ),
                ),
              );
            const completionMarker: Stream.Stream<StreamItem> =
              input.requestCompletionMarker === true
                ? Stream.make({ kind: 'synchronized' as const })
                : Stream.empty;

            // Always the full projection: the host serves no history pages, so it never answers
            // with t3's bounded window (`acceptBoundedSnapshot` is an offer, not a demand).
            const snapshotThenLive = () => {
              // Read together: `snapshotSequence()` is the last event `snapshot()` holds, so the
              // live events after it continue the snapshot with nothing missed or repeated.
              const snapshotSequence = thread.snapshotSequence();
              const projection = projectThreadProjectionForWire(thread.snapshot());
              const snapshot: StreamItem = {
                kind: 'snapshot',
                snapshotSequence,
                projection: dedupeBodies ? dedupeSnapshotBodies(projection) : projection,
              };
              return rpcInitialItems<StreamItem>([snapshot]).pipe(
                Stream.concat(completionMarker),
                Stream.concat(eventStreamFrom(snapshotSequence)),
                withLiveDedupe,
              );
            };

            if (input.afterSequence === undefined) return snapshotThenLive();
            const afterSequence = input.afterSequence;
            // The thread's high water is the last event its snapshot holds; a cursor past it (a
            // host restarted under the client) gets a snapshot, as in t3.
            const highWater = thread.snapshotSequence();
            if (afterSequence > highWater) return snapshotThenLive();
            const replayed =
              afterSequence === highWater
                ? []
                : Array.from(
                    yield* thread.events(afterSequence).pipe(
                      Stream.takeUntil((stored) => stored.sequence >= highWater),
                      Stream.take(THREAD_RESUME_MAX_REPLAY_EVENTS + 1),
                      Stream.map(threadStreamEventItem),
                      Stream.runCollect,
                      Effect.mapError((cause) =>
                        projectionError(
                          `Failed while replaying orchestration V2 thread ${threadId}`,
                          cause,
                        ),
                      ),
                    ),
                  );
            // A replay that recreates the thread is answered with its snapshot, as in t3.
            if (replayed.some((item) => item.event.type === 'thread.created')) {
              return snapshotThenLive();
            }
            // A deleted thread reads as gone: its replay starts at the deletion, as in t3.
            const deletion = replayed.findLastIndex((item) => item.event.type === 'thread.deleted');
            const replay = coalesceLiveUpdatedEvents(
              deletion === -1 ? replayed : replayed.slice(deletion),
            );
            const plan = decideThreadResume({
              afterSequence,
              highWater,
              replayEventCount: replay.length,
              replayEncodedBytes: threadReplayEncodedBytes(replay),
            });
            if (plan.mode === 'snapshot') return snapshotThenLive();
            return rpcInitialItems<StreamItem>(replay).pipe(
              Stream.concat(completionMarker),
              Stream.concat(eventStreamFrom(highWater)),
              withLiveDedupe,
            );
          }),
        );

      // t3's `ws.ts` stamps a client command as the person's before it dispatches it.
      const dispatchCommand = (command: OrchestrationV2Command) => {
        const refused = (message: string, cause?: unknown) =>
          new OrchestrationV2DispatchCommandError({
            commandId: command.commandId,
            commandType: command.type,
            message,
            ...(cause === undefined ? {} : { cause }),
          });
        // Which thread it may name (the session's, or one of its side chats) is the handle's.
        return runtime
          .dispatch(
            withCreationProvenance(command, {
              createdBy: 'user',
              creationSource: 'creationSource' in command ? command.creationSource : 'web',
            }),
          )
          .pipe(
            Effect.map(({ sequence }) => ({ sequence })),
            Effect.mapError((error) => {
              if (
                error._tag === 'NotOfferedError' ||
                error._tag === 'HostIdRefused' ||
                error._tag === 'ThreadNotServed' ||
                error._tag === 'SideChatRefused' ||
                error._tag === 'QueuedRunRefused' ||
                error._tag === 'NotTheTurnUnderWay' ||
                error._tag === 'TurnWaitsOnPerson' ||
                error._tag === 'RuntimeModeChangeRefused' ||
                error._tag === 'InstanceRefused' ||
                error._tag === 'WorkspaceStartRefused' ||
                error._tag === 'SessionClosed' ||
                error._tag === 'AttachmentRefused'
              ) {
                return refused(error.message);
              }
              // As t3's `ws.ts`: the orchestrator's refusal in t3's own words, in `message` and
              // `detail`, or its generic message when it has none; t3's words for the queue's
              // commands where they name what Consola does not offer (`hostRefusalWords`).
              const orchestrationWords = userFacingDispatchErrorMessage(error.cause);
              const detail =
                orchestrationWords === undefined ? undefined : hostRefusalWords(orchestrationWords);
              return new OrchestrationV2DispatchCommandError({
                commandId: command.commandId,
                commandType: command.type,
                message: detail ?? 'Failed to dispatch orchestration V2 command',
                ...(detail === undefined ? {} : { detail }),
                cause: error.cause,
              });
            }),
          );
      };

      // An MCP app's requests, for an app drawn in the session's own thread: the orchestration
      // finds the app by its row, refuses a row that drew none, and reaches only the app's own
      // server, through the provider session that ran its tool. Subagents' threads and an agent
      // run's dispatched agents' are read-only, so their apps are not served; nor is a model
      // context kept for another thread than the session's.
      const ownApp = <A>(
        input: { readonly threadId: ThreadId; readonly conversationThreadId?: ThreadId },
        request: () => Effect.Effect<A, McpAppRequestError>,
      ): Effect.Effect<A, McpAppRequestError> =>
        Effect.flatMap(ownOrSideChat(input.threadId), (served) =>
          served &&
          (input.conversationThreadId === undefined ||
            input.conversationThreadId === input.threadId)
            ? request()
            : Effect.fail(
                new McpAppRequestError({ threadId: input.threadId, reason: 'not-an-app' }),
              ),
        );

      const served = ServedRpcGroup.of({
        // t3's `ws.ts` handler, for the session's own thread, its side chats and its subagents'
        // threads alone (`itemsOf`).
        [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: (input) =>
          Effect.flatMap(itemsOf(input.threadId), (items) =>
            items === undefined
              ? Effect.fail(
                  new OrchestrationV2GetThreadProjectionError({
                    threadId: input.threadId,
                    message: `This host serves one thread, not ${input.threadId}.`,
                  }),
                )
              : items.turnItem(input.itemId).pipe(
                  Effect.map((item) => ({ item })),
                  Effect.mapError((cause) =>
                    projectionError(`Failed to read item ${input.itemId}`, cause),
                  ),
                ),
          ),
        // t3's `ws.ts` handler, for the same threads alone.
        [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: ({
          threadId: asked,
          itemId,
          background,
        }) =>
          Stream.unwrap(
            Effect.map(itemsOf(asked), (items) =>
              items === undefined
                ? Stream.fail(commandOutputRefused(asked))
                : items.commandOutput(itemId, background),
            ),
          ),
        [MCP_APPS_WS_METHODS.mcpAppsCallTool]: (input) =>
          ownApp(input, () => runtime.mcpApps.callTool(input)),
        [MCP_APPS_WS_METHODS.mcpAppsToolInfo]: (input) =>
          ownApp(input, () => runtime.mcpApps.toolInfo(input)),
        [MCP_APPS_WS_METHODS.mcpAppsReadResource]: (input) =>
          ownApp(input, () => runtime.mcpApps.readResource(input)),
        [MCP_APPS_WS_METHODS.mcpAppsUpdateModelContext]: (input) =>
          ownApp(input, () => runtime.mcpApps.updateModelContext(input)),
        [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: subscribeThread,
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: dispatchCommand,
        // t3's `ws.ts` handler, for the session's own folder alone: the composer's `@` menu.
        [WS_METHODS.projectsSearchEntries]: (input) => {
          const asked = { cwd: input.cwd, queryLength: input.query.length, limit: input.limit };
          // The folder the conversation works in now: its thread's worktree, else the session's.
          const folder = runtime.snapshot().thread.worktreePath ?? server.cwd;
          if (input.cwd !== server.cwd && input.cwd !== folder) {
            // t3's error has no kind for a folder a host does not serve; its message says so.
            const refusal = {
              ...asked,
              failure: 'workspace_root_not_found' as const,
              message: SEARCHES_ONLY_ITS_FOLDER,
            };
            return Effect.fail(new ProjectSearchEntriesError(refusal));
          }
          return server.searchEntries({ ...input, cwd: folder }).pipe(
            Effect.mapError(
              (cause) =>
                new ProjectSearchEntriesError({
                  ...asked,
                  failure: SEARCH_FAILURES[cause._tag],
                  cause,
                }),
            ),
          );
        },
        // The session folder's slash commands and skills, on the thread's own instance alone
        // (`refreshSessionProviders`).
        [WS_METHODS.serverRefreshProviders]: (input) =>
          refreshSessionProviders(
            {
              instanceId: server.instanceId,
              cwd: server.cwd,
              refreshWorkspaceSnapshot: server.providers.refreshWorkspaceSnapshot,
            },
            input,
          ),
        // An attachment's chunks, for the session's own thread alone.
        // For the session's thread or one of its side chats: a message to a side chat names
        // what was uploaded for it.
        [ATTACHMENT_UPLOAD_WS_METHODS.upload]: (chunk) =>
          Effect.flatMap(ownOrSideChat(chunk.threadId), (served) =>
            served
              ? runtime.attachments.receive(chunk)
              : Effect.fail(
                  new AttachmentUploadError({
                    reason: 'not-this-thread',
                    message: `This host runs one thread, not ${chunk.threadId}.`,
                  }),
                ),
          ),
        // An image a message of the session's thread, or of one of its side chats, shows.
        [ATTACHMENT_READ_WS_METHODS.read]: (input) =>
          Effect.gen(function* () {
            const thread = yield* servedThread(input.threadId);
            const unreadable = () =>
              new AttachmentReadError({
                reason: 'failed',
                message: 'The host could not read the image.',
              });
            const imageIn = (shown: OrchestrationV2ThreadProjection) =>
              sentImageOf(shown.visibleTurnItems, input.attachmentId);
            // A client asks as soon as it hears of the message, which the snapshot may not hold yet.
            const image =
              thread === undefined
                ? undefined
                : (imageIn(thread.snapshot()) ??
                  imageIn(
                    yield* runtime.readNow(input.threadId).pipe(Effect.mapError(unreadable)),
                  ));
            const chunk =
              image === undefined
                ? null
                : yield* runtime
                    .storedImage(input.threadId, image, input.offset)
                    .pipe(Effect.mapError(unreadable));
            return (
              chunk ??
              (yield* new AttachmentReadError({
                reason: 'not-found',
                message: 'The conversation has no such image.',
              }))
            );
          }),
        // An image of an item of the same threads. Every reason there is none to show reads the
        // same, so the answer says nothing of another thread or of a file.
        [TURN_ITEM_IMAGE_WS_METHODS.read]: ({ threadId: asked, itemId, image, offset }) =>
          Effect.flatMap(itemsOf(asked), (items) =>
            items === undefined ? Effect.succeed(null) : items.turnItemImage(itemId, image, offset),
          ).pipe(
            Effect.mapError(
              () =>
                new TurnItemImageError({
                  reason: 'failed',
                  message: 'The host could not read the image.',
                }),
            ),
            Effect.filterOrFail(
              (chunk) => chunk !== null,
              () =>
                new TurnItemImageError({
                  reason: 'not-found',
                  message: 'The conversation has no such image.',
                }),
            ),
          ),
        // Consola's own: the session's side chats, then the list each time it changes; none for a
        // session that offers none.
        [SIDE_CHATS_WS_METHODS.subscribe]: () =>
          runtime.sideChats === null
            ? Stream.make({ sideChats: [] })
            : Stream.map(runtime.sideChats.changes, (sideChats) => ({ sideChats })),
        // Consola's own: the servers the session's agent has open; none where the host lists none.
        [RUNNING_WS_METHODS.subscribeServers]: () =>
          runtime.running === null
            ? Stream.make({ servers: [] })
            : Stream.map(runtime.running.servers, (servers) => ({ servers })),
        [RUNNING_WS_METHODS.stopServer]: (input) =>
          runtime.running?.stopServer(input) ?? Effect.fail(notStoppedHere),
        [RUNNING_WS_METHODS.stopCommand]: (input) =>
          runtime.running?.stopCommand(input) ?? Effect.fail(notStoppedHere),
        // Consola's own: the session's own thread's worktree setup, then each change; refused for
        // another thread, and as a method it does not serve where its program makes no worktrees.
        [WORKTREES_WS_METHODS.subscribeSetup]: (input) =>
          runtime.worktrees === null
            ? Stream.die(new NotOfferedByHost({ method: WORKTREES_WS_METHODS.subscribeSetup }))
            : input.threadId !== threadId
              ? Stream.fail(
                  new EnvironmentAuthorizationError({
                    message: SETUP_OF_ITS_OWN_THREAD,
                    requiredScope: AuthOrchestrationReadScope,
                  }),
                )
              : runtime.worktrees.setup,
        [WORKTREES_WS_METHODS.setupAction]: (input) =>
          runtime.worktrees === null
            ? Effect.die(new NotOfferedByHost({ method: WORKTREES_WS_METHODS.setupAction }))
            : input.threadId !== threadId
              ? Effect.fail(
                  new EnvironmentAuthorizationError({
                    message: SETUP_OF_ITS_OWN_THREAD,
                    requiredScope: AuthOrchestrationOperateScope,
                  }),
                )
              : runtime.worktrees.act(input.action),
        // t3's `ws.ts` handler: the server's time, for the client's clock.
        [WS_METHODS.serverProbe]: () =>
          Effect.map(DateTime.now, (now) => ({ serverTime: DateTime.formatIso(now) })),
        // t3's `ws.ts` handler, less what the host does not compose: keybindings, environment
        // themes, usage-limit sources, host pressure, network discovery and on-demand machine
        // catalogs.
        [WS_METHODS.subscribeServerConfig]: (input) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const workspaceSnapshotsOnDemand = input.workspaceSnapshotsOnDemand === true;
              // Subscribed before the snapshot is read, so no change in between is lost.
              const settingsChanges = yield* server.settingsChanges;
              const config = yield* loadServerConfig(workspaceSnapshotsOnDemand);
              const providerStatuses = Stream.concat(
                Stream.fromEffect(server.providers.getProviders),
                server.providers.streamChanges,
              ).pipe(
                Stream.map((providers) =>
                  workspaceSnapshotsOnDemand ? withoutWorkspaceSnapshots(providers) : providers,
                ),
                // Compared with the snapshot's list first, so only a change is sent.
                (updates) => Stream.concat(rpcInitialItems([config.providers]), updates),
                Stream.changesWith(
                  (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
                ),
                Stream.drop(1),
                Stream.map(
                  (providers): ServerConfigStreamEvent => ({
                    version: 1,
                    type: 'providerStatuses',
                    payload: { providers },
                  }),
                ),
                Stream.debounce(PROVIDER_STATUS_DEBOUNCE),
              );
              const settingsUpdates = settingsChanges.pipe(
                Stream.map(
                  (settings): ServerConfigStreamEvent => ({
                    version: 1,
                    type: 'settingsUpdated',
                    payload: {
                      settings: redactServerSettingsForClient(
                        settings,
                        settingsClient,
                        HOST_SECRET_FIELDS,
                      ),
                    },
                  }),
                ),
              );
              const updates = Stream.merge(providerStatuses, settingsUpdates);
              const snapshot: ServerConfigStreamEvent = { version: 1, type: 'snapshot', config };
              return Stream.concat(
                rpcInitialItems([snapshot]),
                input.providerStatusDeltas === true
                  ? updates.pipe(withProviderStatusDeltas(config.providers))
                  : updates,
              );
            }),
          ),
      });
      const refusals = Object.fromEntries(
        otherRpcs.map((rpc) => [rpc._tag, notOffered(rpc)]),
      ) as unknown as RpcGroup.HandlersFrom<Rpc.Any>;
      const refused = yield* OtherRpcGroup.toHandlers(refusals);
      return Context.merge(
        yield* ServedRpcGroup.toHandlers(served),
        refused as Context.Context<Rpc.ToHandler<OtherRpc>>,
      );
    }),
  );

/** The program's access already let the connection in: every method's scope check passes. */
const layerAuthorization = Layer.succeed(RpcScopeAuthorization)((effect) => effect);

/**
 * Whether the client speaks the orchestration protocol this server does, as t3's `ws.ts` asks
 * (`hasCompatibleOrchestrationProtocol`); a client that does not gets t3's `426` answer.
 */
const hasCompatibleOrchestrationProtocol = (url: URL) =>
  url.searchParams.get(ORCHESTRATION_PROTOCOL_QUERY_PARAM) ===
  String(ORCHESTRATION_PROTOCOL_VERSION);

/**
 * Refuses a connection: a WebSocket is upgraded and closed with `4401`, so a browser can read why
 * (it sees no HTTP status); anything else gets a `401`.
 */
const refuseConnection = Effect.fn('host.refuseConnection')(
  function* (reason: string) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const upgraded = yield* Effect.exit(request.upgrade);
    if (Exit.isFailure(upgraded)) return HttpServerResponse.empty({ status: 401 });
    const reader = yield* upgraded.value.reader;
    const writer = yield* upgraded.value.writer;
    yield* writer.write(new Socket.CloseEvent(4401, reason));
    // The close handshake ends when the client's close frame ends the reader.
    yield* Effect.forever(reader.pull).pipe(
      Effect.ignore,
      Effect.timeoutOption(CLOSE_HANDSHAKE_TIMEOUT),
    );
    return HttpServerResponse.empty();
  },
  Effect.catchCause(() => Effect.succeed(HttpServerResponse.empty())),
  Effect.scoped,
);

/**
 * One connection's RPC server, as t3's `ws.ts` runs one per socket. Its admission bounds it: at
 * its `until` (the end of the credential that let it in) the socket is closed with `4401` and
 * its reason, as a connection with that credential would be refused then, and so it is once its
 * `sessionEnd` completes (the session it is served ended); a socket that closes first cancels
 * both.
 */
const serveRpc = Effect.fn('host.serveRpc')(function* (
  auth: ServerAuthDescriptor,
  url: URL,
  admission: Extract<SocketAdmission, { admitted: true }>,
) {
  const { until, sessionEnd } = admission;
  const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
  yield* RpcServer.make(HostRpcGroup, WS_RPC_SERVER_OPTIONS).pipe(
    Effect.provideService(RpcServer.Protocol, withOutputWindow(protocol)),
    Effect.provide(
      Layer.merge(
        layerHandlers(admission.session, auth, readSettingsClient(url)),
        layerAuthorization,
      ),
    ),
    Effect.forkScoped,
  );
  // A client that asks for frame parts gets large frames split, and every socket carries t3's
  // heartbeat, as t3's server wraps them.
  const frameParts = url.searchParams.has(SOCKET_FRAME_PARTS_QUERY_PARAM);
  const request = yield* HttpServerRequest.HttpServerRequest;
  const upgraded = yield* Deferred.make<Socket.Socket>();
  // Closes the socket with `4401` once `after` completes, in a fiber forked in the connection's
  // scope, which closes when its socket does.
  const closeAfter = Effect.fn('host.closeSocketAfter')(function* (
    after: Effect.Effect<void>,
    reason: string,
  ) {
    const socket = yield* Deferred.await(upgraded);
    yield* after;
    const writer = yield* socket.writer;
    yield* writer.write(new Socket.CloseEvent(4401, reason));
  });
  if (until !== null) {
    const expiry = Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      yield* Effect.sleep(Duration.millis(Math.max(0, until.atSeconds * 1000 - nowMs)));
    });
    yield* closeAfter(expiry, until.reason).pipe(Effect.scoped, Effect.ignore, Effect.forkScoped);
  }
  if (sessionEnd !== null) {
    yield* closeAfter(sessionEnd.ended, sessionEnd.reason).pipe(
      Effect.scoped,
      Effect.ignore,
      Effect.forkScoped,
    );
  }
  return yield* httpEffect.pipe(
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      Object.create(request, {
        upgrade: {
          value: request.upgrade.pipe(
            Effect.map((socket) => (frameParts ? splitLargeSocketFrames(socket) : socket)),
            Effect.tap((socket) => Deferred.succeed(upgraded, socket)),
            Effect.map(withSocketHeartbeat),
          ),
        },
      }),
    ),
  );
}, Effect.provide(RpcSerialization.layerJson));

/**
 * Every request: the program's own routes first (`HostAccess.route`), then `GET /ws`, which
 * becomes an RPC connection once `HostAccess.admitSocket` lets it in, before anything else is
 * answered. The calls a client makes before the socket (the descriptor, and a ticket for its
 * credential) are `hostHttp.ts`'s, where the credential is verified; neither is ever logged.
 */
const app = Effect.fn('host.app')(function* (
  options: HostServerOptions,
  connections: { open: number },
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  // A request line no URL can be made of (`GET http://[ HTTP/1.1`) is the client's error.
  const url = URL.parse(request.url, 'http://consola-host.invalid');
  if (url === null) return HttpServerResponse.empty({ status: 400 });
  const { access } = options;
  const own = access.route?.(url) ?? null;
  if (own !== null) return yield* own;
  // Everything but the socket: t3's calls before it, and a CORS-readable `404` for the rest.
  if (url.pathname !== WS_PATH) {
    const served = options.httpSession;
    if (served === null) return HttpServerResponse.empty({ status: 404 });
    return yield* serveHostHttp(
      {
        environment: served.environment,
        verify: access.verify,
        issueTicket: access.issueTicket,
      },
      url,
    );
  }
  if (request.method !== 'GET') return HttpServerResponse.empty({ status: 404 });
  const admission = yield* access.admitSocket(url);
  if (!admission.admitted) return yield* refuseConnection(admission.reason);
  return yield* hasCompatibleOrchestrationProtocol(url)
    ? // A connection counts from the moment it is let in until its socket closes.
      Effect.acquireUseRelease(
        Effect.sync(() => {
          connections.open += 1;
        }),
        () => serveRpc(access.auth, url, admission),
        () =>
          Effect.sync(() => {
            connections.open -= 1;
          }),
      )
    : Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            code: 'orchestration_protocol_incompatible',
            message: `Update this client to one that supports orchestration protocol ${ORCHESTRATION_PROTOCOL_VERSION}.`,
            orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
          },
          { status: 426 },
        ),
      );
});

/**
 * Serves sessions' threads at `/ws` in the caller's scope, on a port or a Unix socket
 * (`HostAddress`), each socket the session `access` admits it to, and answers the port it listens
 * on (the one asked for, the ephemeral one `0` got, or `0` on a socket) and its count of
 * connected clients. Closing the scope stops the server and its connections (and removes its
 * socket). Fails with `HostListenError` when it cannot listen, a socket path that is not its own
 * included (`socketPath.ts`).
 */
export const listenHost = (
  options: HostServerOptions,
): Effect.Effect<HostListening, HostListenError, Scope.Scope> =>
  Effect.gen(function* () {
    const { address: at } = options;
    const socketPath = 'socketPath' in at ? at.socketPath : null;
    if (socketPath !== null) {
      yield* prepareSocketPath(socketPath).pipe(
        Effect.mapError((cause) => new HostListenError({ cause })),
      );
    }
    const server = yield* NodeHttpServer.make(() => createServer(), {
      ...('socketPath' in at ? { path: at.socketPath } : { port: at.port, host: at.host }),
      // The server makes its `ws` WebSocketServer at the first upgrade and closes it with the
      // scope; with client tracking (ws's default) that close waits for every socket to end,
      // and it runs before the server's own finalizer closes them, so closing a scope with a
      // connected client would hang. The server tracks its sockets itself (`upgradedWebSockets`).
      websocket: {
        clientTracking: false,
        ...(options.incomingFrameMaxBytes === undefined
          ? {}
          : { maxPayload: options.incomingFrameMaxBytes }),
      },
    }).pipe(Effect.mapError((cause) => new HostListenError({ cause })));
    // Bound in its `0700` folder, the socket is then made `0600` before a request is served.
    if (socketPath !== null) {
      yield* sealSocket(socketPath).pipe(
        Effect.mapError((cause) => new HostListenError({ cause })),
      );
    }
    const connections = { open: 0 };
    // No request span: one would record the request's URL, and a credential may travel in it (a
    // socket's ticket). Every request runs with the parameters a credential may travel in among
    // the redacted query parameters, so nothing that shows a URL shows one.
    yield* server.serve(app(options, connections)).pipe(
      Effect.provideService(HttpMiddleware.TracerDisabledWhen, () => true),
      Effect.provideService(
        UrlParams.CurrentRedactedNames,
        hostRedactedUrlParams(options.access.redactedUrlParams),
      ),
    );
    const address = server.address;
    const listening: HostListening = {
      port: address._tag === 'UnixPathAddress' ? 0 : address.port,
      connectedClients: () => connections.open,
    };
    return listening;
  });
