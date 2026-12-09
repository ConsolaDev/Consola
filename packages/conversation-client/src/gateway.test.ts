// @effect-diagnostics nodeBuiltinImport:off - The test's host and gateway run on this machine, and it signs its passes with node:crypto keys.
/**
 * The client through the session gateway, as a page reaches a cloud session: the gateway's own
 * code (`apps/session-gateway`'s `startGateway`, its test API standing in for cloud-api's gateway
 * routes) in front of a replay host that takes passes signed by a key the test makes, as a cloud
 * session's host takes the cell's (`testing/replayHost.ts`). The client is handed the gateway's
 * address for the session, `http://<id>-<tag>.sessions.localhost:<port>` (browsers, and this
 * machine's resolver, send `*.localhost` to loopback), and a provider that signs a pass of a few
 * seconds each time it is asked, as cloud-web's asks cloud-api. Both the gateway and the host
 * check every pass. The client renews them, and one conversation stays open across the renewals.
 */
import { createHmac, generateKeyPairSync, hkdfSync } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';

import { EnvironmentId, MessageId, ThreadId } from '@consola/conversation';
import { signCellPass } from '@consola/host/src/testing/cellPass.ts';
import { loadReplay } from '@consola/host/src/testing/replay.ts';
import type { Log, LogFields } from '@consola/session-gateway/src/application/ports.ts';
import { startGateway } from '@consola/session-gateway/src/compose.ts';
import { loadConfig } from '@consola/session-gateway/src/config.ts';
import { GATEWAY_SECRET, startFakeApi } from '@consola/session-gateway/src/testing/fakeApi.ts';
import { describe, expect, it } from '@effect/vitest';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Option from 'effect/Option';
import * as Ref from 'effect/Ref';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Socket from 'effect/socket/Socket';

import * as Connectivity from './connection/connectivity.ts';
import * as HostConnection from './connection/host.ts';
import { HostConnectionTarget } from './connection/model.ts';
import type { SupervisorConnectionState } from './connection/model.ts';
import * as EnvironmentSupervisor from './connection/supervisor.ts';
import * as Wakeups from './connection/wakeups.ts';
import { startThreadTurn, uploadAttachment } from './operations/commands.ts';
import { followThread } from './state/thread.ts';
import type { ConversationThreadState } from './state/thread.ts';
import { imageToUpload, pngBytes } from './testing/attachments.ts';
import { ASSISTANT_TEXT, startReplayHost } from './testing/replayHost.ts';

const WAIT = Duration.seconds(90);
/** A pass's life here: renewed two seconds before it runs out (a quarter of it). */
const PASS_LIFETIME_SECONDS = 8;
/** How many renewals the conversation is followed across. */
const RENEWALS = 3;
/** How long each of the fixture's recorded frames waits before the host emits it. */
const REPLAY_PACE_MS = 1500;

/** A session's address tag as the API makes it (`apps/cloud-api`'s `gatewayAddresses`). */
const addressTag = (sessionId: string) => {
  const key = Buffer.from(
    hkdfSync('sha256', GATEWAY_SECRET, Buffer.alloc(0), 'consola session gateway address v1', 32),
  );
  return createHmac('sha256', key).update(sessionId).digest('hex').slice(0, 20);
};

/** Whether `*.localhost` reaches this machine; where it does not, the case cannot run. */
const LOCALHOST_RESOLVES = await lookup('probe.sessions.localhost').then(
  ({ address }) => address === '127.0.0.1' || address === '::1',
  () => false,
);
if (!LOCALHOST_RESOLVES) {
  process.stderr.write(
    'Skipped the conversation through the session gateway: *.localhost does not resolve to loopback here.\n',
  );
}

/** The gateway's settings, as its `.env` names them, for the test API and the cell's public key. */
const gatewayEnvironment = (apiUrl: string, publicKey: KeyObject) => ({
  GATEWAY_SECRET,
  API_URL: apiUrl,
  SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
  PASS_PUBLIC_KEY: JSON.stringify(publicKey.export({ format: 'jwk' })),
  PORT: '0',
});

