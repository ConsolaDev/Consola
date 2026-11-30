import type * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Socket from 'effect/socket/Socket';
import { describe, expect, it } from 'vite-plus/test';

import {
  joinSocketFrameParts,
  SOCKET_FRAME_MAX_BYTES,
  SOCKET_JOINED_FRAME_MAX_BYTES,
  socketFrameBytes,
  socketFrameFits,
  splitSocketFrame,
} from './socketFrameParts.ts';

/** A socket whose pulls hand over `batches`, one each, then wait. */
const socketOf = (batches: Array<Arr.NonEmptyReadonlyArray<string>>) =>
  Socket.make({
    reader: Effect.succeed({
      pull: Effect.suspend(() => {
        const next = batches.shift();
        return next === undefined ? Effect.never : Effect.succeed(next);
      }),
      upgrade: () => Effect.void,
    }),
    writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
  });

/** What the joined socket's pulls read of `batches`, or how the pull that failed failed. */
const pullAll = (batches: Array<Arr.NonEmptyReadonlyArray<string>>, maxJoinedBytes?: number) =>
  Effect.gen(function* () {
    const pulls = batches.length;
    const reader = yield* joinSocketFrameParts(socketOf(batches), maxJoinedBytes).reader;
    const read: Array<ReadonlyArray<string | Uint8Array>> = [];
    for (let index = 0; index < pulls; index += 1) {
      const frames = yield* Effect.result(reader.pull);
      if (frames._tag === 'Failure') {
        return { read, failed: frames.failure.reason, again: reader.pull };
      }
      read.push(frames.success);
    }
    return { read, failed: undefined, again: reader.pull };
  }).pipe(Effect.scoped, Effect.runPromise);

const PART_RECEIVED = '{"_tag":"Pong"}';

const utf8Bytes = (frame: string) => new TextEncoder().encode(frame).length;

describe('socketFrameFits', () => {
  it("counts a string's UTF-8 size as the wire carries it", () => {
    for (const unit of ['a', 'é', '€', '😀']) {
      const frame = unit.repeat(1000);
      const bytes = utf8Bytes(frame);
      expect(socketFrameFits(frame, bytes)).toBe(true);
      expect(socketFrameFits(frame, bytes - 1)).toBe(false);
    }
  });

  it('counts a byte frame by its length', () => {
    expect(socketFrameFits(new Uint8Array(10), 10)).toBe(true);
    expect(socketFrameFits(new Uint8Array(11), 10)).toBe(false);
  });

  it('takes a frame at the cap and refuses one byte more', () => {
    expect(SOCKET_FRAME_MAX_BYTES).toBe(16 * 1024 * 1024);
    expect(socketFrameFits('x'.repeat(SOCKET_FRAME_MAX_BYTES))).toBe(true);
    expect(socketFrameFits('x'.repeat(SOCKET_FRAME_MAX_BYTES + 1))).toBe(false);
    // Under the cap in code units, over it in bytes.
    expect(socketFrameFits('€'.repeat(SOCKET_FRAME_MAX_BYTES / 2))).toBe(false);
  });

  it("counts a frame's size as it fits it", () => {
    expect(socketFrameBytes('a€😀')).toBe(utf8Bytes('a€😀'));
    expect(socketFrameBytes(new Uint8Array(7))).toBe(7);
  });

  it('fits every part a long frame is split into', () => {
    const parts = splitSocketFrame('€😀a'.repeat(40_000));
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(socketFrameFits(part, 48 * 1024)).toBe(true);
  });
});

describe('joinSocketFrameParts', () => {
  it("joins a long frame's parts, reading each held-back part as a pong", async () => {
    const frame = JSON.stringify({ sprocket: 'catalog-portal€😀'.repeat(8000) });
    const parts = splitSocketFrame(frame);
    expect(parts.length).toBeGreaterThan(2);
    const { read, failed } = await pullAll([parts, ['{}']]);
    expect(failed).toBeUndefined();
    expect(read[0]).toEqual([...parts.slice(0, -1).map(() => PART_RECEIVED), frame]);
    expect(read[1]).toEqual(['{}']);
  });

  it('joins parts up to the limit, and fails the socket on parts that join past it', async () => {
    const atLimit = await pullAll([['\u001e' + 'x'.repeat(60), 'y'.repeat(40)]], 100);
    expect(atLimit.read).toEqual([[PART_RECEIVED, 'x'.repeat(60) + 'y'.repeat(40)]]);

    // The last part tips it over, or a part before it does: the pull fails with 1009, and so does
    // every pull after it.
    const overTheLimit: Array<Array<Arr.NonEmptyReadonlyArray<string>>> = [
      [['\u001e' + 'x'.repeat(60), 'y'.repeat(41)]],
      [['\u001e' + 'x'.repeat(60)], ['\u001e' + 'x'.repeat(60)], ['y']],
    ];
    for (const batches of overTheLimit) {
      const { failed, again } = await pullAll(batches, 100);
      expect(failed).toMatchObject({ _tag: 'SocketCloseError', code: 1009 });
      const after = await Effect.runPromise(Effect.result(Effect.scoped(again)));
      expect(after._tag).toBe('Failure');
    }
  });

  it("leaves a whole frame to the transport's own cap", async () => {
    const { read, failed } = await pullAll([['z'.repeat(200)]], 100);
    expect(failed).toBeUndefined();
    expect(read).toEqual([['z'.repeat(200)]]);
  });

  it('joins frames larger than one frame may be, up to 64 MiB', () => {
    expect(SOCKET_JOINED_FRAME_MAX_BYTES).toBe(64 * 1024 * 1024);
    expect(SOCKET_JOINED_FRAME_MAX_BYTES).toBeGreaterThan(SOCKET_FRAME_MAX_BYTES);
  });
});
