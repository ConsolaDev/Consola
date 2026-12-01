/**
 * The host's own answers, read with `hostWire.ts`'s schemas: a replay host (`consola-host session
 * --dev`, `src/testing/replayHost.ts`) is asked for its descriptor, a ticket with its pass and
 * with a wrong one, and, over a raw socket, its config and its probe, and every answer is decoded
 * with the shape the client reads it with. `hostWire.ts` declares t3's wire itself rather than
 * importing it from t3's contracts, so this is what keeps the two from drifting apart.
 */
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from '@consola/conversation';
import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';
import * as Schema from 'effect/Schema';

import { startReplayHost } from '../testing/replayHost.ts';
import {
  AuthWebSocketTicketResult,
  EnvironmentAuthInvalidBody,
  HOST_WS_METHODS,
  HostConfigStreamEvent,
  HostEnvironmentDescriptor,
  WsProjectsSearchEntriesRpc,
  WsServerProbeRpc,
  WsServerRefreshProvidersRpc,
} from './hostWire.ts';

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
// Each answer is read from its JSON, as the client's `HttpClient` and `RpcSerialization` read it.
const decodeDescriptor = Schema.decodeUnknownSync(Schema.toCodecJson(HostEnvironmentDescriptor));
const decodeTicket = Schema.decodeUnknownSync(Schema.toCodecJson(AuthWebSocketTicketResult));
const decodeRefusal = Schema.decodeUnknownSync(Schema.toCodecJson(EnvironmentAuthInvalidBody));
const decodeConfigEvent = Schema.decodeUnknownSync(Schema.toCodecJson(HostConfigStreamEvent));
const decodeProbe = Schema.decodeUnknownSync(Schema.toCodecJson(WsServerProbeRpc.successSchema));
const decodeRefreshed = Schema.decodeUnknownSync(
  Schema.toCodecJson(WsServerRefreshProvidersRpc.successSchema),
);
const decodeSearched = Schema.decodeUnknownSync(
  Schema.toCodecJson(WsProjectsSearchEntriesRpc.successSchema),
);
const decodeSearchRefusal = Schema.decodeUnknownSync(
  Schema.toCodecJson(WsProjectsSearchEntriesRpc.errorSchema),
);
/** The failure a refused request's exit carries, as Effect's RPC writes it. */
const failureOf = (exit: unknown): unknown =>
  (exit as { readonly cause?: ReadonlyArray<{ readonly error?: unknown }> }).cause?.[0]?.error;

interface RpcAnswer {
  readonly _tag: string;
  readonly requestId?: string;
  readonly values?: readonly unknown[];
  readonly exit?: { readonly _tag: string; readonly value?: unknown };
}

/**
 * A raw socket to the host, as RpcClient's JSON serialization speaks it: requests out, each
 * answer collected, until `until` holds. Plain promises, as a page's script would use the socket.
 */
function askOverSocket(
  socketUrl: string,
  requests: ReadonlyArray<{ readonly id: string; readonly tag: string; readonly payload: unknown }>,
  until: (answers: readonly RpcAnswer[]) => boolean,
): Promise<readonly RpcAnswer[]> {
  return new Promise((resolve, reject) => {
    const answers: RpcAnswer[] = [];
    const socket = new WebSocket(socketUrl);
    // @effect-diagnostics-next-line globalTimers:off - a page's socket script, with no Effect in it.
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(`No answer in time: ${JSON.stringify(answers)}`));
    }, 30_000);
    socket.addEventListener('open', () => {
      for (const request of requests) {
        socket.send(JSON.stringify({ _tag: 'Request', headers: [], ...request }));
      }
    });
    socket.addEventListener('message', (event) => {
      const answer = decodeJson(String(event.data)) as RpcAnswer;
      if (answer._tag === 'Ping') {
        socket.send(JSON.stringify({ _tag: 'Pong' }));
        return;
      }
      answers.push(answer);
      if (until(answers)) {
        clearTimeout(timer);
        socket.close();
        resolve(answers);
      }
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('The socket failed.'));
    });
  });
}

/** A request to the host's HTTP routes, its status and its JSON body. */
async function fetchJson(
  httpBaseUrl: string,
  path: string,
  init?: RequestInit,
): Promise<{ readonly status: number; readonly body: unknown }> {
  // @effect-diagnostics-next-line globalFetch:off - a page's request to the host, with no Effect in it.
  const response = await fetch(new URL(path, httpBaseUrl), init);
  return { status: response.status, body: await response.json() };
}

