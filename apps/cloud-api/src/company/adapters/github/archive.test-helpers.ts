import { gzipSync } from 'node:zlib';

/** One entry of a test's archive: a file's content, or another kind of entry by its tar type. */
export type ArchiveEntry = {
  path: string;
  content?: string | Uint8Array;
  /** A tar type flag: `0` a file (the default), `1` a hard link, `2` a symbolic link, `5` a folder. */
  type?: string;
  linkTo?: string;
};

const BLOCK = 512;

/** A ustar header, with its checksum. */
function headerOf(path: string, type: string, size: number, linkTo = ''): Buffer {
  const header = Buffer.alloc(BLOCK);
  header.write(path, 0, 100);
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  header.write('00000000000\0', 136);
  header.write(' '.repeat(8), 148);
  header.write(type, 156);
  header.write(linkTo, 157, 100);
  header.write('ustar\0', 257);
  header.write('00', 263);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return header;
}

function blocks(path: string, type: string, content: Uint8Array, linkTo?: string): Buffer[] {
  const padding = (BLOCK - (content.length % BLOCK)) % BLOCK;
  return [
    headerOf(path, type, content.length, linkTo),
    Buffer.from(content),
    Buffer.alloc(padding),
  ];
}

/** One pax record, whose length counts its own digits. */
function record(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(rest);
  while (Buffer.byteLength(`${length}${rest}`) !== length) {
    length = Buffer.byteLength(`${length}${rest}`);
  }
  return `${length}${rest}`;
}

/** A tar archive of exactly these entries, with a pax header for a path past a ustar's 100. */
export function tarOf(entries: readonly ArchiveEntry[], comment?: string): Buffer {
  const parts: Buffer[] = [];
  if (comment !== undefined) {
    parts.push(...blocks('pax_global_header', 'g', Buffer.from(record('comment', comment))));
  }
  for (const { path, content = '', type = '0', linkTo } of entries) {
    const bytes = typeof content === 'string' ? Buffer.from(content) : content;
    if (Buffer.byteLength(path) > 100) {
      parts.push(...blocks('pax_header', 'x', Buffer.from(record('path', path))));
    }
    parts.push(...blocks(path.slice(0, 100), type, bytes, linkTo));
  }
  return Buffer.concat([...parts, Buffer.alloc(BLOCK * 2)]);
}

/**
 * A repository at a commit, as GitHub's archive of it: gzipped, everything inside one folder of
 * GitHub's own, and the commit in a comment.
 */
export function archiveOf(
  sha: string,
  files: Record<string, string | Uint8Array> | readonly ArchiveEntry[],
): Buffer {
  const entries = Array.isArray(files)
    ? (files as readonly ArchiveEntry[])
    : Object.entries(files).map(([path, content]) => ({ path, content }));
  const inFolder = entries.map((entry) => ({ ...entry, path: `sprocket-${sha}/${entry.path}` }));
  return gzipSync(tarOf([{ path: `sprocket-${sha}/`, type: '5' }, ...inFolder], sha));
}
