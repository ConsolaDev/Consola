// @effect-diagnostics nodeBuiltinImport:off - It hands the output a Node stream of its own.
import { Writable } from 'node:stream';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Logger from 'effect/Logger';
import * as Option from 'effect/Option';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { makeHostOutput, stdoutSink } from './hostOutput.ts';
import type { LineSink } from './hostOutput.ts';

/** A reader that takes each line and never says it was written, as a pipe nobody drains. */
const stuckSink = () => {
  const taken: string[] = [];
  let closed = 0;
  const sink: LineSink = {
    write: (text) => {
      taken.push(text);
    },
    gone: Effect.never,
    close: Effect.sync(() => {
      closed += 1;
    }),
  };
  return { sink, taken, closed: () => closed };
};

/** A reader that writes each line at once. */
const takingSink = () => {
  const taken: string[] = [];
  const sink: LineSink = {
    write: (text, written) => {
      taken.push(text);
      written();
    },
    gone: Effect.never,
    close: Effect.void,
  };
  return { sink, taken };
};

/** A stream nobody reads: it takes its first line and never says it was written. */
const undrainedStream = () => {
  let writes = 0;
  const stream = new Writable({
    write(_chunk, _encoding, _callback) {
      writes += 1;
    },
  });
  return { stream, writes: () => writes };
};

/** A broken pipe, as Node reports one on a write. */
const brokenPipe = () => Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });

/** Whether `fiber` is still waiting after a moment: a line still in hand. */
const stillWaiting = (fiber: Fiber.Fiber<void>) =>
  Fiber.join(fiber).pipe(Effect.timeoutOption(Duration.millis(50)), Effect.map(Option.isNone));

/** Lines on their way, as each test writes them. */
const READY = '{"type":"ready","port":7420}\n';
const STATUS = '{"type":"status","status":"working"}\n';
const TITLE = '{"type":"title","title":"Sprocket catalog"}\n';

/** Uncaught exceptions while a test runs: an 'error' no listener took is one. */
const uncaught: unknown[] = [];
const onUncaught = (error: unknown) => {
  uncaught.push(error);
};
afterEach(() => {
  process.off('uncaughtException', onUncaught);
  expect(uncaught.splice(0)).toEqual([]);
});

describe('makeHostOutput', () => {
  it('hands each line to its reader and resumes once it is written', () =>
    Effect.gen(function* () {
      const reader = takingSink();
      const output = yield* makeHostOutput(reader.sink);
      yield* output.write(READY);
      yield* output.write(STATUS);
      expect(reader.taken).toEqual([READY, STATUS]);
    }).pipe(Effect.runPromise));

  it('a line its reader never takes resumes once the reader is let go, and every line after it is dropped', () =>
    Effect.gen(function* () {
      const reader = stuckSink();
      const output = yield* makeHostOutput(reader.sink);
      const inHand = yield* output.write(READY).pipe(Effect.forkChild);
      expect(yield* stillWaiting(inHand)).toBe(true);

      yield* output.letGo;
      yield* Fiber.join(inHand);
      // Dropped at once, never handed to the reader that was let go, which is closed.
      yield* output.write(STATUS);
      expect(reader.taken).toEqual([READY]);
      expect(reader.closed()).toBe(1);
    }).pipe(Effect.runPromise));

  it('a line its reader never takes resumes when another reader takes over, which gets every line after it', () =>
    Effect.gen(function* () {
      const first = stuckSink();
      const output = yield* makeHostOutput(first.sink);
      const inHand = yield* output.write(READY).pipe(Effect.forkChild);
      expect(yield* stillWaiting(inHand)).toBe(true);

      const next = takingSink();
      yield* output.switchTo(next.sink);
      yield* Fiber.join(inHand);
      yield* output.write(STATUS);
      yield* output.write(TITLE);
      expect(first.taken).toEqual([READY]);
      expect(first.closed()).toBe(1);
      expect(next.taken).toEqual([STATUS, TITLE]);
    }).pipe(Effect.runPromise));
});

describe('stdoutSink', () => {
  it('a broken pipe: the line in hand resumes at once, no line after it reaches the stream, and nothing throws', () =>
    Effect.gen(function* () {
      const { stream, writes } = undrainedStream();
      const output = yield* makeHostOutput(stdoutSink(stream));
      const inHand = yield* output.write(READY).pipe(Effect.forkChild);
      expect(yield* stillWaiting(inHand)).toBe(true);
      expect(writes()).toBe(1);

      // A stream's 'error' with no listener is thrown; the sink's listener takes it.
      expect(() => stream.emit('error', brokenPipe())).not.toThrow();
      yield* Fiber.join(inHand);
      yield* output.write(STATUS);
      yield* output.write(TITLE);
      expect(writes()).toBe(1);
    }).pipe(Effect.runPromise));

  it('a stream destroyed by a broken pipe: its error reaches no one as unhandled, and later lines resume at once', () =>
    Effect.gen(function* () {
      process.on('uncaughtException', onUncaught);
      const { stream, writes } = undrainedStream();
      const output = yield* makeHostOutput(stdoutSink(stream));
      const inHand = yield* output.write(READY).pipe(Effect.forkChild);
      expect(yield* stillWaiting(inHand)).toBe(true);

      // Node emits a destroyed stream's 'error' on a later tick, as it does for EPIPE.
      stream.destroy(brokenPipe());
      yield* Fiber.join(inHand);
      yield* output.write(STATUS);
      yield* Effect.sleep(Duration.millis(20));
      expect(writes()).toBe(1);
      expect(stream.destroyed).toBe(true);
    }).pipe(Effect.runPromise));

  it('says which error took the reader away, by its code alone: an EIO reads as no EPIPE', () =>
    Effect.gen(function* () {
      const logged: string[] = [];
      const capture = Logger.make(({ message }) => {
        logged.push((Array.isArray(message) ? message : [message]).map(String).join(' '));
      });
      yield* Effect.gen(function* () {
        const { stream } = undrainedStream();
        const output = yield* makeHostOutput(stdoutSink(stream));
        const inHand = yield* output.write(READY).pipe(Effect.forkChild);
        expect(yield* stillWaiting(inHand)).toBe(true);
        stream.emit('error', Object.assign(new Error('read EIO sprocket-detail'), { code: 'EIO' }));
        yield* Fiber.join(inHand);
        while (logged.length === 0) yield* Effect.sleep(Duration.millis(5));
      }).pipe(Effect.provide(Logger.layer([capture])), Effect.timeout(Duration.seconds(5)));
      expect(logged).toEqual([
        "The host's lines have no reader any more (it went away: EIO): each line after it is dropped.",
      ]);
    }).pipe(Effect.runPromise));

  it('a stream whose write throws is gone: the write resumes, nothing throws, and no line after it is tried', () =>
    Effect.gen(function* () {
      let tried = 0;
      const stream = {
        write: () => {
          tried += 1;
          throw new Error('This socket has been ended by the other party');
        },
        on: () => undefined,
      };
      const output = yield* makeHostOutput(stdoutSink(stream));
      yield* output.write(READY);
      yield* output.write(STATUS);
      expect(tried).toBe(1);
    }).pipe(Effect.runPromise));
});
