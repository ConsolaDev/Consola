// @effect-diagnostics nodeBuiltinImport:off - A follower reaches the host over a Unix socket.
/**
 * Following the session again: the session host's half of a takeover ("Cloud · Design: Shared
 * runner pools", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38).
 * A runner that takes a session over runs `consola-host follow` in the sandbox
 * (`followSessionHost`, its half), which connects to the host's follow socket (`--follow-socket`,
 * made `0600` in a `0700` folder) and writes one line, a `HostFollowRequest`: the point where the
 * cell's copy of the record stands.
 *
 * The host then makes that socket its output in stdout's place, or the last follower's
 * (`HostOutput.switchTo`): the reader before it is let go and closed, and gets nothing more. The
 * follower is told first where the session stands (`linesForNewReader`: `ready`, `status`,
 * `title`, the last `agent-run` report, a `sandbox-link` per port asked), then gets the record
 * from its point (`FollowedRecord.followFrom`) and every line after, until `record-done` and
 * `exit`. One follower at a time holds the output.
 *
 * The socket's reader is untrusted: anything in the sandbox can connect, the agent included. It
 * gets nothing the agent could not read there already (the record is the agent's own
 * conversation), its lines stay untrusted for whoever reads them, and a follower that misbehaves
 * never ends the host. A request is one line of at most `FOLLOW_REQUEST_MAX_BYTES`, within
 * `FOLLOW_REQUEST_WAIT`, read with the protocol's `readHostFollowRequest`; anything else closes
 * the socket, and what it sent is never logged. A follower that took the output and reads nothing
 * holds up the lines written meanwhile, as an undrained stdout would (`hostOutput.ts`), until the
 * next follower or the session's end lets it go; one that goes away is gone. Whoever connects last
 * holds the lines, the agent included (packages/host/AGENTS.md, "Following the session again").
 */
import { connect, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { readHostFollowRequest } from '@consola/runner-protocol';
import type { HostFollowRequest, RecordCopyPoint } from '@consola/runner-protocol';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as FiberSet from 'effect/FiberSet';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import { prepareSocketPath, sealSocket, SocketPathRefused } from '../../adapters/socketPath.ts';
import { errorCode } from './hostOutput.ts';
import type { HostOutput, LineSink } from './hostOutput.ts';
import { linesForNewReader } from './sessionLines.ts';
import type { SessionSpeaker } from './sessionLines.ts';
import type { FollowedRecord } from './stdoutRecord.ts';

const encodeHostLine = (line: unknown): string => `${JSON.stringify(line)}\n`;

/** How long a follower has to write its request once it connects; then its socket is closed. */
export const FOLLOW_REQUEST_WAIT = Duration.seconds(5);

/** The longest request line taken, in bytes: a point takes under a hundred. */
export const FOLLOW_REQUEST_MAX_BYTES = 4096;

/** Connections at once on the follow socket, the follower holding the output among them. */
const FOLLOW_CONNECTIONS_MAX = 16;

/**
 * A follower's socket as the host's output: `gone` once it closes or fails (a write to a follower
 * that went away resolves at once), and `close` ends it at once, dropping what it has not taken.
 */
export const socketSink = (socket: Socket): LineSink => {
  const gone = Deferred.makeUnsafe<string | undefined>();
  let isGone = false;
  const markGone = (error?: unknown) => {
    if (isGone) return;
    isGone = true;
    Deferred.doneUnsafe(gone, Effect.succeed(errorCode(error)));
  };
  socket.on('error', markGone);
  socket.on('close', markGone);
  if (socket.destroyed) markGone();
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
        socket.write(text, (error) => {
          if (error !== null && error !== undefined) markGone(error);
          once();
        });
      } catch (error) {
        markGone(error);
        once();
      }
    },
    gone: Deferred.await(gone),
    close: Effect.sync(() => {
      socket.destroy();
    }),
  };
};

/** Why a follower's socket was closed before it took the output: never what it sent. */
type RequestRefusal = 'late' | 'too long' | 'not a follow request' | 'closed';

type RequestRead = { readonly request: HostFollowRequest } | { readonly refused: RequestRefusal };

/** The request in `bytes`, one line without its newline: UTF-8 JSON the protocol's reader takes. */
const requestIn = (bytes: Uint8Array): RequestRead => {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const read = readHostFollowRequest(JSON.parse(text));
    return read.ok ? { request: read.value } : { refused: 'not a follow request' };
  } catch {
    return { refused: 'not a follow request' };
  }
};

/**
 * A follower's first line, read as it comes and never past `FOLLOW_REQUEST_MAX_BYTES`, within
 * `wait`. What follows the line is never read as anything.
 */
