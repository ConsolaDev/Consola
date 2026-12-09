// @effect-diagnostics nodeBuiltinImport:off - It talks to the host's follow socket as a follower does.
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import type { HostLine, RecordCopyPoint } from '@consola/runner-protocol';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Option from 'effect/Option';
import * as Scope from 'effect/Scope';
import { describe, expect, it } from 'vite-plus/test';
import {
  FOLLOW_REQUEST_WAIT,
  FollowFailed,
  followSessionHost,
  listenForFollowers,
} from './followServer.ts';
import { makeHostOutput } from './hostOutput.ts';
import type { HostOutput, LineSink } from './hostOutput.ts';
import { makeSessionSpeaker } from './sessionLines.ts';
import type { SessionSpeaker } from './sessionLines.ts';
import { encodeHostLine } from './stdoutEvents.ts';

/** Under load a socket's round trip can take a while; nothing here waits this long when it works. */
const WAIT = Duration.seconds(20);
const TEST_TIMEOUT_MS = 60_000;

/** A record line the fake record prints on the new reader once it has been told the session. */
const RECORD_LINE = '{"type":"record-event","event":{"sequence":4}}';

/** Where the cell's copy stands, as a runner that takes the session over sends it. */
const POINT: RecordCopyPoint = { held: 2, bytes: 4096, events: 3, appDocuments: 0 };

const requestFor = (from: RecordCopyPoint) => `${JSON.stringify({ type: 'follow', from })}\n`;

/** A socket path in a short folder of the test's own (a Unix socket's path holds 103 bytes). */
const socketFolder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), 'cfs-'))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
).pipe(Effect.map((dir) => join(dir, 's', 'host.sock')));

/** stdout as the host's first reader: it takes each line at once. */
const takingStdout = () => {
  const taken: string[] = [];
  const sink: LineSink = {
    write: (text, written) => {
      taken.push(text.slice(0, -1));
      written();
    },
    gone: Effect.never,
    close: Effect.void,
  };
  return { sink, taken };
};

/** What the session said before any follower came, in order. */
const SAID_BEFORE: readonly HostLine[] = [
  { type: 'status', status: 'working' },
  { type: 'title', title: 'Sprocket catalog' },
  { type: 'agent-run', state: 'working', summary: 'Reviewing sprocket/catalog-portal#12' },
  { type: 'sandbox-link', port: 3000 },
  { type: 'sandbox-link', port: 5173 },
];

/** The lines a follower is told first, for `SAID_BEFORE` after `ready` on 7420. */
const STATE_LINES = [
  '{"type":"ready","port":7420}',
  '{"type":"status","status":"working"}',
  '{"type":"title","title":"Sprocket catalog"}',
  '{"type":"agent-run","state":"working","summary":"Reviewing sprocket/catalog-portal#12"}',
  '{"type":"sandbox-link","port":3000}',
  '{"type":"sandbox-link","port":5173}',
];

type Host = {
  readonly socketPath: string;
  readonly output: HostOutput;
  readonly speaker: SessionSpeaker;
  readonly stdout: ReturnType<typeof takingStdout>;
  /** Every point a follower's request named, in order. */
  readonly asked: RecordCopyPoint[];
  /** Closes the followers' way in, as the session's end does. */
  readonly closeListener: Effect.Effect<void>;
};

/**
 * A session's output on stdout, what it said (`SAID_BEFORE`), and its follow socket, whose record
 * is a fake: once the new reader has been told the session, it prints `RECORD_LINE` on it.
 */
const listening = (options: { readonly requestWait?: Duration.Input } = {}) =>
  Effect.gen(function* () {
    const socketPath = yield* socketFolder;
    const stdout = takingStdout();
    const output = yield* makeHostOutput(stdout.sink);
    const speaker = yield* makeSessionSpeaker(output);
    yield* speaker.sayReady(7420, { status: 'idle', title: 'New thread' });
    for (const line of SAID_BEFORE) yield* speaker.say(line);
    const asked: RecordCopyPoint[] = [];
    const scope = yield* Scope.make();
    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
    yield* listenForFollowers({
      socketPath,
      speaker,
      output,
      followFrom: (from, newReader) =>
        Effect.gen(function* () {
          asked.push(from);
          yield* newReader;
          yield* output.write(`${RECORD_LINE}\n`);
          return true;
        }),
      requestWait: options.requestWait ?? FOLLOW_REQUEST_WAIT,
    }).pipe(Scope.provide(scope));
    const host: Host = {
      socketPath,
      output,
      speaker,
      stdout,
      asked,
      closeListener: Scope.close(scope, Exit.void),
    };
    return host;
  });

