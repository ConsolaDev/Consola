import * as Schema from 'effect/Schema';
import { describe, expect, it } from 'vite-plus/test';

import { SOCKET_FRAME_MAX_BYTES, socketFrameBytes } from './socketFrameParts.ts';
import {
  TURN_ITEM_IMAGE_CHUNK_MAX_BYTES,
  TurnItemImageChunk,
  TurnItemImageInput,
} from './turnItemImage.ts';

const input = { threadId: 'thread-sprocket', itemId: 'item-sprocket', offset: 0 };

describe('an image of an item', () => {
  it('is named by its item and its place there, never by a path', () => {
    const read = Schema.decodeUnknownSync(TurnItemImageInput);
    expect(read({ ...input, image: { kind: 'viewed' } }).image).toEqual({ kind: 'viewed' });
    expect(read({ ...input, image: { kind: 'output', index: 2 } }).image).toEqual({
      kind: 'output',
      index: 2,
    });
    // A path a client adds goes nowhere: the input has no place for one.
    expect(
      read({ ...input, image: { kind: 'viewed', path: '/etc/passwd' }, path: '/etc/passwd' }),
    ).toEqual({ ...input, image: { kind: 'viewed' } });
    for (const image of [{ kind: 'output' }, { kind: 'output', index: -1 }, { kind: 'path' }]) {
      expect(() => read({ ...input, image })).toThrow();
    }
    expect(() => read({ ...input, image: { kind: 'viewed' }, offset: -1 })).toThrow();
  });

  it('comes in chunks far under what a frame may carry, of a raster type alone', () => {
    const encode = Schema.encodeUnknownSync(TurnItemImageChunk);
    const chunk = { mimeType: 'image/png', sizeBytes: TURN_ITEM_IMAGE_CHUNK_MAX_BYTES };
    const whole = encode({ ...chunk, data: new Uint8Array(TURN_ITEM_IMAGE_CHUNK_MAX_BYTES) });
    expect(socketFrameBytes(JSON.stringify(whole))).toBeLessThan(SOCKET_FRAME_MAX_BYTES / 8);
    for (const data of [new Uint8Array(0), new Uint8Array(TURN_ITEM_IMAGE_CHUNK_MAX_BYTES + 1)]) {
      expect(() => encode({ ...chunk, data })).toThrow();
    }
    expect(() =>
      encode({ ...chunk, mimeType: 'image/svg+xml', data: new Uint8Array(1) }),
    ).toThrow();
    expect(() =>
      encode({ ...chunk, sizeBytes: 10 * 1024 * 1024 + 1, data: new Uint8Array(1) }),
    ).toThrow();
  });
});
