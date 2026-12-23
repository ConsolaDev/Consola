// @effect-diagnostics nodeBuiltinImport:off - The test reads what the host leaves in its folder.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CommandId, ProjectId, ThreadId } from '@consola/conversation';
import * as Orchestrator from '@consola/orchestration/orchestration-v2/Orchestrator.ts';
import * as OrchestrationEventStore from '@consola/orchestration/persistence/OrchestrationEventStore.ts';
import * as ProjectService from '@consola/orchestration/project/ProjectService.ts';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import type * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Scope from 'effect/Scope';
import * as SqlClient from 'effect/sql/SqlClient';
import * as Stream from 'effect/Stream';
import * as TestClock from 'effect/testing/TestClock';
import { describe, expect, it } from 'vite-plus/test';
import { defaultModelSelection } from '../../runtime/drivers.ts';
import { layerComposition, layerOrchestration } from '../../runtime/orchestration.ts';
import { buildComposition } from '../../runtime/threadRuntime.ts';
import type { Composition, CompositionLayer } from '../../runtime/threadRuntime.ts';
import { isolateMachine } from '../../testing/machine.ts';
import { withState } from '../../testing/replay.ts';
import { machineComposition, MachineStartFailed } from './machineSessions.ts';

/** Every test runs on a machine of its own, with fake CLIs (`../../testing/machine.ts`). */
isolateMachine();

const COMPOSITION_TIMEOUT_MS = 60_000;
const THREAD = ThreadId.make('session-sprocket-cleanup');

/** SQLite works off the test clock, on threads of its own: waits for `done` in real time. */
const eventually = (what: string, done: () => boolean) =>
  Effect.gen(function* () {
    while (!done()) yield* Effect.sleep('5 millis');
  }).pipe(
    Effect.timeoutOrElse({
      duration: '20 seconds',
      orElse: () => Effect.die(new Error(`never happened: ${what}`)),
    }),
    TestClock.withLive,
  );

/** Builds `composition` and answers it with the scope that stops it. */
const start = Effect.fn('start')(function* (composition: CompositionLayer) {
  const scope = yield* Scope.make();
  const context = yield* buildComposition(
    composition,
    (cause) => new MachineStartFailed({ cause }),
  ).pipe(Scope.provide(scope));
  return { context, stop: Scope.close(scope, Exit.void) };
});

/** A thread renamed `renames` times: each rename is an event only its own thread's row outlives. */
const recordAThread = Effect.fn('recordAThread')(function* (
  context: Composition,
  cwd: string,
  renames: number,
) {
  const orchestrator = Context.get(context, Orchestrator.OrchestratorV2);
  const projectId = ProjectId.make('project:sprocket');
  yield* Context.get(context, ProjectService.ProjectService).create({
    commandId: CommandId.make('command:sprocket:project.create'),
    projectId,
    title: 'catalog-portal',
    workspaceRoot: cwd,
  });
  yield* orchestrator.dispatch({
    type: 'thread.create',
    createdBy: 'user',
    creationSource: 'web',
    commandId: CommandId.make('command:sprocket:thread.create'),
    threadId: THREAD,
    projectId,
    title: 'New thread',
    modelSelection: defaultModelSelection('claude'),
    runtimeMode: 'approval-required',
    interactionMode: 'default',
    branch: null,
    worktreePath: null,
  });
  for (let index = 1; index <= renames; index += 1) {
    yield* orchestrator.dispatch({
      type: 'thread.metadata.update',
      commandId: CommandId.make(`command:sprocket:rename-${index}`),
      threadId: THREAD,
      title: `Catalogue ${index}`,
    });
  }
});