/** A follower as a test sees it: what it read, line by line, and whether the host closed it. */
type Follower = {
  readonly lines: string[];
  readonly closed: Effect.Effect<void>;
  readonly isClosed: () => boolean;
  readonly socket: Socket;
};

/**
 * Connects to the host's follow socket and writes `request` (nothing, when null). With
 * `reads: false` it never reads, as a pipe nobody drains.
 */
const connectFollower = (
  socketPath: string,
  request: string | null,
  options: { readonly reads?: boolean } = {},
) =>
  Effect.acquireRelease(
    Effect.callback<Follower>((resume) => {
      const socket = connect({ path: socketPath });
      const lines: string[] = [];
      const closed = Deferred.makeUnsafe<void>();
      let isClosed = false;
      let buffered = '';
      socket.on('error', () => {});
      socket.on('close', () => {
        isClosed = true;
        Deferred.doneUnsafe(closed, Effect.void);
      });
      if (options.reads === false) socket.pause();
      else {
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => {
          buffered += chunk;
          let newline = buffered.indexOf('\n');
          while (newline !== -1) {
            lines.push(buffered.slice(0, newline));
            buffered = buffered.slice(newline + 1);
            newline = buffered.indexOf('\n');
          }
        });
      }
      socket.once('connect', () => {
        if (request !== null) socket.write(request);
        resume(
          Effect.succeed({
            lines,
            closed: Deferred.await(closed),
            isClosed: () => isClosed,
            socket,
          }),
        );
      });
    }),
    (follower) => Effect.sync(() => follower.socket.destroy()),
  );

const waitFor = (check: () => boolean, what: string) =>
  Effect.gen(function* () {
    while (!check()) yield* Effect.sleep(Duration.millis(10));
  }).pipe(
    Effect.timeoutOrElse({
      duration: WAIT,
      orElse: () => Effect.die(new Error(`timed out waiting for ${what}`)),
    }),
  );

const closedInTime = (follower: Follower) =>
  follower.closed.pipe(
    Effect.timeoutOrElse({
      duration: WAIT,
      orElse: () => Effect.die(new Error('the host never closed the socket')),
    }),
  );

/** Whether `fiber` is still waiting after a moment: a line still in hand. */
const stillWaiting = (fiber: Fiber.Fiber<void>) =>
  Fiber.join(fiber).pipe(Effect.timeoutOption(Duration.millis(100)), Effect.map(Option.isNone));

