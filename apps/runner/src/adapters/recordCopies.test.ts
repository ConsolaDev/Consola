import { conversationRecordHead, readBatchCall, readSealCall } from '@consola/runner-protocol';
import type {
  BatchCall,
  LeaseCall,
  RecordAnswer,
  RecordBatch,
  RecordSeal,
  SealCall,
} from '@consola/runner-protocol';
import { memoryLog } from '@consola/logging/testing';
import * as Clock from 'effect/Clock';
import * as DateTime from 'effect/DateTime';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import { describe, expect, it } from 'vite-plus/test';
import { effectLog } from '../core/log.ts';
import type { RecordCopyLimits, RecordLine } from '../core/recordCopies.ts';
import { makeSessionSecrets } from '../core/sessionSecrets.ts';
import { CellUnreachable } from './cellApi.ts';
import type { CellApi } from './cellApi.ts';
import { makeRecordCopier } from './recordCopies.ts';
import { madeUpRelayToken } from '../testing/relayTokens.ts';

const RUNNER_SECRET = 'runner-secret-sprocket-0123456789';
const RELAY_TOKEN = madeUpRelayToken('record');
const SESSION = 'session-sprocket-1';
const OTHER = 'session-sprocket-2';
const RUNNER = 'runner-sprocket-1';
const STARTED_AT = '2026-11-29T10:00:00.000Z';

const headLine = (threadId = SESSION): RecordLine => ({
  type: 'record-head',
  head: conversationRecordHead({ threadId, startedAt: STARTED_AT }),
});
const eventLine = (n: number, text = `message ${n}`): RecordLine => ({
  type: 'record-event',
  event: { n, type: 'thread.message', text },
});
const doneLine = (events: number): RecordLine => ({
  type: 'record-done',
  copy: 'whole',
  events,
  appDocuments: 0,
});

/** One call the copier made, as the cell's own reader reads it from the wire. */
type Call = {
  readonly route: 'batch' | 'seal';
  readonly sessionId: string;
  readonly lease: LeaseCall;
  readonly message: RecordBatch | RecordSeal;
  /** Its body as the wire carries it. */
  readonly text: string;
  readonly atMs: number;
};

/** What the stand-in cell answers a call: by default, an ack of its message. */
type Answering = (call: Call) => Effect.Effect<RecordAnswer | 'lost', CellUnreachable>;

const ackOf = (call: Call): RecordAnswer => ({
  type: 'record.ack',
  sessionId: call.sessionId,
  sequence: call.message.sequence,
});

/** Waits until `check` holds; dies when it does not in time. */
const until = (check: () => boolean, what: string) =>
  Effect.gen(function* () {
    while (!check()) yield* Effect.sleep(Duration.millis(5));
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(5),
      orElse: () => Effect.die(new Error(`${what} did not come in time`)),
    }),
  );