const readRequest = (socket: Socket, wait: Duration.Input): Effect.Effect<RequestRead> =>
  Effect.callback<RequestRead>((resume) => {
    const parts: Uint8Array[] = [];
    let size = 0;
    let finished = false;
    const onData = (chunk: Uint8Array) => {
      const newline = chunk.indexOf(0x0a);
      const part = newline === -1 ? chunk : chunk.subarray(0, newline);
      size += part.length;
      if (size > FOLLOW_REQUEST_MAX_BYTES) return finish({ refused: 'too long' });
      parts.push(part);
      if (newline !== -1) finish(requestIn(Buffer.concat(parts)));
    };
    const onEnd = () => finish({ refused: 'closed' });
    const cleanUp = () => {
      socket.off('data', onData);
      socket.off('end', onEnd);
      socket.off('close', onEnd);
    };
    function finish(read: RequestRead) {
      if (finished) return;
      finished = true;
      cleanUp();
      resume(Effect.succeed(read));
    }
    socket.on('data', onData);
    socket.once('end', onEnd);
    socket.once('close', onEnd);
    return Effect.sync(cleanUp);
  }).pipe(
    Effect.timeoutOrElse({
      duration: wait,
      orElse: () => Effect.succeed<RequestRead>({ refused: 'late' }),
    }),
  );

/**
 * Listens on `socketPath` for followers, in the caller's scope: the socket is made in a `0700`
 * folder (`prepareSocketPath`), which alone guards it until it is sealed `0600` (`sealSocket`) as
 * it listens, and fails with `SocketPathRefused` when it cannot be. A
 * follower's request makes its socket the output: the reader before it is let go (`output.letGo`,
 * so a line in hand to it resumes), then, with no line said meanwhile (`speaker.holdingLines`), the
 * record's printer hands over, the socket becomes the output, it is told where the session stands
 * (`speaker.lines()`), and the record is printed on it again from the request's point
 * (`followFrom`). Closing the scope stops taking followers (the socket is removed, a follower
 * that has not taken over is closed); the one that holds the output keeps it, so the record's end
 * and the `exit` line still reach it.
 */
export const listenForFollowers = (options: {
  readonly socketPath: string;
  readonly speaker: Pick<SessionSpeaker, 'lines' | 'holdingLines'>;
  readonly output: Pick<HostOutput, 'write' | 'switchTo' | 'letGo'>;
  readonly followFrom: FollowedRecord['followFrom'];
  /** `FOLLOW_REQUEST_WAIT` unless a test shortens it. */
  readonly requestWait?: Duration.Input;
}): Effect.Effect<void, SocketPathRefused, Scope.Scope> =>
  Effect.gen(function* () {
    const { socketPath, speaker, output, followFrom } = options;
    const wait = options.requestWait ?? FOLLOW_REQUEST_WAIT;

    // The new reader becomes the output, and is told where the session stands, under the lock no
    // line is said without, so none comes between.
    const tellNewReader = Effect.fn('listenForFollowers.tellNewReader')(function* (
      sink: LineSink,
      taken: () => void,
    ) {
      yield* output.switchTo(sink);
      taken();
      for (const line of linesForNewReader(speaker.lines())) {
        yield* output.write(encodeHostLine(line));
      }
    });

    const follow = (socket: Socket): Effect.Effect<void> => {
      let taken = false;
      return Effect.gen(function* () {
        const read = yield* readRequest(socket, wait);
        if ('refused' in read) {
          yield* Effect.logWarning(
            `A follower's socket was closed before it took the session's lines: its request was ${read.refused === 'closed' ? 'cut off' : read.refused}.`,
          );
          return;
        }
        // What it sends from here is read as nothing.
        socket.on('data', () => {});
        const sink = socketSink(socket);
        // The reader before goes first: a line in hand to it resumes, and the lock is free.
        yield* output.letGo;
        const tookOver = yield* speaker.holdingLines(
          Effect.gen(function* () {
            // A reader switched to meanwhile goes too, so the printer's line in hand resumes.
            yield* output.letGo;
            return yield* followFrom(
              read.request.from,
              tellNewReader(sink, () => {
                taken = true;
              }),
            );
          }),
        );
        if (tookOver) {
          yield* Effect.logInfo(
            "A follower took the session's lines over: they go to it from here, and none to the reader before it.",
          );
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (!taken) socket.destroy();
          }),
        ),
      );
    };

    yield* prepareSocketPath(socketPath);
    // Each connection's follow runs in this scope: closing it closes every one that has not
    // taken the output over.
    const runFork = yield* FiberSet.makeRuntime<never, void, never>();
    yield* Effect.acquireRelease(
      Effect.callback<Server, SocketPathRefused>((resume) => {
        const server = createServer({ allowHalfOpen: true }, (socket) => {
          // Never an unhandled 'error', which would end the host.
          socket.on('error', () => {});
          runFork(follow(socket));
        });
        server.maxConnections = FOLLOW_CONNECTIONS_MAX;
        const refused = (error: Error) =>
          resume(Effect.fail(new SocketPathRefused({ reason: error.message })));
        server.once('error', refused);
        server.listen(socketPath, () => {
          server.off('error', refused);
          // A connection it could not take (EMFILE, say) is logged by its code alone, never with
          // anything a follower sent, and never ends the host.
          server.on('error', (error) => {
            runFork(
              Effect.logWarning(
                `The follow socket could not take a connection: ${errorCode(error) ?? 'an error with no code'}.`,
              ),
            );
          });
          resume(Effect.succeed(server));
        });
      }),
      // Stops taking followers and removes the socket; open connections are this scope's fibers'
      // (or the output's), so their close is never waited for here.
      (server) => Effect.sync(() => server.close()),
    );
    yield* sealSocket(socketPath);
  });