describe('listenForFollowers', () => {
  it(
    'a request gets where the session stands first, in order, then the record from its point; stdout gets nothing more',
    () =>
      Effect.gen(function* () {
        const host = yield* listening();
        // Only the person's own user may open the socket.
        expect(statSync(host.socketPath).mode & 0o777).toBe(0o600);
        expect(statSync(dirname(host.socketPath)).mode & 0o777).toBe(0o700);
        const stdoutBefore = [...host.stdout.taken];
        expect(stdoutBefore).toEqual([STATE_LINES[0], ...STATE_LINES.slice(1)]);

        const follower = yield* connectFollower(host.socketPath, requestFor(POINT));
        yield* waitFor(() => follower.lines.length >= STATE_LINES.length + 1, 'the state lines');
        expect(follower.lines).toEqual([...STATE_LINES, RECORD_LINE]);
        expect(host.asked).toEqual([POINT]);

        // Every line after goes to the follower, none to stdout, which was let go.
        yield* host.speaker.say({ type: 'status', status: 'idle' });
        yield* waitFor(() => follower.lines.length === STATE_LINES.length + 2, 'the next line');
        expect(follower.lines.at(-1)).toBe('{"type":"status","status":"idle"}');
        expect(host.stdout.taken).toEqual(stdoutBefore);

        // Closing the way in (the session's end) leaves the follower's socket open: its
        // `record-done` and `exit` still reach it.
        yield* host.closeListener;
        expect(existsSync(host.socketPath)).toBe(false);
        yield* host.output.write(`${encodeHostLine({ type: 'exit', reason: 'idle' })}`);
        yield* waitFor(() => follower.lines.at(-1) === '{"type":"exit","reason":"idle"}', 'exit');
        expect(follower.isClosed()).toBe(false);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'a request that never comes is closed after the wait, and stdout keeps the lines',
    () =>
      Effect.gen(function* () {
        const host = yield* listening({ requestWait: Duration.millis(300) });
        const follower = yield* connectFollower(host.socketPath, null);
        yield* closedInTime(follower);
        expect(follower.lines).toEqual([]);
        expect(host.asked).toEqual([]);
        yield* host.speaker.say({ type: 'status', status: 'idle' });
        expect(host.stdout.taken.at(-1)).toBe('{"type":"status","status":"idle"}');
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it.each([
    ['a line that is not JSON', 'follow from the start\n'],
    [
      'a request of another type',
      '{"type":"watch","from":{"held":0,"bytes":0,"events":0,"appDocuments":0}}\n',
    ],
    [
      'a point the reader refuses',
      '{"type":"follow","from":{"held":0,"bytes":0,"events":2,"appDocuments":0}}\n',
    ],
    [
      'a request with a field of its own',
      '{"type":"follow","from":{"held":0,"bytes":0,"events":0,"appDocuments":0},"token":"sprocket"}\n',
    ],
    ['a line past the most a request may take', `{"type":"follow","pad":"${'x'.repeat(8192)}"}\n`],
    ['a line that never ends, past the most a request may take', 'x'.repeat(65_536)],
    ['a socket closed before its line ends', null],
  ])(
    '%s is closed, and stdout keeps the lines',
    (_case, request) =>
      Effect.gen(function* () {
        const host = yield* listening();
        const follower = yield* connectFollower(host.socketPath, request ?? '{"type":"fol');
        if (request === null) follower.socket.end();
        yield* closedInTime(follower);
        expect(follower.lines).toEqual([]);
        expect(host.asked).toEqual([]);
        yield* host.speaker.say({ type: 'status', status: 'idle' });
        expect(host.stdout.taken.at(-1)).toBe('{"type":"status","status":"idle"}');
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'a second follower takes over the same way, and the first one’s socket is closed',
    () =>
      Effect.gen(function* () {
        const host = yield* listening();
        const first = yield* connectFollower(host.socketPath, requestFor(POINT));
        yield* waitFor(() => first.lines.length === STATE_LINES.length + 1, 'the first takeover');

        const later: RecordCopyPoint = { held: 3, bytes: 9000, events: 5, appDocuments: 1 };
        yield* host.speaker.say({ type: 'title', title: 'Sprocket catalog, reviewed' });
        const second = yield* connectFollower(host.socketPath, requestFor(later));
        yield* closedInTime(first);
        yield* waitFor(() => second.lines.length === STATE_LINES.length + 1, 'the second takeover');
        expect(second.lines).toEqual([
          STATE_LINES[0],
          STATE_LINES[1],
          '{"type":"title","title":"Sprocket catalog, reviewed"}',
          ...STATE_LINES.slice(3),
          RECORD_LINE,
        ]);
        expect(host.asked).toEqual([POINT, later]);
        // The first got nothing after the second came.
        expect(first.lines).toEqual([
          ...STATE_LINES,
          RECORD_LINE,
          '{"type":"title","title":"Sprocket catalog, reviewed"}',
        ]);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'a follower that never reads holds up only the lines in hand: the next one takes over, and is told every line said meanwhile',
    () =>
      Effect.gen(function* () {
        const host = yield* listening();
        const stuck = yield* connectFollower(host.socketPath, requestFor(POINT), { reads: false });
        yield* waitFor(() => host.asked.length === 1, 'the first takeover');
        // Far more than the socket holds: it stays in hand, and the line said after it waits.
        const title = `Sprocket catalog ${'é'.repeat(1_000_000)}`;
        const inHand = yield* host.speaker
          .say({ type: 'title', title })
          .pipe(Effect.forkChild({ startImmediately: true }));
        expect(yield* stillWaiting(inHand)).toBe(true);
        const waiting = yield* host.speaker
          .say({ type: 'status', status: 'waiting' })
          .pipe(Effect.forkChild({ startImmediately: true }));
        expect(yield* stillWaiting(waiting)).toBe(true);

        const next = yield* connectFollower(host.socketPath, requestFor(POINT));
        yield* Fiber.join(inHand);
        yield* Fiber.join(waiting);
        // The host closed it: reading what reached it at last, it comes to the end.
        stuck.socket.on('data', () => {});
        stuck.socket.resume();
        yield* closedInTime(stuck);
        yield* waitFor(() => next.lines.length === STATE_LINES.length + 1, 'the takeover');
        expect(next.lines).toEqual([
          STATE_LINES[0],
          '{"type":"status","status":"waiting"}',
          encodeHostLine({ type: 'title', title }).slice(0, -1),
          ...STATE_LINES.slice(3),
          RECORD_LINE,
        ]);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it(
    'a follower that goes away is gone: the lines after it are dropped, and another can take over',
    () =>
      Effect.gen(function* () {
        const host = yield* listening();
        const gone = yield* connectFollower(host.socketPath, requestFor(POINT));
        yield* waitFor(() => gone.lines.length === STATE_LINES.length + 1, 'the takeover');
        gone.socket.destroy();
        yield* closedInTime(gone);
        // Resolves at once whoever reads: nothing holds the host up.
        yield* host.speaker.say({ type: 'status', status: 'idle' }).pipe(
          Effect.timeoutOrElse({
            duration: WAIT,
            orElse: () => Effect.die(new Error('a line waited on a reader that went away')),
          }),
        );
        const next = yield* connectFollower(host.socketPath, requestFor(POINT));
        yield* waitFor(() => next.lines.length === STATE_LINES.length + 1, 'the next takeover');
        expect(next.lines[1]).toBe('{"type":"status","status":"idle"}');
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );
});

/** A stream that keeps everything written to it. */
const collectingStream = () => {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  return { stream, text: () => Buffer.concat(chunks).toString('utf8') };
};

describe('followSessionHost', () => {
  it(
    'sends the request, copies every line the host writes, and ends once the host closes the socket',
    () =>
      Effect.gen(function* () {
        const host = yield* listening();
        const out = collectingStream();
        const following = yield* followSessionHost({
          socketPath: host.socketPath,
          from: POINT,
          out: out.stream,
        }).pipe(Effect.forkChild({ startImmediately: true }));
        yield* waitFor(() => out.text().split('\n').length > STATE_LINES.length + 1, 'the lines');
        expect(host.asked).toEqual([POINT]);
        // The host lets it go, as a newer follower or its end does: the follow ends, 0.
        yield* host.output.letGo;
        yield* Fiber.join(following).pipe(
          Effect.timeoutOrElse({
            duration: WAIT,
            orElse: () => Effect.die(new Error('follow never ended')),
          }),
        );
        expect(out.text()).toBe(`${[...STATE_LINES, RECORD_LINE].join('\n')}\n`);
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it('fails, naming the path, when no session host listens there', () =>
    Effect.gen(function* () {
      const socketPath = yield* socketFolder;
      const out = collectingStream();
      const failed = yield* Effect.flip(
        followSessionHost({ socketPath, from: POINT, out: out.stream }),
      );
      expect(failed).toBeInstanceOf(FollowFailed);
      expect(failed.message).toBe(`no session host is listening at ${socketPath}.`);
      expect(out.text()).toBe('');
    }).pipe(Effect.scoped, Effect.runPromise));

  it(
    'fails when the host closes the socket before sending anything',
    () =>
      Effect.gen(function* () {
        const socketPath = join(dirname(dirname(yield* socketFolder)), 'closing.sock');
        const server = createServer((connection) => connection.end());
        yield* Effect.callback<void>((resume) => {
          server.listen(socketPath, () => resume(Effect.void));
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
        const out = collectingStream();
        const failed = yield* Effect.flip(
          followSessionHost({ socketPath, from: POINT, out: out.stream }),
        );
        expect(failed).toBeInstanceOf(FollowFailed);
        expect(failed.message).toBe('the session host closed the socket before it sent anything.');
        expect(out.text()).toBe('');
      }).pipe(Effect.scoped, Effect.runPromise),
    TEST_TIMEOUT_MS,
  );
});
