/**
 * Desktop main's part, for the tests: what main does for a window (42.37, CON-205), against a
 * replay host reached over loopback where main will reach the machine host over its Unix socket.
 * Each port it hands out is one end of a `MessageChannel` (Node's) whose other end it relays,
 * frame by frame and unchanged, to a host socket of its own: the host's `/ws` with a ticket for the
 * host's own pass (a `--dev` host takes no socket without one; the machine host will take main's
 * alone), the client's orchestration protocol and `frameParts=1`. It closes the port when the
 * host's socket closes, and the socket when the port closes.
 *
 * It writes down the commands dispatched and the thread subscriptions, by port, and it can drop a
 * port mid-turn: once the host took a command (`dropAtDispatchAnswer`), or whenever the test says
 * (`dropLatestPort`, after part of a turn has streamed).
 */
import { ORCHESTRATION_V2_WS_METHODS } from '@consola/conversation';
import { SOCKET_FRAME_PARTS_QUERY_PARAM } from '@consola/conversation/socketFrameParts';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';

import { resolveRemoteWebSocketConnectionUrl } from '../authorization/remote.ts';
import { appendOrchestrationProtocol } from '../connection/compatibility.ts';
import { mapRemoteEnvironmentError } from '../connection/errors.ts';
import type { PortProvider } from '../connection/messagePort.ts';
import { ConnectionTransientError } from '../connection/model.ts';
import type { ReplayHost } from './replayHost.ts';

/** A request the client sent on a port, as far as the test reads it. */
interface ClientRequest {
  readonly _tag: 'Request';
  readonly id: string;
  readonly tag: string;
  readonly payload?: { readonly commandId?: string; readonly afterSequence?: number };
}

const readJson = (frame: unknown): Record<string, unknown> | undefined => {
  if (typeof frame !== 'string') return undefined;
  try {
    const value: unknown = JSON.parse(frame);
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined; // a part of a long frame
  }
};

const asRequest = (frame: unknown): ClientRequest | undefined => {
  const message = readJson(frame);
  return message?._tag === 'Request' ? (message as unknown as ClientRequest) : undefined;
};

export interface PortRelay {
  /** The app's provider: a new port per attempt, relayed to a new socket of the host's. */
  readonly port: PortProvider;
  /** How many ports it handed out. */
  readonly portsOpened: () => number;
  /** The `commandId` of every command dispatched, on every port, in order. */
  readonly dispatched: Array<{ readonly port: number; readonly commandId: string | undefined }>;
  /** Every thread subscription, by port, with the sequence it resumes after. */
  readonly subscriptions: Array<{
    readonly port: number;
    readonly afterSequence: number | undefined;
  }>;
  /**
   * Drops the next port that dispatches a command, mid-turn: from the moment the command goes out
   * the relay holds back everything the host sends on it, and once the host answers the command
   * (it took it: its turn runs on) it closes the port and the host's socket, the answer unrelayed.
   * Resolves once the port is dropped.
   */
  readonly dropAtDispatchAnswer: () => Promise<void>;
  /** Closes the latest port and its host socket now, as main does when the host's socket drops. */
  readonly dropLatestPort: () => void;
}

export const makePortRelay = (host: ReplayHost): PortRelay => {
  let opened = 0;
  let armed: (() => void) | undefined;
  const closers: Array<() => void> = [];
  const dispatched: Array<{ port: number; commandId: string | undefined }> = [];
  const subscriptions: Array<{ port: number; afterSequence: number | undefined }> = [];

  const socketUrl = resolveRemoteWebSocketConnectionUrl({
    httpBaseUrl: host.httpBaseUrl,
    bearerToken: Redacted.make(host.pass),
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError(mapRemoteEnvironmentError),
    Effect.map((ticketed) => {
      const url = new URL(appendOrchestrationProtocol(ticketed));
      url.searchParams.set(SOCKET_FRAME_PARTS_QUERY_PARAM, '1');
      return url.toString();
    }),
  );

  const openSocket = (url: string) =>
    Effect.callback<WebSocket, ConnectionTransientError>((resume) => {
      const socket = new WebSocket(url);
      const onOpen = () => resume(Effect.succeed(socket));
      const onError = () =>
        resume(
          Effect.fail(
            new ConnectionTransientError({
              reason: 'network',
              detail: "The host's socket did not open.",
            }),
          ),
        );
      socket.addEventListener('open', onOpen, { once: true });
      socket.addEventListener('error', onError, { once: true });
      return Effect.sync(() => {
        socket.removeEventListener('open', onOpen);
        socket.removeEventListener('error', onError);
        socket.close();
      });
    });

  const port: PortProvider = Effect.gen(function* () {
    const socket = yield* openSocket(yield* socketUrl);
    opened += 1;
    const portNumber = opened;
    const channel = new MessageChannel();
    const relayed = channel.port2;
    // Set once this port dispatches a command while a drop is armed.
    let drop: { readonly requestId: string; readonly done: () => void } | undefined;
    const close = () => {
      relayed.close();
      socket.close();
    };
    closers.push(close);

    relayed.addEventListener('message', (event) => {
      const data = (event as MessageEvent).data as string;
      const request = asRequest(data);
      if (request?.tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
        dispatched.push({ port: portNumber, commandId: request.payload?.commandId });
        if (armed !== undefined && drop === undefined) {
          drop = { requestId: request.id, done: armed };
          armed = undefined;
        }
      }
      if (request?.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
        subscriptions.push({ port: portNumber, afterSequence: request.payload?.afterSequence });
      }
      socket.send(data);
    });
    relayed.addEventListener('close', () => socket.close());
    relayed.start();

    socket.addEventListener('message', (event: MessageEvent) => {
      const frame = event.data as string;
      if (drop === undefined) return relayed.postMessage(frame);
      const answer = readJson(frame);
      if (answer?._tag === 'Exit' && answer.requestId === drop.requestId) {
        close();
        drop.done();
      }
    });
    socket.addEventListener('close', () => relayed.close());

    return channel.port1;
  });

  return {
    port,
    portsOpened: () => opened,
    dispatched,
    subscriptions,
    dropAtDispatchAnswer: () =>
      new Promise<void>((resolve) => {
        armed = resolve;
      }),
    dropLatestPort: () => closers.at(-1)?.(),
  };
};
