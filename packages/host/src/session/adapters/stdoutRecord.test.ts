import { CommandId, RuntimeRequestId, ThreadId } from '@consola/conversation';
import type {
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadStreamItem,
} from '@consola/conversation';
import { projectThreadProjectionForWire } from '@consola/orchestration/orchestration-v2/WireProjection.ts';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import type { SessionSpec } from '../../core/sessionSpec.ts';
import * as ThreadRuntime from '../../runtime/threadRuntime.ts';
import {
  foldThreadStream,
  printedRecord,
  projectionJson,
  quietSequence,
  sealedPrintedRecord,
} from '../../testing/conversationRecord.ts';
import { isolateMachine } from '../../testing/machine.ts';
import {
  loadReplay,
  REPLAY_TIMEOUT_MS,
  replayClaudeDriver,
  sendMessage,
  sessionSpec,
  statuses,
  waitForSnapshot,
  withState,
} from '../../testing/replay.ts';
import { printRecord } from './stdoutRecord.ts';

/** Every test runs on a machine of its own, with fake CLIs (`../../testing/machine.ts`). */
isolateMachine();

/** These tests run offline: any request through `fetch` fails the test. */
const fetched: string[] = [];
beforeAll(() => {
  vi.stubGlobal('fetch', (input: string | URL | Request) => {
    fetched.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return Promise.reject(new Error('These tests make no network request.'));
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  expect(fetched.splice(0)).toEqual([]);
});

/** Runs `body` on a session whose Claude driver replays `tool_call_denied_write`. */
const withReplay = <A, E>(
  body: (session: {
    readonly spec: SessionSpec;
    readonly handle: ThreadRuntime.ThreadHandle;
    /** Sends the fixture's message, answers its approval with a decline, and waits for the end. */
    readonly runTurn: Effect.Effect<number, never, Scope.Scope>;
  }) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const { variant, transcript, text, cwd } = yield* loadReplay('tool_call_denied_write');
    return yield* withState((stateDir) =>
      Effect.gen(function* () {
        const runtime = yield* ThreadRuntime.ThreadRuntime;
        const spec = sessionSpec('tool_call_denied_write', cwd, variant.modelSelection);
        const handle = yield* runtime.open(spec);
        const runTurn = Effect.gen(function* () {
          yield* handle
            .dispatch(sendMessage(spec, text, variant.modelSelection))
            .pipe(Effect.forkScoped);
          const waiting = yield* waitForSnapshot(handle, (current) =>
            current.runtimeRequests.some((request) => request.status === 'pending'),
          );
          const request = waiting.runtimeRequests.find(
            (candidate) => candidate.status === 'pending',
          );
          if (request === undefined) return yield* Effect.die(new Error('no request'));
          yield* handle.dispatch({
            type: 'runtime-request.respond',
            commandId: CommandId.make(`command:${spec.sessionId}:respond-1`),
            threadId: ThreadId.make(spec.sessionId),
            requestId: request.id,
            decision: 'decline',
          });
          yield* waitForSnapshot(handle, (current) => statuses(current).includes('completed'));
          return yield* quietSequence(handle);
        }).pipe(Effect.orDie);
        return yield* body({ spec, handle, runTurn });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          ThreadRuntime.layerForTests({ stateDir }, { drivers: [replayClaudeDriver(transcript)] }),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.runPromise);

/** What a printer wrote: each line's text, as it reached stdout. */
const collector = () => {
  const texts: string[] = [];
  return {
    texts,
    write: (text: string) => Effect.sync(() => void texts.push(text)),
  };
};

/** What a printer wrote, read as a runner reads it; every text a whole line, `type` first. */
const copiedFrom = (texts: readonly string[]) => {
  for (const text of texts) {
    expect(text.endsWith('\n')).toBe(true);
    expect(text.startsWith('{"type":"record-')).toBe(true);
  }
  const copied = printedRecord(texts);
  expect(copied.inOrder).toBe(true);
  return copied;
};

const sealedProjection = sealedPrintedRecord;

/** The thread's stored events through `through`, as `events()` replays them. */
const storedThrough = (handle: ThreadRuntime.ThreadHandle, through: number) =>
  handle.events().pipe(
    Stream.takeUntil((stored) => stored.sequence >= through),
    Stream.runCollect,
    Effect.map((events): OrchestrationV2StoredEvent[] => Array.from(events)),
  );

describe('printRecord', () => {
  it(
    'prints the head, each event as the thread stores it and record-done whole to the thread’s end; sealed, it folds to what a client watching saw',
    () =>
      withReplay(({ spec, handle, runTurn }) =>
        Effect.gen(function* () {
          // A client joining as the session starts, as the host's socket serves it.
          const joinedAt = handle.snapshotSequence();
          const joined: OrchestrationV2ThreadStreamItem = {
            kind: 'snapshot',
            snapshotSequence: joinedAt,
            projection: projectThreadProjectionForWire(handle.snapshot()),
          };
          const out = collector();
          const record = yield* printRecord({
            handle,
            sessionId: spec.sessionId,
            write: out.write,
          });

          yield* runTurn;
          yield* record.done;
          // The copy's end stopped the thread first: no command reaches it any more, and what t3
          // stored as it stopped is in the record, up to the thread's last event.
          const refused = yield* handle
            .dispatch({
              type: 'runtime-request.respond',
              commandId: CommandId.make(`command:${spec.sessionId}:after-the-stop`),
              threadId: ThreadId.make(spec.sessionId),
              requestId: RuntimeRequestId.make('request:after-the-stop'),
              decision: 'decline',
            })
            .pipe(Effect.flip);
          expect(refused._tag).toBe('SessionClosed');
          const through = yield* handle.stop;
          expect(through).toBeGreaterThanOrEqual(handle.snapshotSequence());
          const after = yield* handle.events(joinedAt).pipe(
            Stream.takeUntil((stored) => stored.sequence >= through),
            Stream.runCollect,
          );
          const live = foldThreadStream([
            joined,
            ...Array.from(
              after,
              ({ sequence, event }): OrchestrationV2ThreadStreamItem => ({
                kind: 'event',
                sequence,
                event,
              }),
            ),
          ]);

          const copied = copiedFrom(out.texts);
          const stored = yield* storedThrough(handle, through);
          expect(copied.head?.threadId).toBe(spec.sessionId);
          expect(copied.head?.startedAt).toBe(DateTime.formatIso(stored[0]!.event.occurredAt));
          expect(copied.events.map((event) => (event as { sequence: number }).sequence)).toEqual(
            stored.map((event) => event.sequence),
          );
          expect(copied.done).toEqual({ copy: 'whole', events: stored.length, appDocuments: 0 });
          expect(copied.after).toEqual([]);

          const sealed = sealedProjection(copied);
          expect(sealed.cutOff).toBeNull();
          expect(sealed.projection?.runs.map((run) => run.status)).toEqual(['completed']);
          expect(projectionJson(sealed.projection)).toEqual(projectionJson(live));

          // Once: asked again, and as its scope closes, it prints nothing more.
          yield* record.done;
          expect(copiedFrom(out.texts).after).toEqual([]);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'starts with what is stored when it starts, and its scope’s close prints record-done',
    () =>
      withReplay(({ spec, handle, runTurn }) =>
        Effect.gen(function* () {
          yield* runTurn;
          const out = collector();
          yield* printRecord({ handle, sessionId: spec.sessionId, write: out.write }).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                while (copiedFrom(out.texts).events.length < 2) {
                  yield* Effect.sleep(Duration.millis(10));
                }
              }),
            ),
            Effect.scoped,
          );
          const copied = copiedFrom(out.texts);
          const stored = yield* storedThrough(handle, yield* handle.stop);
          expect(copied.done).toEqual({ copy: 'whole', events: stored.length, appDocuments: 0 });
          expect(sealedProjection(copied).projection?.runs.map((run) => run.status)).toEqual([
            'completed',
          ]);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'stops at the first event that would take the record past its cap, and says too-large',
    () =>
      withReplay(({ spec, handle, runTurn }) =>
        Effect.gen(function* () {
          const through = yield* runTurn;
          const stored = yield* storedThrough(handle, through);
          const out = collector();
          const record = yield* printRecord({
            handle,
            sessionId: spec.sessionId,
            write: out.write,
            // Room for the head and the first few events, not the whole turn.
            limits: { lineMaxBytes: 4 * 1024 * 1024, recordMaxBytes: 4000 },
          });
          yield* record.done;
          const copied = copiedFrom(out.texts);
          expect(copied.done?.copy).toBe('too-large');
          expect(copied.done?.events).toBe(copied.events.length);
          expect(copied.events.length).toBeGreaterThan(0);
          expect(copied.events.length).toBeLessThan(stored.length);
          // The first of the thread's, in order, and nothing after.
          expect(copied.events.map((event) => (event as { sequence: number }).sequence)).toEqual(
            stored.slice(0, copied.events.length).map((event) => event.sequence),
          );
          expect(
            out.texts.reduce((sum, text) => sum + Buffer.byteLength(text) - 1, 0),
          ).toBeLessThan(4000 + 200);
          expect(sealedProjection(copied).cutOff).toBe('too-large');

          // A line over the line's cap ends it the same way.
          const lines = collector();
          const tight = yield* printRecord({
            handle,
            sessionId: spec.sessionId,
            write: lines.write,
            limits: { lineMaxBytes: 10, recordMaxBytes: 32 * 1024 * 1024 },
          });
          yield* tight.done;
          expect(copiedFrom(lines.texts).done).toEqual({
            copy: 'too-large',
            events: 0,
            appDocuments: 0,
          });
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'says fell-behind when its subscription fails, or when it has not printed what was stored by the catch-up',
    () =>
      withReplay(({ spec, handle, runTurn }) =>
        Effect.gen(function* () {
          yield* runTurn;
          // t3 fails a subscriber that falls past its buffer's budget.
          const failing = collector();
          const failed = yield* printRecord({
            handle: {
              stop: handle.stop,
              events: () =>
                handle.events().pipe(
                  Stream.take(3),
                  Stream.concat(
                    Stream.fail(
                      new ThreadRuntime.ThreadRuntimeError({
                        sessionId: spec.sessionId,
                        operation: 'events',
                        cause: new Error('The live event buffer is full.'),
                      }),
                    ),
                  ),
                ),
            },
            sessionId: spec.sessionId,
            write: failing.write,
          });
          yield* failed.done;
          const copied = copiedFrom(failing.texts);
          expect(copied.done).toEqual({ copy: 'fell-behind', events: 3, appDocuments: 0 });
          expect(sealedProjection(copied).cutOff).toBe('copy-fell-behind');

          // Events still to come when the session stops, past the catch-up.
          const slow = collector();
          const behind = yield* printRecord({
            handle: {
              stop: handle.stop,
              events: () => handle.events().pipe(Stream.take(2), Stream.concat(Stream.never)),
            },
            sessionId: spec.sessionId,
            write: slow.write,
            catchUp: Duration.millis(100),
          });
          yield* behind.done;
          expect(copiedFrom(slow.texts).done).toEqual({
            copy: 'fell-behind',
            events: 2,
            appDocuments: 0,
          });

          // No event at all: no head, so no record and no record-done.
          const none = collector();
          const nothing = yield* printRecord({
            handle: { stop: handle.stop, events: () => Stream.never },
            sessionId: spec.sessionId,
            write: none.write,
            catchUp: Duration.millis(50),
          });
          yield* nothing.done;
          expect(none.texts).toEqual([]);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );
});
