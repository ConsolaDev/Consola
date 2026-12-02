/** An archive that is no tar Consola reads. */
export class TarRefused extends Error {}

/** An archive past one of the limits it is read under. */
export class TarTooLarge extends Error {}

/** What one entry of an archive is. A link, a device and the like are all `other`. */
export type TarEntry = {
  path: string;
  kind: 'file' | 'folder' | 'other';
  size: number;
};

/** Takes one file's bytes as they arrive. */
export type TarSink = { write(chunk: Uint8Array): void; end(): void };

export type TarLimits = {
  /** The most bytes of archive, uncompressed. */
  bytes: number;
  /** The most entries, files and folders alike. */
  entries: number;
  /** The longest path, in characters. */
  path: number;
};

const BLOCK = 512;
/** An extended header holds a path and little else: one past this is not read. */
const EXTENDED_MAX = 64 * 1024;

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** A header's field, up to its first NUL. */
function field(header: Uint8Array, start: number, length: number): string {
  const bytes = header.subarray(start, start + length);
  const end = bytes.indexOf(0);
  return text(end === -1 ? bytes : bytes.subarray(0, end));
}

/** A header's octal number. The binary form, for files past 8 GiB, is not one Consola reads. */
function octal(header: Uint8Array, start: number, length: number): number {
  const digits = field(header, start, length).trim();
  if (!/^[0-7]{1,12}$/.test(digits)) throw new TarRefused('a header holds no number');
  return Number.parseInt(digits, 8);
}

/** The header's checksum: its bytes added up, its own field counted as spaces. */
function checksumOf(header: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
  return sum;
}

/** An extended header's records: `<length> <key>=<value>\n`, each length counting its own line. */
function records(bytes: Uint8Array): Map<string, string> {
  const found = new Map<string, string>();
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(0x20, at);
    if (space === -1) throw new TarRefused('an extended header does not read');
    const length = Number(text(bytes.subarray(at, space)));
    if (!Number.isSafeInteger(length) || length <= space - at || at + length > bytes.length) {
      throw new TarRefused('an extended header does not read');
    }
    const record = text(bytes.subarray(space + 1, at + length - 1));
    const equals = record.indexOf('=');
    if (equals > 0) found.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return found;
}

/** Whether a path stays inside the archive: not absolute, with no `.` or `..`, and no NUL. */
function staysInside(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\0')) return false;
  return path.split('/').every((part) => part !== '..' && part !== '.');
}

/**
 * Reads a tar archive as its bytes arrive, keeping no more than a header of it: each entry is
 * offered to `onEntry`, which answers with a sink for a file it wants and null for anything else.
 * Every limit is checked before what it bounds is read, and a path that leaves the archive is
 * refused whole (`TarRefused`), as is an
 * archive past a limit (`TarTooLarge`). Nothing is ever written to a disk, so no link is followed.
 *
 * It reads what `git archive` writes: ustar headers, and pax and GNU headers for long paths.
 */
export function createTarReader(
  limits: TarLimits,
  onEntry: (entry: TarEntry) => TarSink | null,
  onComment: (comment: string) => void = () => {},
): { push(chunk: Uint8Array): void; end(): void } {
  const header = new Uint8Array(BLOCK);
  let filled = 0;
  let total = 0;
  let entries = 0;
  let ended = false;
  /** What is left of the entry's content, and of the padding after it. */
  let content = 0;
  let padding = 0;
  let sink: TarSink | null = null;
  /** An extended header's own content, and what to do with it once it is whole. */
  let extended: { bytes: Uint8Array; at: number; done: (bytes: Uint8Array) => void } | null = null;
  let longPath: string | null = null;
  let paxSize: number | null = null;

  const finishContent = () => {
    if (extended) {
      const { bytes, done } = extended;
      extended = null;
      done(bytes);
    }
    sink?.end();
    sink = null;
  };

  const startContent = (size: number) => {
    content = size;
    padding = (BLOCK - (size % BLOCK)) % BLOCK;
    if (size === 0) finishContent();
  };

  const extend = (size: number, done: (bytes: Uint8Array) => void) => {
    if (size > EXTENDED_MAX) throw new TarRefused('an extended header is too long');
    extended = { bytes: new Uint8Array(size), at: 0, done };
    startContent(size);
  };

  const readHeader = () => {
    if (header.every((byte) => byte === 0)) {
      // Two empty blocks end an archive; nothing after the first is read.
      ended = true;
      return;
    }
    if (octal(header, 148, 8) !== checksumOf(header)) {
      throw new TarRefused('a header does not check');
    }
    const type = String.fromCharCode(header[156] ?? 0);
    const size = octal(header, 124, 12);
    if (type === 'g') {
      extend(size, (bytes) => {
        const comment = records(bytes).get('comment');
        if (comment !== undefined) onComment(comment);
      });
      return;
    }
    if (type === 'x') {
      extend(size, (bytes) => {
        const found = records(bytes);
        longPath = found.get('path') ?? null;
        const named = found.get('size');
        if (named === undefined) return;
        paxSize = Number(named);
        if (!Number.isSafeInteger(paxSize) || paxSize < 0) {
          throw new TarRefused('an extended header does not read');
        }
      });
      return;
    }
    if (type === 'L') {
      extend(size, (bytes) => {
        const end = bytes.indexOf(0);
        longPath = text(end === -1 ? bytes : bytes.subarray(0, end));
      });
      return;
    }
    if (type === 'K') {
      // A link's long target, which is never followed.
      extend(size, () => {});
      return;
    }

    entries += 1;
    if (entries > limits.entries) {
      throw new TarTooLarge(`it holds more than ${limits.entries} files and folders`);
    }
    const prefix = field(header, 345, 155);
    const name = field(header, 0, 100);
    const raw = longPath ?? (prefix === '' ? name : `${prefix}/${name}`);
    const path = raw.endsWith('/') ? raw.slice(0, -1) : raw;
    const length = paxSize ?? size;
    longPath = null;
    paxSize = null;
    if (path.length > limits.path) throw new TarRefused('a path is too long');
    if (!staysInside(path)) throw new TarRefused('a path leaves the archive, or does not read');
    const isFile = type === '0' || type === '\0' || type === '7';
    const kind = isFile ? 'file' : type === '5' ? 'folder' : 'other';
    sink = onEntry({ path, kind, size: kind === 'file' ? length : 0 });
    // Only a file has content to read, but whatever an entry says it holds is skipped past.
    startContent(kind === 'other' && (type === '1' || type === '2') ? 0 : length);
  };

  return {
    push(chunk) {
      total += chunk.length;
      if (total > limits.bytes) throw new TarTooLarge('it is too large');
      let at = 0;
      while (at < chunk.length && !ended) {
        if (content > 0) {
          const part = chunk.subarray(at, at + Math.min(content, chunk.length - at));
          if (extended) {
            extended.bytes.set(part, extended.at);
            extended.at += part.length;
          } else sink?.write(part);
          content -= part.length;
          at += part.length;
          if (content === 0) finishContent();
        } else if (padding > 0) {
          const skipped = Math.min(padding, chunk.length - at);
          padding -= skipped;
          at += skipped;
        } else {
          const part = chunk.subarray(at, at + Math.min(BLOCK - filled, chunk.length - at));
          header.set(part, filled);
          filled += part.length;
          at += part.length;
          if (filled === BLOCK) {
            filled = 0;
            readHeader();
          }
        }
      }
    },
    end() {
      if (content > 0 || filled > 0) throw new TarRefused('it ends early');
    },
  };
}
