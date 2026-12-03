// @effect-diagnostics nodeBuiltinImport:off - The host reads the image a tool opened from disk.
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { TURN_ITEM_IMAGE_CHUNK_MAX_BYTES } from '@consola/conversation/turnItemImage';
import type { TurnItemImage, TurnItemImageChunk } from '@consola/conversation/turnItemImage';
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

/** The bytes of an image a tool's result holds, as `readImageFile` answers a file's. */
export function readOutputImage(
  item: OrchestrationV2TurnItem,
  index: number,
  offset: number,
): TurnItemImageChunk | null {
  const data = outputImageDataOf(item, index);
  if (data === null) return null;
  const bytes = Uint8Array.from(Buffer.from(data, 'base64'));
  const mimeType = sniffImageType(bytes.subarray(0, IMAGE_SIGNATURE_BYTES));
  if (mimeType === null || !readsInside(bytes.length, offset)) return null;
  return {
    data: bytes.subarray(offset, offset + TURN_ITEM_IMAGE_CHUNK_MAX_BYTES),
    mimeType,
    sizeBytes: bytes.length,
  };
}

/**
 * One image of `item`, as its thread's record holds it, or null when there is none to read. A
 * file's path is the item's own, read against the session's folder when it is not whole. A file
 * that cannot be read is none, whatever the reason, so the answer says nothing about it.
 */
export async function readTurnItemImage(
  item: OrchestrationV2TurnItem,
  image: TurnItemImage,
  offset: number,
  cwd: string,
): Promise<TurnItemImageChunk | null> {
  if (image.kind === 'output') return readOutputImage(item, image.index, offset);
  const path = viewedImagePathOf(item);
  if (path === null) return null;
  return readImageFile(resolve(cwd, path), offset).catch(() => null);
}