/** The gateway and the host for `sessionId`, in the caller's scope, with the cell's key. */
const startCloudSession = Effect.fn('startCloudSession')(function* (sessionId: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keys = mkdtempSync(join(tmpdir(), 'consola-conversation-client-keys-'));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => rmSync(keys, { recursive: true, force: true })),
  );
  const passPublicKeyFile = join(keys, 'pass-public-key.pem');
  writeFileSync(passPublicKeyFile, publicKey.export({ type: 'spki', format: 'pem' }));

  const host = yield* startReplayHost(sessionId, { passPublicKeyFile, paceMs: REPLAY_PACE_MS });
  const api = yield* Effect.acquireRelease(
    Effect.promise(() => startFakeApi()),
    (started) => Effect.promise(() => started.stop()),
  );
  api.routes.set(sessionId, { hostUrl: host.httpBaseUrl, headers: {} });
  // Every line as the gateway handed it over, its fields and causes whole and never scrubbed,
  // so a pass it logged shows here even where the logger would have taken it out.
  const logged: string[] = [];
  const record = (message: string, fields?: LogFields) => {
    logged.push(`${message} ${inspect(fields ?? {}, { depth: 8 })}`);
  };
  const log: Log = { debug: record, info: record, warn: record, error: record, child: () => log };
  const gateway = yield* Effect.acquireRelease(
    Effect.promise(() =>
      startGateway(loadConfig(gatewayEnvironment(api.apiUrl, publicKey)), { log }),
    ),
    (started) => Effect.promise(() => started.close()),
  );
  return {
    host,
    api,
    logged,
    address: `http://${sessionId}-${addressTag(sessionId)}.sessions.localhost:${gateway.port}`,
    signPass: signCellPass(privateKey, sessionId, PASS_LIFETIME_SECONDS),
  };
});

const answered = (text: string | null) => text !== null && text.includes(ASSISTANT_TEXT);

