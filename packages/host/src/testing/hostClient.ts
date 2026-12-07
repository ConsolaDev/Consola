// @effect-diagnostics nodeBuiltinImport:off - A ticket is asked for over node:http, which no test's fetch stub reaches.
import { request } from 'node:http';
import { WS_METHODS, WsRpcGroup } from '@consola/orchestration/serverWire.ts';
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from '@consola/conversation';
import type { ServerConfig } from '@consola/orchestration/serverWire.ts';
import { AttachmentReadRpcGroup } from '@consola/conversation/attachmentRead';
import { AttachmentUploadRpcGroup } from '@consola/conversation/attachmentUpload';
import { RunningRpcGroup } from '@consola/conversation/running';
import { SideChatsRpcGroup } from '@consola/conversation/sideChats';
import { WorktreesRpcGroup } from '@consola/conversation/worktrees';
import {
  joinSocketFrameParts,
  SOCKET_FRAME_PARTS_QUERY_PARAM,
} from '@consola/conversation/socketFrameParts';
import { TurnItemImageRpcGroup } from '@consola/conversation/turnItemImage';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import { RpcClient, RpcSerialization } from 'effect/rpc';
import * as Socket from 'effect/socket/Socket';
import NodeWebSocket from 'ws';

/**
 * The socket URL a client opens for a host on this machine, as `@consola/conversation-client`
 * opens it (`connection/host.ts`, `authorization/remote.ts`): `/ws`, the orchestration protocol, the frame-parts flag and,
 * when given, the socket ticket it was issued (`wsTicket`).
 */
export const hostSocketUrl = (port: number, ticket?: string): string => {
  const url = new URL(`ws://127.0.0.1:${port}/ws`);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  url.searchParams.set(SOCKET_FRAME_PARTS_QUERY_PARAM, '1');
  if (ticket !== undefined) url.searchParams.set('wsTicket', ticket);
  return url.toString();
};

/** What a host on this machine answered a ticket request: its status and body. */
export type TicketAnswer = { readonly status: number; readonly body: string };

/**
 * Asks a host on this machine for a socket ticket as a client asks for one:
 * `POST /api/auth/websocket-ticket/rpc` with `Authorization: Bearer <pass>`.
 */
export const askHostTicket = (port: number, pass: string): Effect.Effect<TicketAnswer> =>
  Effect.callback<TicketAnswer>((resume) => {
    const asked = request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/auth/websocket-ticket/rpc',
        headers: { authorization: `Bearer ${pass}` },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () =>
          resume(Effect.succeed({ status: response.statusCode ?? 0, body })),
        );
      },
    );
    asked.on('error', (error) => resume(Effect.die(error)));
    asked.end();
  });

const decodeIssued = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ ticket: Schema.String })),
);

/** A socket ticket for `pass` from a host on this machine; dies when it issues none. */
export const issueHostTicket = (port: number, pass: string): Effect.Effect<string> =>
  askHostTicket(port, pass).pipe(
    Effect.flatMap(({ status, body }) =>
      status === 200
        ? decodeIssued(body).pipe(Effect.map(({ ticket }) => ticket))
        : Effect.die(new Error(`The host issued no ticket (${status}).`)),
    ),
    Effect.orDie,
  );

const makeWireClient = RpcClient.make(WsRpcGroup);

/** An RPC client of t3's server wire (`WsRpcGroup`, the group the host serves). */
export type WireClient = Effect.Success<typeof makeWireClient>;

/** A client connected to a host, and the first config snapshot it was sent. */
export type HostClient = {
  readonly client: WireClient;
  readonly initialConfig: ServerConfig;
};

/** The RPC protocol over a socket as `rpc/session.ts` opens one (JSON, frame parts joined, no retries). */
const layerProtocol = (url: string, webSockets: Layer.Layer<Socket.WebSocketConstructor>) => {
  const layerSocket = Layer.effect(
    Socket.Socket,
    Effect.map(Effect.service(Socket.Socket), joinSocketFrameParts),
  ).pipe(
    Layer.provide(Socket.layerWebSocket(url, { openTimeout: '15 seconds' })),
    Layer.provide(webSockets),
  );
  return Layer.effect(
    RpcClient.Protocol,
    RpcClient.makeProtocolSocket({
      pingTimeout: '15 seconds',
      retryTransientErrors: false,
      retryPolicy: Schedule.recurs(0),
    }),
  ).pipe(Layer.provide(Layer.mergeAll(layerSocket, RpcSerialization.layerJson)));
};