describe("the host's answers, read with hostWire's schemas", () => {
  it.live(
    'decode its descriptor, its ticket, its refusal of a wrong pass, its config and its probe',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-host-wire';
        const host = yield* startReplayHost(sessionId);
        const ask = (path: string, init?: RequestInit) =>
          Effect.promise(() => fetchJson(host.httpBaseUrl, path, init));

        // Its descriptor, asked with no pass.
        const descriptor = yield* ask('/.well-known/consola/environment');
        expect(descriptor.status).toBe(200);
        const read = decodeDescriptor(descriptor.body);
        expect(read.environmentId).toBe(sessionId);
        expect(read.orchestrationProtocolVersion ?? 1).toBe(ORCHESTRATION_PROTOCOL_VERSION);

        // A wrong pass: a 401 whose body is t3's refusal.
        const refused = yield* ask('/api/auth/websocket-ticket/rpc', {
          method: 'POST',
          headers: { authorization: 'Bearer not-the-pass' },
        });
        expect(refused.status).toBe(401);
        expect(decodeRefusal(refused.body)).toMatchObject({
          _tag: 'EnvironmentAuthInvalidError',
          code: 'auth_invalid',
        });

        // Its pass: a ticket for one socket.
        const issued = yield* ask('/api/auth/websocket-ticket/rpc', {
          method: 'POST',
          headers: { authorization: `Bearer ${host.pass}` },
        });
        expect(issued.status).toBe(200);
        const ticket = decodeTicket(issued.body);
        expect(Redacted.value(ticket.ticket).length).toBeGreaterThan(0);

        // Over the socket that ticket opens: its config subscription's first snapshot, and its
        // probe's answer.
        const socketUrl = new URL('/ws', host.httpBaseUrl.replace(/^http/, 'ws'));
        socketUrl.searchParams.set('wsTicket', Redacted.value(ticket.ticket));
        socketUrl.searchParams.set(
          ORCHESTRATION_PROTOCOL_QUERY_PARAM,
          String(ORCHESTRATION_PROTOCOL_VERSION),
        );
        const answers = yield* Effect.promise(() =>
          askOverSocket(
            socketUrl.toString(),
            [
              {
                id: '1',
                tag: HOST_WS_METHODS.subscribeServerConfig,
                payload: { workspaceSnapshotsOnDemand: true },
              },
              { id: '2', tag: HOST_WS_METHODS.serverProbe, payload: {} },
            ],
            (received) =>
              received.some((answer) => answer.requestId === '1' && answer._tag === 'Chunk') &&
              received.some((answer) => answer.requestId === '2' && answer._tag === 'Exit'),
          ),
        );

        const configChunk = answers.find(
          (answer) => answer.requestId === '1' && answer._tag === 'Chunk',
        );
        const [first, ...rest] = (configChunk?.values ?? []).map((value) =>
          decodeConfigEvent(value),
        );
        expect(first?.type).toBe('snapshot');
        if (first?.type === 'snapshot') {
          expect(first.config.environment.environmentId).toBe(sessionId);
          expect(first.config.providers.map((provider) => provider.driver)).toContain(
            'claudeAgent',
          );
        }
        for (const event of rest) expect(event.version).toBe(1);

        const probe = answers.find((answer) => answer.requestId === '2' && answer._tag === 'Exit');
        expect(probe?.exit?._tag).toBe('Success');
        expect(() => decodeProbe(probe?.exit?.value)).not.toThrow();

        // The composer's two (CON-262), on a socket of their own: its folder's snapshot, its files,
        // and another folder's search refused in words.
        const cwd = first?.type === 'snapshot' ? first.config.cwd : '';
        const again = yield* ask('/api/auth/websocket-ticket/rpc', {
          method: 'POST',
          headers: { authorization: `Bearer ${host.pass}` },
        });
        socketUrl.searchParams.set('wsTicket', Redacted.value(decodeTicket(again.body).ticket));
        const composer = yield* Effect.promise(() =>
          askOverSocket(
            socketUrl.toString(),
            [
              {
                id: '3',
                tag: HOST_WS_METHODS.serverRefreshProviders,
                payload: { cwd, workspaceSnapshotsOnDemand: true },
              },
              {
                id: '4',
                tag: HOST_WS_METHODS.projectsSearchEntries,
                payload: { cwd, query: '', limit: 80 },
              },
              {
                id: '5',
                tag: HOST_WS_METHODS.projectsSearchEntries,
                payload: { cwd: '/srv/sprocket/elsewhere', query: '', limit: 80 },
              },
            ],
            (received) =>
              ['3', '4', '5'].every((id) =>
                received.some((answer) => answer.requestId === id && answer._tag === 'Exit'),
              ),
          ),
        );
        const exitOf = (id: string) =>
          composer.find((answer) => answer.requestId === id && answer._tag === 'Exit')?.exit;
        expect(exitOf('3')?._tag).toBe('Success');
        const refreshed = decodeRefreshed(exitOf('3')?.value);
        expect(
          refreshed.providers.flatMap((provider) =>
            (provider.workspaceSnapshots ?? []).map((snapshot) => snapshot.cwd),
          ),
        ).toEqual([cwd]);
        expect(exitOf('4')?._tag).toBe('Success');
        expect(Array.isArray(decodeSearched(exitOf('4')?.value).entries)).toBe(true);
        expect(exitOf('5')?._tag).toBe('Failure');
        expect(decodeSearchRefusal(failureOf(exitOf('5')))).toMatchObject({
          _tag: 'ProjectSearchEntriesError',
          message: 'This host searches only its session’s folder.',
        });
      }).pipe(Effect.scoped),
    120_000,
  );
});