describe.runIf(LOCALHOST_RESOLVES)('a conversation through the session gateway', () => {
  it.live(
    "uploads an attachment through the gateway with the session's pass, a chunk per frame",
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-gateway-attachments';
        const cloud = yield* startCloudSession(sessionId);
        const client = EnvironmentSupervisor.layer(
          new HostConnectionTarget({
            environmentId: EnvironmentId.make(sessionId),
            label: "Sprocket's cloud session",
          }),
        ).pipe(
          Layer.provide(
            HostConnection.layerWebSocket({
              httpBaseUrl: cloud.address,
              gateway: true,
              pass: cloud.signPass,
            }),
          ),
          Layer.provide(
            Layer.mergeAll(
              Connectivity.layerUnknown,
              Wakeups.layerNone,
              Socket.layerWebSocketConstructorGlobal,
              FetchHttpClient.layer,
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.filter((state) => state.phase === 'connected'),
            Stream.runHead,
          );
          // 2.5 MB, five chunks: more than the gateway lets one HTTP request carry (1 MiB).
          const reads: Array<readonly [number, number]> = [];
          const stored = yield* uploadAttachment(
            ThreadId.make(sessionId),
            imageToUpload(pngBytes(2_500_000), '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a', reads),
          );
          expect(stored).toMatchObject({ type: 'image', sizeBytes: 2_500_000 });
          expect(reads).toHaveLength(5);
          expect(cloud.logged.join('\n')).not.toMatch(/eyJ/);
        }).pipe(Effect.provide(client), Effect.timeout(WAIT));
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );

  it.live(
    "keeps one conversation open across its pass's renewals, nothing lost or repeated",
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-gateway';
        const cloud = yield* startCloudSession(sessionId);
        const { text, variant } = yield* loadReplay('simple');
        const issued = yield* Ref.make<string[]>([]);
        const pass = cloud.signPass.pipe(
          Effect.tap((signed) => Ref.update(issued, (passes) => [...passes, signed])),
        );
        const logs: string[] = [];
        const states: SupervisorConnectionState[] = [];
        const threadStates: ConversationThreadState[] = [];

        const client = EnvironmentSupervisor.layer(
          new HostConnectionTarget({
            environmentId: EnvironmentId.make(sessionId),
            label: "Sprocket's cloud session",
          }),
        ).pipe(
          Layer.provide(
            HostConnection.layerWebSocket({ httpBaseUrl: cloud.address, gateway: true, pass }),
          ),
          Layer.provide(
            Layer.mergeAll(
              Connectivity.layerUnknown,
              Wakeups.layerNone,
              Socket.layerWebSocketConstructorGlobal,
              FetchHttpClient.layer,
              Logger.layer([Logger.make(({ message }) => logs.push(String(message)))], {
                mergeWithExisting: false,
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const threadId = ThreadId.make(sessionId);
          const thread = yield* followThread(threadId);
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.runForEach((state) => Effect.sync(() => states.push(state))),
            Effect.forkScoped,
          );
          yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.runForEach((state) => Effect.sync(() => threadStates.push(state))),
            Effect.forkScoped,
          );
          const generation = (at: number) =>
            SubscriptionRef.changes(supervisor.state).pipe(
              Stream.filter((state) => state.phase === 'connected' && state.generation >= at),
              Stream.runHead,
            );

          // The first renewal, then the message. Its run streams for about nine seconds (six frames,
          // `REPLAY_PACE_MS` apart), and a renewal comes every six, so its socket is swapped
          // while the run is going.
          yield* generation(2);
          yield* thread.live;
          const sentOn = (yield* SubscriptionRef.get(supervisor.state)).generation;
          yield* startThreadTurn({
            threadId,
            message: {
              messageId: MessageId.make(`message:${sessionId}:1`),
              role: 'user',
              text,
              attachments: [],
            },
            modelSelection: variant.modelSelection,
            titleSeed: text,
          });
          const ended = yield* thread.projections.pipe(
            Stream.filter(
              (projection) =>
                projection.runs.some((run) => run.status === 'completed') &&
                projection.turnItems.some(
                  (item) => item.type === 'assistant_message' && answered(item.text),
                ),
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          // The run ended on a later socket than it started on, and the thread was reconnecting
          // while the run was still going.
          expect((yield* SubscriptionRef.get(supervisor.state)).generation).toBeGreaterThan(sentOn);
          expect(
            threadStates.some(
              (state) =>
                state.status === 'reconnecting' &&
                (state.stream.projection?.runs.some((run) => run.status !== 'completed') ?? false),
            ),
          ).toBe(true);

          // More renewals: each one a new socket, and the thread picks up where it was.
          yield* generation(RENEWALS + 1);
          const resumed = yield* SubscriptionRef.changes(thread.state).pipe(
            Stream.filter(
              (state) => state.status === 'live' && state.synchronizations >= RENEWALS + 1,
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          // Every item the run had when it ended is still there, in order, and none twice (the
          // run's checkpoint can come after its end).
          const items = resumed.stream.projection?.turnItems.map((item) => item.id) ?? [];
          const endedItems = ended.turnItems.map((item) => item.id);
          expect(items.slice(0, endedItems.length)).toEqual(endedItems);
          expect(new Set(items).size).toBe(items.length);
          expect(resumed.stream.projection?.runs.map((run) => run.status)).toEqual(['completed']);
          // The message was applied once, and so was the answer: one of each, its text once.
          expect(
            resumed.stream.projection?.turnItems.filter((item) => item.type === 'user_message'),
          ).toHaveLength(1);
          const answers = (resumed.stream.projection?.turnItems ?? []).flatMap((item) =>
            item.type === 'assistant_message' ? [item.text ?? ''] : [],
          );
          expect(answers).toHaveLength(1);
          expect(answers[0]?.split(ASSISTANT_TEXT)).toHaveLength(2);
        }).pipe(Effect.provide(client), Effect.timeout(WAIT));

        // Each socket was replaced before its pass ran out: no failure, no backoff, no refusal.
        expect(
          states.filter((state) => state.phase === 'blocked' || state.phase === 'backoff'),
        ).toEqual([]);
        expect(states.every((state) => state.lastFailure === null)).toBe(true);
        // One pass per socket, each asked for once.
        const passes = yield* Ref.get(issued);
        expect(passes.length).toBeGreaterThanOrEqual(RENEWALS + 1);
        expect(new Set(passes).size).toBe(passes.length);
        // Events arrived once and in order: the thread's sequence never went back, and each state's
        // items begin with the last one's, so none was dropped, moved or added twice.
        const sequences = threadStates.map((state) => state.stream.sequence);
        expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
        const itemLists = threadStates.flatMap((state) =>
          state.stream.projection === null || state.stream.projection === undefined
            ? []
            : [state.stream.projection.turnItems.map((item) => item.id)],
        );
        for (const [index, items] of itemLists.entries()) {
          const before = itemLists[index - 1] ?? [];
          expect(items.slice(0, before.length)).toEqual(before);
          expect(new Set(items).size).toBe(items.length);
        }
        // The gateway carried it all, and neither side wrote a pass down.
        expect(cloud.api.asked.routes).toContain(sessionId);
        const written = [...logs, ...cloud.logged].join('\n');
        for (const signed of passes) expect(written).not.toContain(signed.split('.')[2]);
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    120_000,
  );
});
