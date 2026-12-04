/**
 * A picture's type and size, read from its header and never its name: a few kilobytes of file can
 * declare billions of pixels, which would fill a window's memory as it is decoded. Only PNG, JPEG,
 * GIF and WebP, whose headers say it plainly; no SVG, which is a document.
 */

export interface PictureHeader {
  type: string;
  width: number;
  height: number;
}

const ascii = (bytes: Buffer, from: number, to: number) => bytes.toString('latin1', from, to);

/** The type `bytes` start as, or undefined. */
export function pictureTypeOf(bytes: Buffer): string | undefined {
  if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (ascii(bytes, 0, 3) === '\xff\xd8\xff') return 'image/jpeg';
  if (/^GIF8[79]a/.test(ascii(bytes, 0, 6))) return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

type Size = [width: number, height: number];

function pngSize(bytes: Buffer): Size | undefined {
  if (ascii(bytes, 12, 16) !== 'IHDR') return undefined;
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

/** The segments a JPEG may hold before its frame, each with a length: tables, APPn and a comment. */
const isJpegSegment = (marker: number) =>
  [0xc4, 0xcc, 0xdb, 0xdd, 0xfe].includes(marker) || (marker >= 0xe0 && marker <= 0xef);

function jpegSize(bytes: Buffer): Size | undefined {
  let at = 2;
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1; // Padding.
      continue;
    }
    // A frame's start, less the three markers of its range that are tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
    }
    // Any other has no length, or a scan's data after it, which a decoder would read differently.
    if (!isJpegSegment(marker)) return undefined;
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2) return undefined;
    at += 2 + length;
  }
  return undefined;
}

/** The larger of the screen and its first frame, which a decoder may grow the screen to. */
function gifSize(bytes: Buffer): Size | undefined {
  const screen: Size = [bytes.readUInt16LE(6), bytes.readUInt16LE(8)];
  const flags = bytes.readUInt8(10);
  let at = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  while (bytes.readUInt8(at) === 0x21) {
    at += 2;
    while (bytes.readUInt8(at) !== 0) at += 1 + bytes.readUInt8(at);
    at += 1;
  }
  if (bytes.readUInt8(at) !== 0x2c) return undefined;
  const right = bytes.readUInt16LE(at + 1) + bytes.readUInt16LE(at + 5);
  const bottom = bytes.readUInt16LE(at + 3) + bytes.readUInt16LE(at + 7);
  return [Math.max(screen[0], right), Math.max(screen[1], bottom)];
}

function webpSize(bytes: Buffer): Size | undefined {
  switch (ascii(bytes, 12, 16)) {
    case 'VP8X':
      return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
    case 'VP8L': {
      const bits = bytes.readUInt32LE(21);
      return [(bits & 0x3f_ff) + 1, ((bits >>> 14) & 0x3f_ff) + 1];
    }
    case 'VP8 ':
      return [bytes.readUInt16LE(26) & 0x3f_ff, bytes.readUInt16LE(28) & 0x3f_ff];
    default:
      return undefined;
  }
}

const SIZES: Record<string, (bytes: Buffer) => Size | undefined> = {
  'image/png': pngSize,
  'image/jpeg': jpegSize,
  'image/gif': gifSize,
  'image/webp': webpSize,
};

/** The picture `bytes` hold, or undefined when their header does not say its size. */
export function pictureHeaderOf(bytes: Buffer): PictureHeader | undefined {
  const type = pictureTypeOf(bytes);
  if (type === undefined) return undefined;
  try {
    const size = SIZES[type](bytes);
    if (size === undefined || size[0] === 0 || size[1] === 0) return undefined;
    return { type, width: size[0], height: size[1] };
  } catch {
    // Cut off before its size.
    return undefined;
  }
}