/** `consola-host follow` reached no session host: why, in words that name no point. */
export class FollowFailed extends Schema.TaggedError<FollowFailed>()('FollowFailed', {
  problem: Schema.String,
}) {
  override get message(): string {
    return this.problem;
  }
}

/** Something a follow copies what it reads to: stdout, or a test's stream. */
type FollowOutput = {
  write(chunk: Uint8Array, callback: (error?: Error | null) => void): boolean;
  once(event: 'drain', listener: () => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  off(event: 'error', listener: (error: Error) => void): void;
};

/**
 * `consola-host follow`'s half: connects to the session host's follow socket, writes the request
 * (`{"type":"follow","from":…}`), and copies every byte it reads to `out` (stdout) and nothing
 * else, until the host closes the socket; then it ends, once `out` has taken all of it. Fails with
 * `FollowFailed` when nothing listens at `socketPath`, when the host closes the socket before any
 * byte reached it, or when its output goes away.
 */
export const followSessionHost = (options: {
  readonly socketPath: string;
  readonly from: RecordCopyPoint;
  readonly out?: FollowOutput;
}): Effect.Effect<void, FollowFailed> =>
  Effect.callback<void, FollowFailed>((resume) => {
    const { socketPath } = options;
    const out: FollowOutput = options.out ?? process.stdout;
    const socket = connect({ path: socketPath });
    let connected = false;
    let received = false;
    let closed = false;
    let pending = 0;
    let finished = false;
    const finish = (result: Effect.Effect<void, FollowFailed>) => {
      if (finished) return;
      finished = true;
      out.off('error', outputGone);
      socket.destroy();
      resume(result);
    };
    const settled = () => {
      if (closed && pending === 0) finish(Effect.void);
    };
    function outputGone() {
      finish(Effect.fail(new FollowFailed({ problem: 'its output went away.' })));
    }
    out.on('error', outputGone);
    socket.once('connect', () => {
      connected = true;
      socket.write(`${JSON.stringify({ type: 'follow', from: options.from })}\n`);
    });
    socket.on('data', (chunk: Uint8Array) => {
      received = true;
      pending += 1;
      let more: boolean;
      try {
        more = out.write(chunk, () => {
          pending -= 1;
          settled();
        });
      } catch {
        outputGone();
        return;
      }
      if (!more) {
        socket.pause();
        out.once('drain', () => socket.resume());
      }
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (connected) return; // The close that follows ends it.
      finish(
        Effect.fail(
          new FollowFailed({
            problem:
              error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
                ? `no session host is listening at ${socketPath}.`
                : `cannot reach the session host at ${socketPath}: ${error.code ?? error.message}.`,
          }),
        ),
      );
    });
    socket.once('close', () => {
      closed = true;
      if (!connected) {
        finish(
          Effect.fail(
            new FollowFailed({ problem: `no session host is listening at ${socketPath}.` }),
          ),
        );
        return;
      }
      if (!received) {
        // A host that refused the request, or ended as it was asked, closes before a byte.
        finish(
          Effect.fail(
            new FollowFailed({
              problem: 'the session host closed the socket before it sent anything.',
            }),
          ),
        );
        return;
      }
      settled();
    });
    return Effect.sync(() => {
      finished = true;
      out.off('error', outputGone);
      socket.destroy();
    });
  });