/** The copier over a stand-in cell and lease book, its run forked. */
const harness = Effect.fn('harness')(function* (
  options: {
    readonly answering?: Answering;
    readonly limits?: Partial<RecordCopyLimits>;
    /** The sessions whose lease the book holds at first: every one this test names, by default. */
    readonly leased?: readonly string[];
    readonly run?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  const lost: string[] = [];
  /** How many calls of each session were open at once, at most. */
  const mostAtOnce = new Map<string, number>();
  const open = new Map<string, number>();
  const leases = new Map<string, LeaseCall>(
    (options.leased ?? [SESSION, OTHER]).map((id) => [id, { runnerId: RUNNER, lease: 3 }]),
  );
  const answering = options.answering ?? ((call: Call) => Effect.succeed(ackOf(call)));
  const secrets = makeSessionSecrets([RUNNER_SECRET]);
  /** The runner's log, through its real pipeline, scrubbed of the secrets it holds. */
  const log = memoryLog({ service: 'runner', secrets: () => secrets.values() });

  /** A call made, read from its wire form as the cell reads it, answered after a moment. */
  const called = (route: 'batch' | 'seal', sessionId: string, body: BatchCall | SealCall) =>
    Effect.gen(function* () {
      const text = JSON.stringify(body);
      const read =
        route === 'batch'
          ? readBatchCall(JSON.parse(text), sessionId)
          : readSealCall(JSON.parse(text), sessionId);
      if (!read.ok) return yield* Effect.die(new Error(`the cell refuses it: ${read.reason}`));
      const message = 'batch' in read.value ? read.value.batch : read.value.seal;
      const { runnerId, lease } = read.value;
      const call: Call = {
        route,
        sessionId,
        lease: { runnerId, lease },
        message,
        text,
        atMs: yield* Clock.currentTimeMillis,
      };
      calls.push(call);
      const now = (open.get(sessionId) ?? 0) + 1;
      open.set(sessionId, now);
      mostAtOnce.set(sessionId, Math.max(mostAtOnce.get(sessionId) ?? 0, now));
      yield* Effect.sleep(Duration.millis(2));
      open.set(sessionId, now - 1);
      return yield* answering(call);
    });

  const cell: Pick<CellApi, 'batch' | 'seal'> = {
    batch: (sessionId, call) => called('batch', sessionId, call),
    seal: (sessionId, call) => called('seal', sessionId, call),
  };
  const copier = yield* makeRecordCopier({
    cell,
    leases: {
      leaseOf: (sessionId) => leases.get(sessionId) ?? null,
      lose: (sessionId, lease) => {
        if (leases.get(sessionId)?.lease !== lease) return;
        lost.push(sessionId);
        leases.delete(sessionId);
      },
    },
    secrets,
    log: effectLog(log.log),
    limits: { batchWaitMs: 0, retryFirstMs: 20, retryMaxMs: 80, ...options.limits },
    tick: Duration.millis(5),
  });
  if (options.run !== false) yield* Effect.forkScoped(copier.run);
  return {
    copier,
    calls,
    lost,
    leases,
    mostAtOnce,
    secrets,
    log,
    /** What each line logged so far says. */
    get logged() {
      return log.messages();
    },
  };
});

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

const numbersOf = (calls: readonly Call[], sessionId = SESSION) =>
  calls.flatMap((call) => (call.sessionId === sessionId ? [call.message.sequence] : []));

describe('makeRecordCopier', () => {
  it("sends each copy's messages one at a time and in order, each with its session's lease, and is done once its seal is acknowledged", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness();
        const { copier } = h;
        expect(copier.done(SESSION)).toBe('none');
        yield* copier.take(SESSION, headLine());
        yield* copier.take(OTHER, headLine(OTHER));
        expect(copier.done(SESSION)).toBe('copying');
        for (let n = 1; n <= 6; n += 1) {
          yield* copier.take(SESSION, eventLine(n));
          yield* copier.take(OTHER, eventLine(n));
          yield* Effect.sleep(Duration.millis(3));
        }
        yield* copier.take(SESSION, doneLine(6));
        yield* copier.end(SESSION);
        yield* until(() => copier.done(SESSION) === 'sealed', 'the seal');
        const numbers = numbersOf(h.calls);
        expect(numbers).toEqual(numbers.map((_, index) => index));
        expect(h.calls.filter((call) => call.sessionId === SESSION).at(-1)?.route).toBe('seal');
        expect(
          h.calls.every((call) => call.lease.runnerId === RUNNER && call.lease.lease === 3),
        ).toBe(true);
        expect(h.mostAtOnce.get(SESSION)).toBe(1);
        // The other session's copy runs on beside it, its own lease on each of its calls.
        expect(copier.done(OTHER)).toBe('copying');
        expect(numbersOf(h.calls, OTHER).length).toBeGreaterThan(0);
        expect(copier.heldBytes()).toBe(0);
        expect(h.logged).toEqual([]);
      }),
    ));

  it('drops the copy of a session that holds no lease, with no call to the cell: a head taken after its lease was released', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({ leased: [] });
        yield* h.copier.take(SESSION, headLine());
        expect(h.copier.done(SESSION)).toBe('dropped');
        yield* h.copier.take(SESSION, eventLine(1));
        yield* h.copier.take(SESSION, doneLine(1));
        yield* h.copier.end(SESSION);
        yield* Effect.sleep(Duration.millis(40));
        expect(h.calls).toEqual([]);
        expect(h.copier.done(SESSION)).toBe('dropped');
        expect(h.logged).toEqual([
          `session ${SESSION}: its record's copy is dropped: its session holds no lease (released, or lost to another runner)`,
        ]);
      }),
    ));

  it('drops a copy whose lease went while it was being sent, never waiting for one', () =>
    run(
      Effect.gen(function* () {
        const book = { forget: () => undefined as void };
        const h = yield* harness({
          // No tick: the copy's own sender finds the lease gone.
          run: false,
          answering: (call) =>
            Effect.sync(() => {
              book.forget();
              return ackOf(call);
            }),
        });
        book.forget = () => {
          h.leases.delete(SESSION);
        };
        yield* h.copier.take(SESSION, headLine());
        yield* h.copier.take(SESSION, eventLine(1));
        yield* h.copier.take(SESSION, doneLine(1));
        yield* h.copier.end(SESSION);
        yield* until(() => h.copier.done(SESSION) === 'dropped', 'the drop');
        // The batch went; the seal, with no lease left, did not.
        expect(numbersOf(h.calls)).toEqual([0]);
        expect(h.logged).toEqual([
          `session ${SESSION}: its record's copy is dropped: its session holds no lease (released, or lost to another runner)`,
        ]);
        yield* Effect.sleep(Duration.millis(40));
        expect(h.calls).toHaveLength(1);
      }),
    ));

  it('sends a message the cell did not answer again, the same text, after the wait, then goes on', () =>
    run(
      Effect.gen(function* () {
        let failures = 2;
        const h = yield* harness({
          answering: (call) =>
            failures-- > 0
              ? Effect.fail(
                  new CellUnreachable({ problem: 'the cell answered batch 503', refused: false }),
                )
              : Effect.succeed(ackOf(call)),
        });
        yield* h.copier.take(SESSION, headLine());
        yield* h.copier.take(SESSION, doneLine(0));
        yield* h.copier.end(SESSION);
        yield* until(() => h.copier.done(SESSION) === 'sealed', 'the seal');
        expect(numbersOf(h.calls)).toEqual([0, 0, 0, 1]);
        const [first, second, third] = h.calls;
        expect(second?.text).toBe(first?.text);
        // 20 ms after the first failure, 40 after the second.
        expect((second?.atMs ?? 0) - (first?.atMs ?? 0)).toBeGreaterThanOrEqual(18);
        expect((third?.atMs ?? 0) - (second?.atMs ?? 0)).toBeGreaterThanOrEqual(38);
      }),
    ));

  it('gives a copy up when one message goes unanswered as often as it may, and sends nothing more of it', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          limits: { sendsMax: 3, retryFirstMs: 5, retryMaxMs: 5 },
          answering: () =>
            Effect.fail(new CellUnreachable({ problem: 'no connection', refused: false })),
        });
        yield* h.copier.take(SESSION, headLine());
        yield* until(() => h.copier.done(SESSION) === 'dropped', 'the give-up');
        expect(numbersOf(h.calls)).toEqual([0, 0, 0]);
        expect(h.logged).toEqual([
          `session ${SESSION}: its record's copy is dropped: its message 0 went 3 times unacknowledged`,
        ]);
        yield* Effect.sleep(Duration.millis(40));
        expect(h.calls).toHaveLength(3);
      }),
    ));

  it('drops the copy when a call says its lease is lost, marks the book, and sends nothing more of it', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          answering: (call) =>
            Effect.succeed(call.message.sequence === 1 ? ('lost' as const) : ackOf(call)),
        });
        yield* h.copier.take(SESSION, headLine());
        yield* until(() => h.calls.length === 1, 'the first batch');
        yield* h.copier.take(SESSION, eventLine(1));
        yield* until(() => h.copier.done(SESSION) === 'dropped', 'the drop');
        expect(h.lost).toEqual([SESSION]);
        yield* h.copier.take(SESSION, eventLine(2));
        yield* h.copier.end(SESSION);
        yield* Effect.sleep(Duration.millis(40));
        expect(numbersOf(h.calls)).toEqual([0, 1]);
        expect(h.copier.done(SESSION)).toBe('dropped');
      }),
    ));

  it('drops the copy when the cell refuses its call (a 400 or a 413), never sending it again', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          answering: () =>
            Effect.fail(
              new CellUnreachable({ problem: 'the cell answered batch 413', refused: true }),
            ),
        });
        yield* h.copier.take(SESSION, headLine());
        yield* until(() => h.copier.done(SESSION) === 'dropped', 'the drop');
        yield* Effect.sleep(Duration.millis(40));
        expect(numbersOf(h.calls)).toEqual([0]);
        expect(h.lost).toEqual([]);
        expect(h.logged).toEqual([
          `session ${SESSION}: its record's copy is dropped: the cell refused the call that carried its message 0, and would refuse it again`,
        ]);
      }),
    ));

  it('drops a copy whose session was let go: nothing more of it is sent, and no seal', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.copier.take(SESSION, headLine());
        yield* until(() => h.calls.length === 1, 'the first batch');
        yield* h.copier.drop(SESSION);
        expect(h.copier.done(SESSION)).toBe('dropped');
        yield* h.copier.take(SESSION, eventLine(1));
        yield* h.copier.end(SESSION);
        yield* Effect.sleep(Duration.millis(40));
        expect(h.calls.map((call) => call.route)).toEqual(['batch']);
        expect(h.lost).toEqual([]);
        expect(h.copier.heldBytes()).toBe(0);
      }),
    ));

  it("takes out of a later line a session's token added to the runner's secrets after its copy began", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.copier.take(SESSION, headLine());
        yield* until(() => h.calls.length === 1, 'the first batch');
        h.secrets.add(SESSION, [RELAY_TOKEN]);
        yield* h.copier.take(SESSION, eventLine(1, `pushed with ${RELAY_TOKEN}`));
        yield* h.copier.end(SESSION);
        yield* until(() => h.copier.done(SESSION) === 'sealed', 'the seal');
        const wire = h.calls.map((call) => call.text).join('\n');
        expect(wire).not.toContain(RELAY_TOKEN);
        expect(wire).toContain('pushed with [redacted]');
        expect(h.log.text()).not.toContain(RELAY_TOKEN);
      }),
    ));

  it('builds a batch once its first line has waited, while it runs', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({ limits: { batchWaitMs: 50 }, run: false });
        yield* h.copier.take(SESSION, headLine());
        yield* Effect.sleep(Duration.millis(80));
        expect(h.calls).toEqual([]);
        yield* Effect.forkScoped(h.copier.run);
        yield* until(() => h.calls.length === 1, 'the first batch');
        expect(numbersOf(h.calls)).toEqual([0]);
      }),
    ));

  it('seals a copy at once at a line it could not read, copy-fell-behind from the break, taking nothing after it', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.copier.take(SESSION, headLine());
        yield* h.copier.take(SESSION, eventLine(1));
        const brokeAtMs = yield* Clock.currentTimeMillis;
        yield* h.copier.broken(SESSION, 'it is not JSON');
        // Sealed before the session ends.
        yield* until(() => h.copier.done(SESSION) === 'sealed', 'the seal');
        yield* h.copier.take(SESSION, eventLine(2));
        yield* h.copier.take(SESSION, doneLine(2));
        yield* h.copier.end(SESSION);
        yield* Effect.sleep(Duration.millis(40));
        const messages = h.calls.map((call) => call.message);
        expect(messages.map((message) => message.type)).toEqual(['record.batch', 'record.seal']);
        expect(
          messages.flatMap((message) => ('part' in message ? message.part.events : [])),
        ).toEqual([{ n: 1, type: 'thread.message', text: 'message 1' }]);
        const seal = messages.at(-1);
        expect(seal).toMatchObject({ end: { cutOff: 'copy-fell-behind' } });
        // Its end is when the copy broke, not when its session ended.
        const endedAtMs =
          seal !== undefined && 'end' in seal
            ? DateTime.toEpochMillis(DateTime.makeUnsafe(seal.end.endedAt))
            : 0;
        expect(endedAtMs).toBeGreaterThanOrEqual(brokeAtMs);
        expect(endedAtMs).toBeLessThanOrEqual(h.calls.at(-1)?.atMs ?? 0);
        expect(h.logged).toEqual([
          `session ${SESSION}: a line of its record could not be read (it is not JSON): its copy takes nothing more, and its seal says copy-fell-behind`,
        ]);
      }),
    ));

  it.each<[string, (call: Call) => RecordAnswer | 'lost']>([
    ['lost', () => 'lost'],
    [
      'a refusal',
      (call) => ({
        type: 'record.refused',
        sessionId: call.sessionId,
        sequence: call.message.sequence,
        reason: 'too big',
      }),
    ],
  ])(
    'never lets an answer to a call made under a lease it lost move the copy of the lease it claimed since: %s',
    (_case, oldAnswer) =>
      run(
        Effect.gen(function* () {
          const answers = Deferred.makeUnsafe<void>();
          const h = yield* harness({
            answering: (call) =>
              call.lease.lease === 3
                ? Deferred.await(answers).pipe(Effect.as(oldAnswer(call)))
                : Effect.succeed(ackOf(call)),
          });
          // Its first batch goes under lease 3, and the cell's answer is slow.
          yield* h.copier.take(SESSION, headLine());
          yield* until(() => h.calls.length === 1, 'the first batch');
          // Lease 3 is lost and the session let go; then claimed again, as a takeover, at 7.
          h.leases.delete(SESSION);
          yield* h.copier.drop(SESSION);
          h.leases.set(SESSION, { runnerId: RUNNER, lease: 7 });
          yield* h.copier.resume(SESSION, { held: 1, bytes: 300, events: 0, appDocuments: 0 });
          yield* h.copier.take(SESSION, eventLine(1));
          // Only now, the new copy's batch built and waiting its turn, does the answer to lease
          // 3's call come.
          yield* until(() => h.copier.heldBytes() > 0, 'the new batch built');
          yield* Effect.sleep(Duration.millis(20));
          yield* Deferred.succeed(answers, undefined);
          yield* h.copier.take(SESSION, doneLine(1));
          yield* h.copier.end(SESSION);
          yield* until(() => h.copier.done(SESSION) !== 'copying', 'the copy over');
          expect(h.copier.done(SESSION)).toBe('sealed');
          expect(h.lost).toEqual([]);
          expect(h.calls.map((call) => [call.lease.lease, call.message.sequence])).toEqual([
            [3, 0],
            [7, 1],
            [7, 2],
          ]);
          expect(h.leases.get(SESSION)).toEqual({ runnerId: RUNNER, lease: 7 });
          expect(h.logged).toContain(
            `session ${SESSION}: an answer about its record's copy under lease 3 came once it held lease 7; it moves nothing`,
          );
        }),
      ),
  );

  it('resumes a copy from where the cell holds it: its first message numbered the point held', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness();
        yield* h.copier.resume(SESSION, { held: 3, bytes: 900, events: 5, appDocuments: 1 });
        expect(h.copier.done(SESSION)).toBe('copying');
        yield* h.copier.take(SESSION, eventLine(6));
        yield* h.copier.take(SESSION, {
          type: 'record-done',
          copy: 'whole',
          events: 6,
          appDocuments: 1,
        });
        yield* h.copier.end(SESSION);
        yield* until(() => h.copier.done(SESSION) === 'sealed', 'the seal');
        expect(numbersOf(h.calls)).toEqual([3, 4]);
        expect(h.calls.at(-1)?.message).toMatchObject({ end: { cutOff: null } });
      }),
    ));
});