const readRecord = Effect.fn('readRecord')(function* (context: Composition) {
  const orchestrator = Context.get(context, Orchestrator.OrchestratorV2);
  const events = Context.get(context, OrchestrationEventStore.OrchestrationEventStore);
  const stored = yield* events.readAgentEvents({ threadId: THREAD }).pipe(Stream.runCollect);
  return {
    snapshot: yield* orchestrator.getThreadSnapshot(THREAD),
    types: Array.from(stored, ({ event }) => event.type),
    prunedThrough: yield* events.prunedThroughSequence,
  };
});

describe("the machine host's record", () => {
  it(
    'loses the events its threads no longer need a day after they were stored, until the host stops',
    () =>
      withState((stateDir) =>
        Effect.gen(function* () {
          const stamp = join(stateDir, 'userdata', 'compacted-at');
          /** Moves the clock and waits for the pass that is due then. */
          const pass = Effect.fn('pass')(function* (after: Duration.Input) {
            yield* TestClock.adjust(after);
            const now = String(yield* Clock.currentTimeMillis);
            yield* eventually(
              `a pass at ${now}`,
              () => existsSync(stamp) && readFileSync(stamp, 'utf8') === now,
            );
          });

          const first = yield* start(layerComposition(machineComposition(stateDir)));
          const sql = Context.get(first.context, SqlClient.SqlClient);
          expect(yield* sql`PRAGMA auto_vacuum`).toEqual([{ auto_vacuum: 2 }]);
          yield* recordAThread(first.context, stateDir, 5);
          const before = yield* readRecord(first.context);
          expect(before.types).toEqual([
            'thread.created',
            ...Array.from({ length: 5 }, () => 'thread.metadata-updated'),
          ]);

          // The first pass only marks where the log ends; so do the ones within the day.
          yield* pass('1 minute');
          for (let index = 0; index < 3; index += 1) yield* pass('6 hours');
          expect(yield* readRecord(first.context)).toEqual(before);

          yield* pass('6 hours');
          const after = yield* readRecord(first.context);
          expect(after.types).toEqual(['thread.created', 'thread.metadata-updated']);
          expect(after.prunedThrough).toBe(before.snapshot.snapshotSequence);
          expect(after.snapshot).toEqual(before.snapshot);
          expect(after.snapshot.projection.thread.title).toBe('Catalogue 5');

          // Stopped, it touches the folder no more, however late it gets.
          yield* first.stop;
          const stopped = readFileSync(stamp, 'utf8');
          yield* TestClock.adjust('2 days');
          yield* TestClock.withLive(Effect.sleep('50 millis'));
          expect(readFileSync(stamp, 'utf8')).toBe(stopped);

          // The record opens again as it was left.
          const second = yield* start(layerComposition(machineComposition(stateDir)));
          expect((yield* readRecord(second.context)).snapshot).toEqual(before.snapshot);
          yield* second.stop;
        }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
      ).pipe(Effect.runPromise),
    COMPOSITION_TIMEOUT_MS,
  );

  it(
    "is the only one cleaned: a session host's, in memory, keeps every event",
    () =>
      withState((stateDir) =>
        Effect.gen(function* () {
          const { context, stop } = yield* start(
            layerOrchestration({ stateDir, harness: 'claude' }),
          );
          yield* recordAThread(context, stateDir, 5);
          const before = yield* readRecord(context);
          for (let index = 0; index < 9; index += 1) yield* TestClock.adjust('6 hours');
          yield* TestClock.withLive(Effect.sleep('50 millis'));
          expect(yield* readRecord(context)).toEqual(before);
          const sql = Context.get(context, SqlClient.SqlClient);
          expect(
            yield* sql`
              SELECT projection_name FROM orchestration_v2_projection_metadata
              WHERE projection_name = ${OrchestrationEventStore.EVENT_LOG_PRUNE_MARK}
            `,
          ).toEqual([]);
          expect(existsSync(join(stateDir, 'userdata', 'compacted-at'))).toBe(false);
          yield* stop;
        }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
      ).pipe(Effect.runPromise),
    COMPOSITION_TIMEOUT_MS,
  );
});
