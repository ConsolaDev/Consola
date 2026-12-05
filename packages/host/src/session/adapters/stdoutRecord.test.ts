import { CommandId, RuntimeRequestId, ThreadId } from '@consola/conversation';
import type {
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadStreamItem,
} from '@consola/conversation';
import { projectThreadProjectionForWire } from '@consola/orchestration/orchestration-v2/WireProjection.ts';
import * as Clock from 'effect/Clock';
import * as DateTime from 'effect/DateTime';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Option from 'effect/Option';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import type { RecordLimits } from '../core/recordCopy.ts';
import type { SessionSpec } from '../../core/sessionSpec.ts';
import * as ThreadRuntime from '../../runtime/threadRuntime.ts';
import {
  foldThreadStream,
  printedRecord,
  printPoints,
  projectionJson,
  quietSequence,
  sealedPrintedRecord,
  sealedPrintedRecordTwice,
} from '../../testing/conversationRecord.ts';
import { isolateMachine } from '../../testing/machine.ts';
import {
  MCP_APP_REPLAY_FIXTURE,
  replayMcpAnswers,
  replayScrapeApp,
  withMcpAppCapabilities,
} from '../../testing/mcpAppReplay.ts';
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
import { mcpAppFromToolItem } from '@consola/harness-core/shared/toolOutput';
import type { RecordCopyPoint } from '@consola/runner-protocol';
import { HOST_END_WRITE_WAIT } from './hostOutput.ts';
import { appDocumentChunks, followRecord, printRecord } from './stdoutRecord.ts';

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

/**
 * Runs `body` on a session whose Claude replays an MCP app (`MCP_APP_REPLAY_FIXTURE`, its scrape
 * drawn from `document`), once its turn has ended; `appDocument` reads what the orchestration saved.
 */