/**
 * A raw RPC client of the host's wire, connected as t3's client connected (the copy's
 * `client-runtime`, removed in 42.55): `RpcClient.make(WsRpcGroup)` over
 * the socket its session opened (JSON serialization, frame parts joined, no retries), and ready
 * once the config subscription's first snapshot arrives. It sends what a test gives it, with none
 * of `@consola/conversation-client`'s checks, so the host's own answers are what is tested.
 */
export const connectHostClient = Effect.fn('connectHostClient')(function* (
  url: string,
  webSockets: Layer.Layer<Socket.WebSocketConstructor> = Socket.layerWebSocketConstructorGlobal,
) {
  const context = yield* Layer.build(layerProtocol(url, webSockets));
  const client: WireClient = yield* makeWireClient.pipe(Effect.provideContext(context));
  // t3's client subscribed with on-demand workspace snapshots and waited for the first
  // `snapshot` before it counted as ready.
  const first = yield* client[WS_METHODS.subscribeServerConfig]({
    workspaceSnapshotsOnDemand: true,
  }).pipe(
    Stream.filter((event) => event.type === 'snapshot'),
    Stream.runHead,
  );
  if (Option.isNone(first) || first.value.type !== 'snapshot') {
    return yield* Effect.die(new Error('The host sent no config snapshot.'));
  }
  const connected: HostClient = { client, initialConfig: first.value.config };
  return connected;
});

/**
 * A client connected to a host on this machine with `pass`, as a client connects with a bearer
 * token: a ticket for the pass, then the socket that ticket opens.
 */
export const connectHost = (port: number, pass: string) =>
  issueHostTicket(port, pass).pipe(
    Effect.flatMap((ticket) => connectHostClient(hostSocketUrl(port, ticket))),
  );

/**
 * The machine host's socket URL for one of its sessions (`ws`'s `ws+unix:` form, which a browser's
 * WebSocket cannot open), as desktop main opens it (CON-205): t3's orchestration protocol, frame
 * parts, and the session.
 */
export const machineSocketUrl = (socketPath: string, sessionId: string): string => {
  const query = new URLSearchParams({
    [ORCHESTRATION_PROTOCOL_QUERY_PARAM]: String(ORCHESTRATION_PROTOCOL_VERSION),
    [SOCKET_FRAME_PARTS_QUERY_PARAM]: '1',
    session: sessionId,
  });
  return `ws+unix://${socketPath}:/ws?${query.toString()}`;
};

/** WebSockets made by `ws`, which opens a Unix socket's URL (`machineSocketUrl`). */
export const layerNodeWebSockets: Layer.Layer<Socket.WebSocketConstructor> = Layer.succeed(
  Socket.WebSocketConstructor,
  (url, options) =>
    new NodeWebSocket(
      url,
      typeof options === 'object' && !Array.isArray(options) ? undefined : options,
    ) as unknown as globalThis.WebSocket,
);

/** A client connected to one session of a machine host on its Unix socket. */
export const connectMachineSession = (socketPath: string, sessionId: string) =>
  connectHostClient(machineSocketUrl(socketPath, sessionId), layerNodeWebSockets);

/**
 * A raw client of the host's `attachments.upload` (`@consola/conversation/attachmentUpload`,
 * Consola's own beside t3's group), on a socket of its own: it sends what it is given, with none
 * of `@consola/conversation-client`'s checks, as a client that skips them would.
 */
export const connectAttachmentUploads = Effect.fn('connectAttachmentUploads')(function* (
  url: string,
  webSockets: Layer.Layer<Socket.WebSocketConstructor> = Socket.layerWebSocketConstructorGlobal,
) {
  const context = yield* Layer.build(layerProtocol(url, webSockets));
  return yield* RpcClient.make(AttachmentUploadRpcGroup).pipe(Effect.provideContext(context));
});

