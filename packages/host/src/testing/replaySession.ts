// @effect-diagnostics nodeBuiltinImport:off - It writes a session's record where its test reads it.
/**
 * `consola-host session`, for tests only: the same command (`sessionCommand`, `runHostProcess`
 * from `../session/bin.ts`), its Claude driver replaying one of t3's recorded fixtures instead of
 * running a CLI. `session/bin.test.ts` starts it with node:
 *
 *   node src/testing/replaySession.ts <fixture> <runtime mode | default> session …
 *
 * It checks out the fixture's workspace and passes it as `--cwd`, and a state folder whose t3
 * settings check for no updates as `--state-dir` (the host titles threads with Claude itself). `default` keeps
 * the host's runtime mode; a fixture recorded in another (`simple` was recorded in `full-access`)
 * names it, or its first frame would not match the recording. With
 * `CONSOLA_TEST_SESSION_STOP=hangs`, the session's thread never finishes closing, as a provider
 * session whose stop hangs; with `CONSOLA_TEST_EVENT_STREAM=ends`, the stream that keeps the
 * thread's snapshot current ends at once (`endEventsAfter`); with
 * `CONSOLA_TEST_REPLAY_PACE_MS=<n>`, each recorded frame waits n ms before it is emitted
 * (`afterMs`), so a turn streams for a while (`@consola/conversation-client`'s `gateway.test.ts`
 * swaps its socket mid-turn); with `CONSOLA_TEST_RECORD_FILE=<file>`, the session's thread is
 * kept as an ended session's whole record in that file as it closes (every event it stored, as
 * `conversationRecord.ts`' `keptRecord` keeps them), for a client's test to read back once the
 * host has stopped.
 */
import { writeFileSync } from 'node:fs';
import type { RuntimeMode } from '@consola/conversation';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import * as Layer from 'effect/Layer';
import { runHostProcess, sessionCommand } from '../session/bin.ts';
import type { SessionSpec } from '../core/sessionSpec.ts';
import * as ThreadRuntime from '../runtime/threadRuntime.ts';
import { keptRecord } from './conversationRecord.ts';
import { loadReplay, replayClaudeDriver, withState } from './replay.ts';

const [fixture = '', mode = 'default', ...argv] = process.argv.slice(2);
const stopHangsForTests = process.env.CONSOLA_TEST_SESSION_STOP === 'hangs';
const eventStreamEnds = process.env.CONSOLA_TEST_EVENT_STREAM === 'ends';
const paceMs = Number(process.env.CONSOLA_TEST_REPLAY_PACE_MS ?? '0');

/** `transcript` with every recorded frame waiting `paceMs` before it is emitted. */
const paced = (
  transcript: Parameters<typeof replayClaudeDriver>[0],
): Parameters<typeof replayClaudeDriver>[0] =>
  paceMs > 0
    ? {
        ...transcript,
        entries: transcript.entries.map((entry) =>
          entry.type === 'emit_inbound' ? { ...entry, afterMs: paceMs } : entry,
        ),
      }
    : transcript;

const recordFile = process.env.CONSOLA_TEST_RECORD_FILE;

/**
 * `runtime`, with `after` run in each session's scope once it opens, whether it was opened with an
 * addition or without one.
 */
const afterEachOpen = (
  runtime: Layer.Layer<ThreadRuntime.ThreadRuntime>,
  after: (
    handle: ThreadRuntime.ThreadHandle,
    spec: SessionSpec,
  ) => Effect.Effect<void, never, Scope.Scope>,
): Layer.Layer<ThreadRuntime.ThreadRuntime> =>
  Layer.effect(
    ThreadRuntime.ThreadRuntime,
    Effect.map(Effect.service(ThreadRuntime.ThreadRuntime), (opened) =>
      ThreadRuntime.ThreadRuntime.of({
        open: Effect.fn('ThreadRuntime.openForTests')(function* (spec) {
          const handle = yield* opened.open(spec);
          yield* after(handle, spec);
          return handle;
        }),
        openWith: Effect.fn('ThreadRuntime.openWithForTests')(function* <
          A extends ThreadRuntime.ChildThreads,
        >(spec: SessionSpec, addition: ThreadRuntime.SessionAddition<A>) {
          const session = yield* opened.openWith(spec, addition);
          yield* after(session.handle, spec);
          return session;
        }),
      }),
    ),
  ).pipe(Layer.provide(runtime));

/**
 * `runtime`, each thread it opens kept as a record in `file` as the thread closes: its finalizer
 * runs before the thread's own, so every event the thread stored is there.
 */
const withRecordKept = (
  runtime: Layer.Layer<ThreadRuntime.ThreadRuntime>,
  file: string,
): Layer.Layer<ThreadRuntime.ThreadRuntime> =>
  afterEachOpen(runtime, (handle, spec) =>
    Effect.addFinalizer(() =>
      keptRecord(handle, spec.sessionId, handle.snapshotSequence()).pipe(
        Effect.flatMap((text) => Effect.sync(() => writeFileSync(file, text))),
        Effect.catchCause((cause) => Effect.logError('The record was not kept.', cause)),
      ),
    ),
  );

/** `runtime`, its threads' close hanging: each `open` leaves a finalizer that never returns. */
const withHangingStop = (
  runtime: Layer.Layer<ThreadRuntime.ThreadRuntime>,
): Layer.Layer<ThreadRuntime.ThreadRuntime> =>
  afterEachOpen(runtime, () => Effect.addFinalizer(() => Effect.never));

runHostProcess(
  Effect.gen(function* () {
    const { transcript, cwd } = yield* loadReplay(fixture);
    return yield* withState((stateDir) =>
      sessionCommand([...argv, '--cwd', cwd, '--state-dir', stateDir], (options) => {
        const runtime = ThreadRuntime.layerForTests(options, {
          drivers: [replayClaudeDriver(paced(transcript))],
          ...(mode === 'default' ? {} : { runtimeMode: mode as RuntimeMode }),
          ...(eventStreamEnds ? { endEventsAfter: 0 } : {}),
        });
        const kept = recordFile === undefined ? runtime : withRecordKept(runtime, recordFile);
        return stopHangsForTests ? withHangingStop(kept) : kept;
      }),
    );
  }).pipe(Effect.scoped),
);