const withAppReplay = <A, E>(
  document: string,
  body: (session: {
    readonly spec: SessionSpec;
    readonly handle: ThreadRuntime.ThreadHandle;
  }) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const { variant, transcript, text, cwd } = yield* loadReplay(MCP_APP_REPLAY_FIXTURE);
    return yield* withState((stateDir) =>
      Effect.gen(function* () {
        const runtime = yield* ThreadRuntime.ThreadRuntime;
        const spec = sessionSpec(MCP_APP_REPLAY_FIXTURE, cwd, variant.modelSelection);
        const handle = yield* runtime.open(spec);
        yield* handle
          .dispatch(sendMessage(spec, text, variant.modelSelection))
          .pipe(Effect.forkScoped);
        yield* waitForSnapshot(handle, (current) => statuses(current).includes('completed'));
        yield* quietSequence(handle);
        return yield* body({ spec, handle });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          ThreadRuntime.layerForTests(
            { stateDir },
            {
              drivers: [
                replayClaudeDriver(
                  withMcpAppCapabilities(transcript),
                  [],
                  replayMcpAnswers(replayScrapeApp(document)),
                ),
              ],
              runtimeMode: 'full-access',
            },
          ),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.runPromise);

/** The app the stored conversation's tool rows name, by their attachment ids. */
const drawnApps = (projection: { readonly turnItems: readonly unknown[] } | null) =>
  (projection?.turnItems ?? []).flatMap((item) => {
    const tool = item as {
      readonly type?: string;
      readonly toolName?: string;
      readonly output?: unknown;
    };
    if (tool.type !== 'dynamic_tool') return [];
    const app = mcpAppFromToolItem({ toolName: tool.toolName, output: tool.output });
    return app === undefined ? [] : [app];
  });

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

/** A whole print of the thread, as a collector holds it, and the print again from `from`. */
const printed = (
  session: { readonly spec: SessionSpec; readonly handle: ThreadRuntime.ThreadHandle },
  from?: RecordCopyPoint,
  limits?: RecordLimits,
) =>
  Effect.gen(function* () {
    const out = collector();
    const record = yield* printRecord({
      handle: session.handle,
      sessionId: session.spec.sessionId,
      write: out.write,
      ...(from === undefined ? {} : { from }),
      ...(limits === undefined ? {} : { limits }),
    });
    yield* record.done;
    return out.texts;
  });

/** What the seal makes of a record, to compare two as data. */
const sealedFacts = (sealed: ReturnType<typeof sealedPrintedRecord>) => ({
  cutOff: sealed.cutOff,
  projection: projectionJson(sealed.projection),
  appDocuments: sealed.appDocuments,
  dropped: sealed.droppedAppDocuments,
  documents: [...sealed.documents],
});

/**
 * Prints the whole record, then again from each point a runner's batches could end at: the first
 * print's lines up to the point, joined with the second, seal to the whole record.
 */
const sealsWholeFromEveryPoint = (session: {
  readonly spec: SessionSpec;
  readonly handle: ThreadRuntime.ThreadHandle;
}) =>
  Effect.gen(function* () {
    const whole = yield* printed(session);
    const wholeCopy = copiedFrom(whole);
    const wholeSealed = sealedPrintedRecord(wholeCopy);
    const points = printPoints(whole);
    expect(points.length).toBeGreaterThan(2);
    for (const { lines, point } of points) {
      const again = yield* printed(session, point);
      const joined = sealedPrintedRecordTwice(whole, lines, again);
      expect(sealedFacts(joined)).toEqual(sealedFacts(wholeSealed));
      expect(joined.cutOff).toBeNull();
      const second = printedRecord(again);
      expect(second.done).toEqual(wholeCopy.done);
      // Nothing the point holds is printed again.
      expect(second.head).toBeNull();
      expect(second.events).toHaveLength(wholeCopy.events.length - point.events);
      expect(second.appDocuments).toHaveLength(wholeCopy.appDocuments.length - point.appDocuments);
    }
    return { whole, wholeCopy, points };
  });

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
            limits: {
              lineMaxBytes: 4 * 1024 * 1024,
              recordMaxBytes: 4000,
              appDocumentsMaxBytes: 2000,
            },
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
            limits: { lineMaxBytes: 10, recordMaxBytes: 32 * 1024 * 1024, appDocumentsMaxBytes: 0 },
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
              appDocument: handle.appDocument,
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
              appDocument: handle.appDocument,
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
            handle: {
              stop: handle.stop,
              appDocument: handle.appDocument,
              events: () => Stream.never,
            },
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

/** The catch-up the copy's end gets in the tests of a reader that takes nothing: short, so they are quick. */
const SHORT_CATCH_UP_MS = 100;

/** `HOST_END_WRITE_WAIT`, in milliseconds. */
const END_WRITE_WAIT_MS = Duration.toMillis(HOST_END_WRITE_WAIT);

/** Whether a printed line is `record-done`. */
const isRecordDone = (text: string) => text.startsWith('{"type":"record-done"');

/**
 * A reader the test holds, as the host's output hands lines to one: it takes the head and holds
 * the next line, the printer's line in hand, until `free` runs (a reader that is slow, but there)
 * or, when `letGoFrees`, until it is let go: then that line resumes, and every later line is
 * dropped, never handed to it, as `HostOutput.letGo` does. A `letGo` that does not free it frees
 * nothing. `holding` waits until the printer has a line in hand. Each test frees it before the
 * printer's scope closes (`free`, ensured), which waits for the line in hand, so a copy's end that
 * goes wrong fails the test rather than hold it up.
 */
const heldReader = (letGoFrees: boolean) =>
  Effect.gen(function* () {
    const handed: string[] = [];
    const inHand = yield* Deferred.make<void>();
    const freed = yield* Deferred.make<void>();
    let letGos = 0;
    let open = true;
    return {
      handed,
      letGos: () => letGos,
      holding: Deferred.await(inHand),
      free: Deferred.succeed(freed, undefined),
      write: (text: string) =>
        Effect.gen(function* () {
          if (!open) return;
          handed.push(text);
          if (handed.length === 1) return;
          yield* Deferred.succeed(inHand, undefined);
          yield* Deferred.await(freed);
        }),
      letGo: Effect.gen(function* () {
        letGos += 1;
        if (!letGoFrees) return;
        open = false;
        yield* Deferred.succeed(freed, undefined);
      }),
    };
  });

/**
 * The replay's thread as a printer reads it, whose stop answers at once that the thread stored
 * through `through`: the copy's end is the printer's and the reader's alone.
 */
const stoppedAt = (handle: ThreadRuntime.ThreadHandle, through: number) => ({
  stop: Effect.succeed(through),
  appDocument: handle.appDocument,
  events: () => handle.events(),
});

describe("the copy's end, over a reader that takes nothing", () => {
  it(
    'a reader that takes its line in hand after the catch-up, within HOST_END_WRITE_WAIT, still gets record-done, and is never let go',
    () =>
      withReplay(({ spec, handle, runTurn }) =>
        Effect.gen(function* () {
          const through = yield* runTurn;
          const reader = yield* heldReader(true);
          yield* Effect.scoped(
            Effect.gen(function* () {
              const record = yield* printRecord({
                handle: stoppedAt(handle, through),
                sessionId: spec.sessionId,
                write: reader.write,
                letGo: reader.letGo,
                catchUp: Duration.millis(SHORT_CATCH_UP_MS),
              });
              yield* reader.holding;
              const ending = yield* record.done.pipe(Effect.forkChild);
              // Past the catch-up, and well within the wait the line in hand is let finish.
              yield* Effect.sleep(Duration.millis(SHORT_CATCH_UP_MS + 400));
              yield* reader.free;
              yield* Fiber.join(ending);
            }).pipe(Effect.ensuring(reader.free)),
          );
          expect(reader.letGos()).toBe(0);
          const copied = copiedFrom(reader.handed);
          // The catch-up gave up with the line in hand: the copy stopped short of the thread's
          // end, and says so to the reader, which took every line it was handed.
          expect(copied.done?.copy).toBe('fell-behind');
          expect(copied.done?.events).toBe(copied.events.length);
          expect(copied.events.length).toBeGreaterThan(0);
          expect(reader.handed.at(-1)).toSatisfy(isRecordDone);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'a reader that never takes its line in hand is let go after HOST_END_WRITE_WAIT, and the end comes in time with no record-done',
    () =>
      withReplay(({ spec, handle, runTurn }) =>
        Effect.gen(function* () {
          const through = yield* runTurn;
          const reader = yield* heldReader(true);
          const tookMs = yield* Effect.scoped(
            Effect.gen(function* () {
              const record = yield* printRecord({
                handle: stoppedAt(handle, through),
                sessionId: spec.sessionId,
                write: reader.write,
                letGo: reader.letGo,
                catchUp: Duration.millis(SHORT_CATCH_UP_MS),
              });
              yield* reader.holding;
              const startedAt = yield* Clock.currentTimeMillis;
              yield* record.done;
              return (yield* Clock.currentTimeMillis) - startedAt;
            }).pipe(Effect.ensuring(reader.free)),
          );
          // Let finish for HOST_END_WRITE_WAIT first, then let go: its line resumed, the printer
          // ended, and record-done was dropped, never handed to it.
          expect(reader.letGos()).toBe(1);
          expect(reader.handed.some(isRecordDone)).toBe(false);
          expect(tookMs).toBeGreaterThanOrEqual(END_WRITE_WAIT_MS);
          expect(tookMs).toBeLessThan(SHORT_CATCH_UP_MS + 2 * END_WRITE_WAIT_MS + 2000);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'a let-go that frees nothing ends the copy with no record-done, in time',
    () =>
      withReplay(({ spec, handle, runTurn }) =>
        Effect.gen(function* () {
          const through = yield* runTurn;
          const reader = yield* heldReader(false);
          const { tookMs, handedByTheEnd } = yield* Effect.scoped(
            Effect.gen(function* () {
              const record = yield* printRecord({
                handle: stoppedAt(handle, through),
                sessionId: spec.sessionId,
                write: reader.write,
                letGo: reader.letGo,
                catchUp: Duration.millis(SHORT_CATCH_UP_MS),
              });
              yield* reader.holding;
              const startedAt = yield* Clock.currentTimeMillis;
              yield* record.done;
              return {
                tookMs: (yield* Clock.currentTimeMillis) - startedAt,
                handedByTheEnd: [...reader.handed],
              };
            }).pipe(Effect.ensuring(reader.free)),
          );
          // Never record-done while a line of the record may still come after it, nor after.
          expect(handedByTheEnd.some(isRecordDone)).toBe(false);
          expect(reader.handed.some(isRecordDone)).toBe(false);
          expect(reader.letGos()).toBe(1);
          // HOST_END_WRITE_WAIT for the line in hand, the let-go, and as long again for it.
          expect(tookMs).toBeGreaterThanOrEqual(2 * END_WRITE_WAIT_MS);
          expect(tookMs).toBeLessThan(SHORT_CATCH_UP_MS + 2 * END_WRITE_WAIT_MS + 2000);
        }),
      ),
    REPLAY_TIMEOUT_MS,
  );
});

describe("the record's app documents", () => {
  it("cuts a document's text into chunks where characters start, and refuses bytes that are not UTF-8", () => {
    const text = `${'a'.repeat(5)}é€😀${'b'.repeat(3)}`;
    const bytes = new TextEncoder().encode(text);
    for (const max of [4, 5, 6, 7, 9]) {
      const chunks = appDocumentChunks(bytes, max);
      expect(chunks?.join('')).toBe(text);
      for (const chunk of chunks ?? []) {
        expect(new TextEncoder().encode(chunk).byteLength).toBeLessThanOrEqual(max);
      }
    }
    expect(appDocumentChunks(new Uint8Array([0x61, 0xff, 0x62]), 4)).toBeNull();
    expect(appDocumentChunks(new Uint8Array(0))).toEqual([]);
  });

  it('keeps a byte order mark that starts a document, and one a cut puts at the start of a chunk', () => {
    // A default decoder drops a leading U+FEFF; t3 keeps a document's (`injectMcpAppCsp`).
    const text = '\uFEFF<p>a</p>\uFEFF<p>b</p>';
    const bytes = new TextEncoder().encode(text);
    const cut = new TextEncoder().encode('\uFEFF<p>a</p>').byteLength;
    const chunks = appDocumentChunks(bytes, cut);
    expect(chunks?.[1]?.startsWith('\uFEFF')).toBe(true);
    expect(chunks?.join('')).toBe(text);
    expect(appDocumentChunks(bytes)).toEqual([text]);
  });

  it(
    'carries a saved app document after the event that names it, its bytes in chunks, and the cell keeps it',
    () =>
      // Past a chunk's 512 KiB, with characters of every UTF-8 length at the cuts, and a byte
      // order mark first, which t3 keeps and a default decoder would drop.
      withAppReplay(
        `\uFEFF<!doctype html><html><body>${'Sprocket é€😀 '.repeat(60_000)}</body></html>`,
        ({ spec, handle }) =>
          Effect.gen(function* () {
            const out = collector();
            const record = yield* printRecord({
              handle,
              sessionId: spec.sessionId,
              write: out.write,
            });
            yield* record.done;
            const copied = copiedFrom(out.texts);
            expect(copied.appDocuments).toHaveLength(1);
            expect(copied.appDocumentChunks.length).toBeGreaterThanOrEqual(3);
            expect(copied.done).toEqual({
              copy: 'whole',
              events: copied.events.length,
              appDocuments: 1,
            });
            const sealed = sealedProjection(copied);
            expect(sealed.cutOff).toBeNull();
            expect(sealed.droppedAppDocuments).toEqual([]);
            // The stored conversation's tool row names the app the record keeps, with its policy.
            const [app] = drawnApps(sealed.projection);
            if (app === undefined) throw new Error('The stored conversation draws no app.');
            const [entry] = sealed.appDocuments;
            expect(entry).toMatchObject({
              attachmentId: app.attachmentId,
              csp: { connectDomains: ['https://catalog-portal.sprocket.example'] },
            });
            // What the cell keeps beside the record is what the orchestration saved, byte for byte.
            const saved = yield* handle.appDocument(app.attachmentId);
            expect(saved).not.toBeNull();
            expect(saved?.slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
            expect(sealed.documents.get(app.attachmentId)).toBe(
              new TextDecoder('utf-8', { ignoreBOM: true }).decode(saved ?? new Uint8Array()),
            );
            expect(entry?.bytes).toBe(saved?.byteLength);
          }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'names a document whose saved file is gone, or cannot be read, with no bytes, which the cell leaves out',
    () =>
      withAppReplay(
        '<!doctype html><html><body>Sprocket scrape</body></html>',
        ({ spec, handle }) =>
          Effect.gen(function* () {
            const out = collector();
            const record = yield* printRecord({
              handle: { ...handle, appDocument: () => Effect.succeed(null) },
              sessionId: spec.sessionId,
              write: out.write,
            });
            yield* record.done;
            const copied = copiedFrom(out.texts);
            expect(copied.appDocuments).toEqual([
              expect.objectContaining({ sha256: '0'.repeat(64), bytes: 0 }),
            ]);
            expect(copied.appDocumentChunks).toEqual([]);
            expect(copied.done).toMatchObject({ copy: 'whole', appDocuments: 1 });
            const sealed = sealedProjection(copied);
            expect(sealed.cutOff).toBeNull();
            expect(sealed.appDocuments).toEqual([]);
            expect(sealed.droppedAppDocuments).toEqual([
              { index: 0, reason: '`appDocuments[0]` has no bytes beside the record' },
            ]);
            const [app] = drawnApps(sealed.projection);
            expect(copied.appDocuments[0]).toMatchObject({ attachmentId: app?.attachmentId });
          }),
      ),
    REPLAY_TIMEOUT_MS,
  );

  it(
    'prints a document whose bytes do not fit as its entry alone, which the cell leaves out and names',
    () =>
      withAppReplay(
        '<!doctype html><html><body>Sprocket scrape</body></html>',
        ({ spec, handle }) =>
          Effect.gen(function* () {
            const out = collector();
            const record = yield* printRecord({
              handle,
              sessionId: spec.sessionId,
              write: out.write,
              limits: {
                lineMaxBytes: 4 * 1024 * 1024,
                recordMaxBytes: 32 * 1024 * 1024,
                appDocumentsMaxBytes: 0,
              },
            });
            yield* record.done;
            const copied = copiedFrom(out.texts);
            expect(copied.appDocuments).toHaveLength(1);
            expect(copied.appDocumentChunks).toEqual([]);
            const sealed = sealedProjection(copied);
            // The record is whole: only the document is left out, and the record says so.
            expect(sealed.cutOff).toBeNull();
            expect(sealed.appDocuments).toEqual([]);
            expect(sealed.droppedAppDocuments).toEqual([
              { index: 0, reason: '`appDocuments[0]` has no bytes beside the record' },
            ]);
            expect(drawnApps(sealed.projection)).toHaveLength(1);
          }),
      ),
    REPLAY_TIMEOUT_MS,
  );
});

describe('printRecord from a point', () => {
  it(
    'printed again from any point, the two prints seal whole',
    () =>
      withReplay((session) =>
        Effect.gen(function* () {
          yield* session.runTurn;
          const { wholeCopy } = yield* sealsWholeFromEveryPoint(session);
          expect(wholeCopy.done).toMatchObject({ copy: 'whole', appDocuments: 0 });
        }),
      ),
    REPLAY_TIMEOUT_MS * 3,
  );

  it(
    'prints the head from the empty point, and counts what the caps count, though it prints less',
    () =>
      withReplay((session) =>
        Effect.gen(function* () {
          yield* session.runTurn;
          const whole = yield* printed(session);
          const again = yield* printed(session, { held: 0, bytes: 0, events: 0, appDocuments: 0 });
          // Every line the same, record-done included.
          expect(again).toEqual(whole);
          // A point past the cap's room still counts the lines it holds: the cap stops it where the
          // first print stopped.
          const limits = {
            lineMaxBytes: 4 * 1024 * 1024,
            recordMaxBytes: 4000,
            appDocumentsMaxBytes: 2000,
          };
          const capped = copiedFrom(yield* printed(session, undefined, limits));
          const [head] = printPoints(whole);
          const second = printedRecord(
            yield* printed(session, { ...head!.point, events: 1 }, limits),
          );
          expect(second.done?.copy).toBe('too-large');
          expect(second.done).toEqual(capped.done);
          expect(second.events).toEqual(capped.events.slice(1));
        }),
      ),
    REPLAY_TIMEOUT_MS * 2,
  );

  it(
    'with a document, printed again from any point whole, a document is never printed again, and the rest is whole',
    () =>
      withAppReplay(
        `<!doctype html><html><body>${'Sprocket é€😀 '.repeat(60_000)}</body></html>`,
        (session) =>
          Effect.gen(function* () {
            const { whole, wholeCopy, points } = yield* sealsWholeFromEveryPoint(session);
            expect(wholeCopy.appDocuments).toHaveLength(1);
            expect(wholeCopy.appDocumentChunks.length).toBeGreaterThanOrEqual(2);
            // From a point past the document's entry, no chunk is printed again.
            const past = points.filter(({ point }) => point.appDocuments === 1);
            expect(past.length).toBeGreaterThan(0);
            for (const { point } of past) {
              const second = printedRecord(yield* printed(session, point));
              expect(second.appDocumentChunks).toEqual([]);
            }

            // A point that cut the document's chunks: it is left out and named, the rest is whole.
            const cuts = printPoints(whole, { cutMidDocument: true }).filter(
              ({ lines }) => !points.some((each) => each.lines === lines),
            );
            expect(cuts).toHaveLength(1);
            const cut = cuts[0]!;
            const again = yield* printed(session, cut.point);
            const second = printedRecord(again);
            expect(second.appDocuments).toEqual([]);
            expect(second.appDocumentChunks).toEqual([]);
            expect(second.done).toEqual(wholeCopy.done);
            const joined = sealedPrintedRecordTwice(whole, cut.lines, again);
            const sealedWhole = sealedPrintedRecord(wholeCopy);
            expect(joined.cutOff).toBeNull();
            expect(joined.appDocuments).toEqual([]);
            expect(joined.droppedAppDocuments).toEqual([
              { index: 0, reason: '`appDocuments[0]` has no bytes beside the record' },
            ]);
            expect(projectionJson(joined.projection)).toEqual(
              projectionJson(sealedWhole.projection),
            );
            expect(drawnApps(joined.projection)).toHaveLength(1);
          }),
      ),
    REPLAY_TIMEOUT_MS * 4,
  );
});

describe('followRecord', () => {
  it(
    'a takeover hands the copy over: the printer before stops nothing and ends nothing, the next prints from the point, and the end reaches it',
    () =>
      withReplay((session) =>
        Effect.gen(function* () {
          const through = yield* session.runTurn;
          // Where each line goes now: the first reader, then the one that takes it over.
          const first = collector();
          const second = collector();
          let reader = first;
          const record = yield* followRecord({
            handle: session.handle,
            sessionId: session.spec.sessionId,
            write: (text) => reader.write(text),
          });
          const stored = yield* storedThrough(session.handle, through);
          yield* Effect.gen(function* () {
            while (printedRecord(first.texts).events.length < stored.length) {
              yield* Effect.sleep(Duration.millis(10));
            }
          }).pipe(Effect.timeout(Duration.seconds(30)), Effect.orDie);
          const points = printPoints(first.texts);
          const at = points[Math.floor(points.length / 2)]!;

          const took = yield* record.followFrom(
            at.point,
            Effect.sync(() => {
              reader = second;
            }),
          );
          expect(took).toBe(true);
          // The printer before ended nothing: no record-done, and the thread still takes commands.
          expect(first.texts.some((text) => text.startsWith('{"type":"record-done"'))).toBe(false);
          expect(
            Option.isNone(yield* Effect.timeoutOption(session.handle.closed, '50 millis')),
          ).toBe(true);
          const firstAtTakeover = first.texts.length;

          // The session's end reaches the printer printing now.
          yield* record.done;
          expect(first.texts).toHaveLength(firstAtTakeover);
          const followed = printedRecord(second.texts);
          expect(followed.head).toBeNull();
          expect(followed.done).toMatchObject({ copy: 'whole', appDocuments: 0 });
          const whole = copiedFrom(yield* printed(session));
          expect(followed.done).toEqual(whole.done);
          const joined = sealedPrintedRecordTwice(first.texts, at.lines, second.texts);
          expect(sealedFacts(joined)).toEqual(sealedFacts(sealedPrintedRecord(whole)));

          // After the end, nothing more: a takeover does nothing, and the end again neither.
          const afterwards = yield* record.followFrom(
            at.point,
            Effect.sync(() => {
              reader = first;
            }),
          );
          expect(afterwards).toBe(false);
          expect(reader).toBe(second);
          const secondAtEnd = second.texts.length;
          yield* record.done;
          expect(second.texts).toHaveLength(secondAtEnd);
        }),
      ),
    REPLAY_TIMEOUT_MS * 2,
  );
});
