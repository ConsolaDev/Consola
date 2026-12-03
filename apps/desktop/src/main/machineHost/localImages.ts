import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ConversationImage } from '../../shared/machineConversation';

/**
 * A picture on this computer that an agent's answer embeds by its absolute path
 * (`![a screenshot](/tmp/shot.png)`), read for the window that draws the conversation.
 *
 * The path is the agent's text, so it is untrusted: only a regular file that starts as a PNG, JPEG,
 * GIF, WebP, AVIF or BMP does is read, up to `LOCAL_IMAGE_MAX_BYTES`, and only inside the folders
 * the caller names. The folder check comes before the disk is touched, so naming a network mount
 * (`/net/<host>`, `/Volumes/…`) reaches no server, and again on the real path. The type is
 * read from the bytes, never the name. What is read goes to the page as bytes and nowhere else.
 * A few are read at a time, so an answer that embeds many holds little of main's memory.
 */

/** The largest picture drawn. */
export const LOCAL_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const LOCAL_IMAGE_PATH_MAX = 4096;
/** The most read at once. */
export const LOCAL_IMAGE_READS_MAX = 4;

let reading = 0;
const waiting: Array<() => void> = [];

/** Runs `read` once fewer than `LOCAL_IMAGE_READS_MAX` run, in the order asked. */
async function inTurn<T>(read: () => Promise<T>): Promise<T> {
  // A read that ends hands its place to the next, so `reading` counts places, not calls.
  if (reading < LOCAL_IMAGE_READS_MAX) reading += 1;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await read();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else reading -= 1;
  }
}

function inside(file: string, roots: readonly string[]): boolean {
  return roots.some((root) => {
    const relative = path.relative(root, file);
    return (
      relative !== '' &&
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  });
}

const ascii = (bytes: Buffer, from: number, to: number) => bytes.toString('latin1', from, to);

/** The raster type `bytes` start as, or undefined. No SVG: it is a document, not a picture. */
export function rasterTypeOf(bytes: Buffer): string | undefined {
  if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (ascii(bytes, 0, 3) === '\xff\xd8\xff') return 'image/jpeg';
  if (/^GIF8[79]a/.test(ascii(bytes, 0, 6))) return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  if (/^ftypavi[fs]$/.test(ascii(bytes, 4, 12))) return 'image/avif';
  if (ascii(bytes, 0, 2) === 'BM') return 'image/bmp';
  return undefined;
}

/** The picture at `file`, or null when there is none to draw. Never throws. */
export async function readLocalImage(
  file: unknown,
  roots: readonly string[],
): Promise<ConversationImage | null> {
  if (
    typeof file !== 'string' ||
    file.length > LOCAL_IMAGE_PATH_MAX ||
    file.includes('\0') ||
    !path.isAbsolute(file)
  ) {
    return null;
  }
  const named = roots.filter((root) => path.isAbsolute(root)).map((root) => path.resolve(root));
  if (!inside(path.resolve(file), named)) return null;
  return inTurn(() => readPicture(file, named));
}

async function readPicture(
  file: string,
  named: readonly string[],
): Promise<ConversationImage | null> {
  try {
    const realRoots = await Promise.all(named.map((root) => realpath(root).catch(() => root)));
    const real = await realpath(file);
    if (!inside(real, realRoots)) return null;
    // Non-blocking, so opening a pipe nobody writes to does not wait; no link at the end, since
    // the real path has none unless it was swapped.
    const handle = await open(
      real,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const { size } = await handle.stat().then((stat) => (stat.isFile() ? stat : { size: 0 }));
      if (size === 0 || size > LOCAL_IMAGE_MAX_BYTES) return null;
      const head = Buffer.alloc(16);
      await handle.read(head, 0, head.length, 0);
      const type = rasterTypeOf(head);
      if (type === undefined) return null;
      // As long as it was when measured, however much it grows meanwhile.
      const bytes = Buffer.alloc(size);
      let read = 0;
      while (read < size) {
        const { bytesRead } = await handle.read(bytes, read, size - read, read);
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      return { type, bytes: new Uint8Array(bytes.subarray(0, read)) };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