/** `connectAttachmentUploads` on one session of a machine host, over its Unix socket. */
export const connectMachineUploads = (socketPath: string, sessionId: string) =>
  connectAttachmentUploads(machineSocketUrl(socketPath, sessionId), layerNodeWebSockets);

/**
 * A raw client of the host's `attachments.read` (`@consola/conversation/attachmentRead`, Consola's
 * own beside t3's group) on one session of a machine host, on a socket of its own.
 */
export const connectMachineReads = Effect.fn('connectMachineReads')(function* (
  socketPath: string,
  sessionId: string,
) {
  const context = yield* Layer.build(
    layerProtocol(machineSocketUrl(socketPath, sessionId), layerNodeWebSockets),
  );
  return yield* RpcClient.make(AttachmentReadRpcGroup).pipe(Effect.provideContext(context));
});

/**
 * A raw client of the host's `sideChats.subscribe` (`@consola/conversation/sideChats`, Consola's
 * own beside t3's group), on a socket of its own.
 */
export const connectSideChats = Effect.fn('connectSideChats')(function* (
  url: string,
  webSockets: Layer.Layer<Socket.WebSocketConstructor> = Socket.layerWebSocketConstructorGlobal,
) {
  const context = yield* Layer.build(layerProtocol(url, webSockets));
  return yield* RpcClient.make(SideChatsRpcGroup).pipe(Effect.provideContext(context));
});

/** `connectSideChats` on one session of a machine host, over its Unix socket. */
export const connectMachineSideChats = (socketPath: string, sessionId: string) =>
  connectSideChats(machineSocketUrl(socketPath, sessionId), layerNodeWebSockets);

/**
 * A raw client of the host's `turnItems.readImage` (`@consola/conversation/turnItemImage`,
 * Consola's own beside t3's group), on a socket of its own.
 */
export const connectItemImages = Effect.fn('connectItemImages')(function* (
  url: string,
  webSockets: Layer.Layer<Socket.WebSocketConstructor> = Socket.layerWebSocketConstructorGlobal,
) {
  const context = yield* Layer.build(layerProtocol(url, webSockets));
  return yield* RpcClient.make(TurnItemImageRpcGroup).pipe(Effect.provideContext(context));
});

/** `connectItemImages` on one session of a machine host, over its Unix socket. */
export const connectMachineItemImages = (socketPath: string, sessionId: string) =>
  connectItemImages(machineSocketUrl(socketPath, sessionId), layerNodeWebSockets);

/**
 * A raw client of the host's `running.` methods (`@consola/conversation/running`, Consola's own
 * beside t3's group) on one session of a machine host, on a socket of its own.
 */
export const connectMachineRunning = Effect.fn('connectMachineRunning')(function* (
  socketPath: string,
  sessionId: string,
) {
  const context = yield* Layer.build(
    layerProtocol(machineSocketUrl(socketPath, sessionId), layerNodeWebSockets),
  );
  return yield* RpcClient.make(RunningRpcGroup).pipe(Effect.provideContext(context));
});

/**
 * A raw client of the host's worktree setup (`@consola/conversation/worktrees`, Consola's own
 * beside t3's group: `worktrees.subscribeSetup`, `worktrees.setupAction`), on a socket of its own.
 */
export const connectWorktrees = Effect.fn('connectWorktrees')(function* (
  url: string,
  webSockets: Layer.Layer<Socket.WebSocketConstructor> = Socket.layerWebSocketConstructorGlobal,
) {
  const context = yield* Layer.build(layerProtocol(url, webSockets));
  return yield* RpcClient.make(WorktreesRpcGroup).pipe(Effect.provideContext(context));
});

/** `connectWorktrees` on one session of a machine host, over its Unix socket. */
export const connectMachineWorktrees = (socketPath: string, sessionId: string) =>
  connectWorktrees(machineSocketUrl(socketPath, sessionId), layerNodeWebSockets);
