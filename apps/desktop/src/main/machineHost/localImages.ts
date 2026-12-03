import { constants } from 'node:fs';
import { lstat, open, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ConversationImage } from '../../shared/machineConversation';
import { pictureHeaderOf, pictureTypeOf } from './pictureSize';

/**
 * A picture on this computer that an agent's answer embeds by its absolute path
 * (`![a screenshot](/tmp/shot.png)`), read for the window that draws the conversation.
 *
 * The path is the agent's text, so it is untrusted: only a regular file that is a PNG, JPEG, GIF or
 * WebP by its bytes is read, up to `LOCAL_IMAGE_MAX_BYTES` and `LOCAL_IMAGE_MAX_PIXELS`, and only
 * inside the folders the caller names. The path is walked one part at a time (`walkInside`) and no
 * part is looked at before it is known to be in, or on the way to, one of those folders: looking
 * at a network mount (`/net/<host>`, `/Volumes/…`), named or behind a link or a `..`, would reach a
 * server of the agent's choosing. What is read goes to the page as bytes and nowhere else. A few
 * are read at a time, so an answer that embeds many holds little of main's memory.
 */

/** The largest picture drawn. */
export const LOCAL_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** The most pixels drawn: four bytes each, as the window decodes it. */
export const LOCAL_IMAGE_MAX_PIXELS = 40_000_000;
/**
 * macOS's `O_NOFOLLOW_ANY` (`sys/fcntl.h`), which Node does not name: no link in any part of the
 * path, so none put there since the walk is followed. Elsewhere, none at its end.
 */
const NO_LINKS = process.platform === 'darwin' ? 0x20_00_00_00 : (constants.O_NOFOLLOW ?? 0);
const LOCAL_IMAGE_PATH_MAX = 4096;
/** The most links followed on the way to a file, as a system's own limit. */
const LINKS_MAX = 40;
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

/** What the walk looks at the disk with: a test hands in its own. */
export interface WalkFs {
  lstat(file: string): Promise<{ isSymbolicLink(): boolean }>;
  readlink(file: string): Promise<string>;
}

/**
 * Where `file` really is, or null when it leaves `folders` on the way. Every part, a link's target
 * and its `..` included, is looked at only when it is in a folder, or on the way to one.
 */
export async function walkInside(
  file: string,
  folders: readonly string[],
  fs: WalkFs = { lstat, readlink },
): Promise<string | null> {
  const start = path.parse(file).root;
  const parts = path.resolve(file).slice(start.length).split(path.sep);
  let at = start;
  let links = 0;
  for (let part = parts.shift(); part !== undefined; part = parts.shift()) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      at = path.dirname(at);
      continue;
    }
    const next = path.join(at, part);
    const known = folders.some((folder) => folder === next || inside(folder, [next]));
    if (!known && !inside(next, folders)) return null;
    if (!(await fs.lstat(next)).isSymbolicLink()) {
      at = next;
      continue;
    }
    links += 1;
    if (links > LINKS_MAX) return null;
    const target = await fs.readlink(next);
    if (path.isAbsolute(target)) at = path.parse(target).root;
    parts.unshift(...target.split(path.sep));
  }
  return inside(at, folders) ? at : null;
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
    // The folders are the caller's own, so they may be followed; the file's path may not.
    const real = await Promise.all(named.map((root) => realpath(root).catch(() => root)));
    const at = await walkInside(file, [...named, ...real]);
    if (at === null) return null;
    // Non-blocking, so opening a pipe nobody writes to does not wait.
    const handle = await open(at, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | NO_LINKS);
    try {
      const { size } = await handle.stat().then((stat) => (stat.isFile() ? stat : { size: 0 }));
      if (size === 0 || size > LOCAL_IMAGE_MAX_BYTES) return null;
      const head = Buffer.alloc(16);
      await handle.read(head, 0, head.length, 0);
      if (pictureTypeOf(head) === undefined) return null;
      // As long as it was when measured, however much it grows meanwhile.
      const bytes = Buffer.alloc(size);
      let read = 0;
      while (read < size) {
        const { bytesRead } = await handle.read(bytes, read, size - read, read);
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      const picture = pictureHeaderOf(bytes.subarray(0, read));
      if (!picture || picture.width * picture.height > LOCAL_IMAGE_MAX_PIXELS) return null;
      return { type: picture.type, bytes: new Uint8Array(bytes.subarray(0, read)) };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
