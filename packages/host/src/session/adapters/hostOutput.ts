/**
 * Where the session host's lines go (`HostLine`s, the record's among them): one reader at a time,
 * stdout first (`stdoutSink`), and a follower after it (`HostOutput.switchTo`).
 *
 * A reader that goes away (a broken pipe, a socket that closed) holds nothing up: the line it held
 * resumes, and every line after it is dropped at once, never queued in Node's buffer. A reader
 * that is there but takes nothing (a pipe nobody drains) holds each writer whose line it has, and
 * so every line queued behind one (the session's lines are said one at a time, `sessionLines.ts`),
 * until the host lets it go (`HostOutput.letGo`), as the record's end does once it has waited for
 * it long enough (`stdoutRecord.ts`, `HOST_END_WRITE_WAIT`).
 */
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';

/** Where the host's lines go: stdout first, a follower after (D4). */
export type LineSink = {
  /** Hands one line's text on; `written` is called once it is (Node's write callback). */
  readonly write: (text: string, written: () => void) => void;
  /**
   * Completes once the reader is gone (a broken pipe, or a socket that closed), with the error's
   * `code` when an error ended it (`errorCode`: `EPIPE`, `EIO`, …).
   */
  readonly gone: Effect.Effect<string | undefined>;
  readonly close: Effect.Effect<void>;
};

export type HostOutput = {
  /** Writes to the current reader; resumes once handed on, or at once once that reader is gone or let go. */
  readonly write: (text: string) => Effect.Effect<void>;
  /** Every later line goes to `sink`; the reader before it is let go (its line in hand resumes). */
  readonly switchTo: (sink: LineSink) => Effect.Effect<void>;
  /** Lets the current reader go with none after it: its line in hand resumes, later lines are dropped. */
  readonly letGo: Effect.Effect<void>;
};

/**
 * How long `record-done` and `exit` wait on a reader that does not read, once the copy's end gave
 * up on it; and how long the copy's end lets a line in hand finish before it lets the reader go.
 */
export const HOST_END_WRITE_WAIT = Duration.seconds(2);

/** A Node error's `code` (`EPIPE`, `EIO`, `EMFILE`, …), never its words: what a log may say of it. */
export const errorCode = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;

/** What `stdoutSink` needs of a stream: `process.stdout`, or a test's own. */
type LineStream = {
  write(text: string, callback: (error?: Error | null) => void): boolean;
  on(event: 'error' | 'close', listener: (error?: Error) => void): void;
};

/** stdout as a sink: an 'error' listener marks it gone (EPIPE and the rest), and nothing throws. */
export const stdoutSink = (stream: LineStream = process.stdout): LineSink => {
  const gone = Deferred.makeUnsafe<string | undefined>();
  let isGone = false;
  // The first error's code is what `gone` says: a 'close' after it says nothing more.
  const markGone = (error?: unknown) => {
    if (isGone) return;
    isGone = true;
    Deferred.doneUnsafe(gone, Effect.succeed(errorCode(error)));
  };
  // With this listener a broken pipe is never an unhandled 'error', which would end the process.
  stream.on('error', markGone);
  stream.on('close', markGone);
  return {
    write: (text, written) => {
      let called = false;
      const once = () => {
        if (called) return;
        called = true;
        written();
      };
      if (isGone) {
        once();
        return;
      }
      try {
        stream.write(text, (error) => {
          if (error !== null && error !== undefined) markGone(error);
          once();
        });
      } catch (error) {
        // A destroyed stream can throw rather than call back: it is gone all the same.
        markGone(error);
        once();
      }
    },
    gone: Deferred.await(gone),
    // stdout is the process's: nothing more is written to it, and it stays open.
    close: Effect.void,
  };
};

/** A reader the output hands lines to, and the writers whose lines it holds. */
type Reader = {
  readonly sink: LineSink;
  /** False once it is gone or let go: no line is handed to it after that. */
  open: boolean;
  /** Each line in hand's resume, called once it is written or the reader goes. */
  readonly inHand: Set<() => void>;
  /** Waits for the reader to go (`LineSink.gone`). */
  watcher: Fiber.Fiber<void> | null;
};

/** No line is handed to `reader` any more, and every line it holds resumes. */
const release = (reader: Reader): void => {
  reader.open = false;
  for (const resume of Array.from(reader.inHand)) resume();
};

export const makeHostOutput = (first: LineSink): Effect.Effect<HostOutput> =>
  Effect.gen(function* () {
    let current: Reader | null = null;

    // `sink` becomes the reader, and is watched until it goes.
    const follow = Effect.fn('HostOutput.follow')(function* (sink: LineSink) {
      const reader: Reader = { sink, open: true, inHand: new Set(), watcher: null };
      current = reader;
      reader.watcher = yield* sink.gone.pipe(
        Effect.andThen((code) =>
          Effect.suspend(() => {
            if (!reader.open) return Effect.void;
            release(reader);
            // The error's code alone (an EIO or EBADF is no EPIPE), never what the reader sent.
            return Effect.logWarning(
              `The host's lines have no reader any more (it went away${code === undefined ? '' : `: ${code}`}): each line after it is dropped.`,
            );
          }),
        ),
        Effect.forkDetach,
      );
    });

    // No line goes to `reader` any more: its line in hand resumes, and it is closed.
    const letGoOf = Effect.fn('HostOutput.letGoOf')(function* (reader: Reader) {
      release(reader);
      if (reader.watcher !== null) yield* Fiber.interrupt(reader.watcher);
      yield* reader.sink.close;
    });

    yield* follow(first);

    const write = (text: string): Effect.Effect<void> =>
      Effect.callback<void>((resume) => {
        const reader = current;
        if (reader === null || !reader.open) {
          resume(Effect.void);
          return;
        }
        let resumed = false;
        const written = () => {
          if (resumed) return;
          resumed = true;
          reader.inHand.delete(written);
          resume(Effect.void);
        };
        reader.inHand.add(written);
        try {
          reader.sink.write(text, written);
        } catch {
          // A sink whose write throws takes no line after it.
          release(reader);
        }
        // An interrupted writer stops waiting; the line, once handed on, is the sink's.
        return Effect.sync(() => {
          reader.inHand.delete(written);
        });
      });

    const output: HostOutput = {
      write,
      switchTo: Effect.fn('HostOutput.switchTo')(function* (sink: LineSink) {
        const before = current;
        yield* follow(sink);
        if (before !== null) yield* letGoOf(before);
      }),
      letGo: Effect.suspend(() => {
        const reader = current;
        current = null;
        return reader === null ? Effect.void : letGoOf(reader);
      }),
    };
    return output;
  });
