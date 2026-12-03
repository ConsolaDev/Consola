/**
 * An opened row against a real session host: `@consola/host`'s replay session
 * (`testing/replayHost.ts`), reached as a page reaches one. A command's output is followed while it
 * runs and after, the item is read whole, and another thread's command is refused.
 */
import { EnvironmentId, MessageId, ThreadId, TurnItemId } from '@consola/conversation';
import { loadReplay } from '@consola/host/src/testing/replay.ts';
import { describe, expect, it } from '@effect/vitest';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Socket from 'effect/socket/Socket';

import * as Connectivity from './connection/connectivity.ts';
import * as HostConnection from './connection/host.ts';
import { HostConnectionTarget } from './connection/model.ts';
import * as EnvironmentSupervisor from './connection/supervisor.ts';
import * as Wakeups from './connection/wakeups.ts';
import { startThreadTurn } from './operations/commands.ts';
import { getInitialServerConfig } from './rpc/client.ts';
import { followCommandOutput, readTurnItem, readTurnItemImage } from './state/itemSource.ts';
import { followThread } from './state/thread.ts';
import { startReplayHost } from './testing/replayHost.ts';
import type { ReplayHost } from './testing/replayHost.ts';

const FIXTURE = 'command_output_streaming';
/** How long each recorded frame waits: the command runs for about three of them. */
const REPLAY_PACE_MS = 150;

const clientLayer = (host: ReplayHost) =>
  EnvironmentSupervisor.layer(
    new HostConnectionTarget({
      environmentId: EnvironmentId.make(host.sessionId),
      label: "Sprocket's host",
    }),
  ).pipe(
    Layer.provide(
      HostConnection.layerWebSocket({
        httpBaseUrl: host.httpBaseUrl,
        pass: Effect.succeed(host.pass),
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

describe("an opened row on a session's host", () => {
  it.live(
    'follows a command as it runs, reads it whole after, and reaches no other thread',
    () =>
      Effect.gen(function* () {
        const sessionId = 'session-sprocket-item-source';
        const { text, variant } = yield* loadReplay(FIXTURE);
        const host = yield* startReplayHost(sessionId, {
          fixture: FIXTURE,
          paceMs: REPLAY_PACE_MS,
        });
        const threadId = ThreadId.make(sessionId);

        yield* Effect.gen(function* () {
          const thread = yield* followThread(threadId);
          yield* thread.live;
          const config = yield* getInitialServerConfig();
          expect(config.environment.capabilities?.commandOutputStreaming).toBe(true);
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
          const command = yield* thread.projections.pipe(
            Stream.map((projection) =>
              projection.turnItems.find((item) => item.type === 'command_execution'),
            ),
            Stream.filter((item) => item !== undefined),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          expect(command.status).toBe('running');

          const views = yield* followCommandOutput({ threadId, itemId: command.id }).pipe(
            Stream.runCollect,
          );
          expect(views.some((view) => view.running)).toBe(true);
          expect(views.at(-1)?.running).toBe(false);
          expect(views.at(-1)?.output.text).toContain('progress 100%');

          // The thread's own copy leaves the output out; the item read whole holds it.
          const whole = yield* readTurnItem({ threadId, itemId: command.id });
          expect(whole?.type === 'command_execution' ? whole.output : undefined).toContain(
            'progress 100%',
          );
          // A command has no image, and an item that is not there is none.
          expect(
            yield* readTurnItemImage({ threadId, itemId: command.id }, { kind: 'viewed' }),
          ).toBeUndefined();
          const none = { threadId, itemId: TurnItemId.make('item:sprocket:none') };
          expect(yield* readTurnItem(none)).toBeNull();
          expect(yield* readTurnItemImage(none, { kind: 'output', index: 0 })).toBeUndefined();

          const other = {
            threadId: ThreadId.make('session-sprocket-elsewhere'),
            itemId: command.id,
          };
          const refusal = yield* followCommandOutput(other).pipe(Stream.runDrain, Effect.flip);
          expect(refusal.message).toBe(
            'This host serves one thread, not session-sprocket-elsewhere.',
          );
          expect(yield* readTurnItemImage(other, { kind: 'viewed' })).toBeUndefined();

          // The turn ends before the host stops, so its recording is played whole.
          yield* thread.projections.pipe(
            Stream.filter((projection) =>
              projection.runs.some((run) => run.status === 'completed'),
            ),
            Stream.runHead,
          );
        }).pipe(
          Effect.provide(clientLayer(host)),
          Effect.scoped,
          Effect.timeout(Duration.seconds(90)),
        );
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto), Effect.scoped),
    150_000,
  );
});
