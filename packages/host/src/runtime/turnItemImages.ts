// @effect-diagnostics nodeBuiltinImport:off - The host reads the image a tool opened from disk.
// @effect-diagnostics globalTimers:off - What is kept goes by itself, in no fiber of its own.
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { TURN_ITEM_IMAGE_CHUNK_MAX_BYTES } from '@consola/conversation/turnItemImage';
import type { TurnItemImageChunk } from '@consola/conversation/turnItemImage';
import { IMAGE_SIGNATURE_BYTES, sniffImageType } from '../core/attachmentUpload.ts';
import { outputImageDataOf, readsInside, viewedImagePathOf } from '../core/turnItemImage.ts';

/**
 * The bytes of an image file from `offset`, at most a chunk of them, or null when there is no
 * image to read there: nothing at `path`, a folder, a FIFO or a device, a file that is empty, too
 * large or not PNG, JPEG, GIF or WebP by its first bytes, or an offset past its end.
 *
 * Links are resolved first, then the file they lead to is opened without following one
 * (`O_NOFOLLOW`), and it must be the file that was there when they were resolved: one swapped for
 * a link, or for another file, in between is not read. The type, the size and the bytes all come
 * from that one open file. It is checked to be a regular file before it is opened (opening a device
 * can act on it), and opened without waiting (`O_NONBLOCK`: a FIFO would wait for a writer).
 */
export async function readImageFile(
  path: string,
  offset: number,
): Promise<TurnItemImageChunk | null> {
  const real = await realpath(path);
  const found = await lstat(real);
  if (!found.isFile()) return null;
  const file = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.dev !== found.dev || stat.ino !== found.ino) return null;
    if (!readsInside(stat.size, offset)) return null;
    const read = async (from: number, wanted: number) => {
      const bytes = new Uint8Array(wanted);
      let length = 0;
      while (length < wanted) {
        const { bytesRead } = await file.read(bytes, length, wanted - length, from + length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      return bytes.subarray(0, length);
    };
    const mimeType = sniffImageType(await read(0, Math.min(IMAGE_SIGNATURE_BYTES, stat.size)));
    if (mimeType === null) return null;
    const data = await read(offset, Math.min(TURN_ITEM_IMAGE_CHUNK_MAX_BYTES, stat.size - offset));
    return data.length === 0 ? null : { data, mimeType, sizeBytes: stat.size };
  } finally {
    await file.close();
  }
}

/** An image a tool's result holds, decoded. */
export interface OutputImage {
  readonly bytes: Uint8Array;
  readonly mimeType: TurnItemImageChunk['mimeType'];
}

/** One of the images a tool's result holds, decoded, or null when there is none to read. */
export function outputImageOf(item: OrchestrationV2TurnItem, index: number): OutputImage | null {
  const data = outputImageDataOf(item, index);
  if (data === null) return null;
  const bytes = Uint8Array.from(Buffer.from(data, 'base64'));
  const mimeType = sniffImageType(bytes.subarray(0, IMAGE_SIGNATURE_BYTES));
  return mimeType === null ? null : { bytes, mimeType };
}

/** The bytes of a decoded image from `offset`, as `readImageFile` answers a file's. */
function chunkOf({ bytes, mimeType }: OutputImage, offset: number): TurnItemImageChunk | null {
  if (!readsInside(bytes.length, offset)) return null;
  return {
    data: bytes.subarray(offset, offset + TURN_ITEM_IMAGE_CHUNK_MAX_BYTES),
    mimeType,
    sizeBytes: bytes.length,
  };
}

/** How many images one thread keeps between their chunks, and for how long after the last one. */
export const OUTPUT_IMAGES_KEPT = 4;
const KEPT_MS = 5000;

/**
 * The images of one thread's results that are being read: each is decoded as its first chunk is
 * asked for, and kept until its last one was, or until nobody asked for a few seconds. An image is
 * at most `PROVIDER_SEND_TURN_MAX_IMAGE_BYTES`, so what is kept is bounded.
 */
export class OutputImages {
  /** The one read least recently first. */
  readonly #kept = new Map<string, { image: OutputImage; timer: NodeJS.Timeout }>();

  get size(): number {
    return this.#kept.size;
  }

  /** The image `key` names, when what is asked for is the rest of one that is being read. */
  kept(key: string, offset: number): OutputImage | null {
    return offset === 0 ? null : (this.#kept.get(key)?.image ?? null);
  }

  /** A chunk of `image`, which is kept until its last one was read. */
  chunk(key: string, image: OutputImage, offset: number): TurnItemImageChunk | null {
    this.#forget(key);
    const chunk = chunkOf(image, offset);
    if (chunk !== null && offset + chunk.data.length < image.bytes.length) this.#keep(key, image);
    return chunk;
  }

  #keep(key: string, image: OutputImage): void {
    this.#forget(key);
    const timer = setTimeout(() => this.#forget(key), KEPT_MS);
    timer.unref();
    this.#kept.set(key, { image, timer });
    for (const oldest of this.#kept.keys()) {
      if (this.#kept.size <= OUTPUT_IMAGES_KEPT) break;
      this.#forget(oldest);
    }
  }

  #forget(key: string): void {
    clearTimeout(this.#kept.get(key)?.timer);
    this.#kept.delete(key);
  }
}

/**
 * The image `item`'s tool opened, as its thread's record holds it, or null when there is none to read. A
 * file's path is the item's own, read against the session's folder when it is not whole. A file
 * that cannot be read is none, whatever the reason, so the answer says nothing about it.
 */
export async function readViewedImage(
  item: OrchestrationV2TurnItem,
  offset: number,
  cwd: string,
): Promise<TurnItemImageChunk | null> {
  const path = viewedImagePathOf(item);
  if (path === null) return null;
  return readImageFile(resolve(cwd, path), offset).catch(() => null);
}
