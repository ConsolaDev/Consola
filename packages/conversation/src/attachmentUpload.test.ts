import * as Schema from 'effect/Schema';
import { describe, expect, it } from 'vite-plus/test';

import {
  ATTACHMENT_UPLOAD_CHUNK_MAX_BYTES,
  AttachmentUploadChunk,
  attachmentRefusal,
  ATTACHMENT_MESSAGE_MAX_BYTES,
  attachmentsRefusal,
  messageAttachmentLimitRefusal,
  attachmentSizeText,
  attachmentTypeOf,
} from './attachmentUpload.ts';
import { SOCKET_FRAME_MAX_BYTES, socketFrameBytes } from './socketFrameParts.ts';

const MIB = 1024 * 1024;
const UPLOAD_ID = '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a';

const chunk = (fields: Record<string, unknown>) => ({
  threadId: 'thread-1',
  uploadId: UPLOAD_ID,
  type: 'image',
  name: 'catalog-portal.png',
  mimeType: 'image/png',
  sizeBytes: 3,
  offset: 0,
  data: 'AQID',
  ...fields,
});

const decode = Schema.decodeUnknownResult(AttachmentUploadChunk);
const decodes = (fields: Record<string, unknown>) => decode(chunk(fields))._tag === 'Success';

describe("an upload's chunk", () => {
  it("carries its bytes as base64 and its upload's description", () => {
    const decoded = decode(chunk({}));
    expect(decoded._tag).toBe('Success');
    if (decoded._tag === 'Success') {
      expect(Array.from(decoded.success.data)).toEqual([1, 2, 3]);
    }
  });

  it("is refused past the chunk's cap, which fits a frame many times over", () => {
    const full = 'A'.repeat(Math.ceil(ATTACHMENT_UPLOAD_CHUNK_MAX_BYTES / 3) * 4 + 4);
    expect(decodes({ data: full, sizeBytes: 10 * MIB })).toBe(false);
    const largest = 'A'.repeat(Math.ceil(ATTACHMENT_UPLOAD_CHUNK_MAX_BYTES / 3) * 4 - 4);
    expect(decodes({ data: largest, sizeBytes: 10 * MIB })).toBe(true);
    expect(socketFrameBytes(JSON.stringify(chunk({ data: largest })))).toBeLessThan(
      SOCKET_FRAME_MAX_BYTES / 16,
    );
  });

  it('names an upload by a UUID alone, never a path', () => {
    expect(decodes({ uploadId: '../../etc/passwd' })).toBe(false);
    expect(decodes({ uploadId: UPLOAD_ID.toUpperCase() })).toBe(false);
  });

  it('takes only the image types every provider reads, at most 10 MiB', () => {
    expect(decodes({ mimeType: 'image/svg+xml' })).toBe(false);
    expect(decodes({ mimeType: 'text/html' })).toBe(false);
    expect(decodes({ sizeBytes: 10 * MIB + 1 })).toBe(false);
    expect(decodes({ sizeBytes: 0 })).toBe(false);
  });

  it('takes a file of any type, at most 50 MiB', () => {
    expect(decodes({ type: 'file', mimeType: 'application/pdf', sizeBytes: 50 * MIB })).toBe(true);
    expect(decodes({ type: 'file', mimeType: 'application/pdf', sizeBytes: 50 * MIB + 1 })).toBe(
      false,
    );
  });

  it('refuses a name with a line break or of more than 255 characters', () => {
    expect(decodes({ name: 'a\nb.png' })).toBe(false);
    expect(decodes({ name: 'a\u0000b.png' })).toBe(false);
    expect(decodes({ name: `${'a'.repeat(252)}.png` })).toBe(false);
  });

  it('refuses a name with a line or paragraph separator, or an invisible formatting character', () => {
    // A right-to-left override would show `evil\u202Egnp.exe` as `evilexe.png`.
    for (const name of [
      'evil\u202Egnp.exe',
      'a\u2028b.png',
      'a\u2029b.png',
      'a\u200Bb.png',
      'a\u2066b\u2069.png',
      'a\uFEFFb.png',
    ]) {
      expect(decodes({ name })).toBe(false);
      expect(
        attachmentRefusal({ type: 'image', name, mimeType: 'image/png', sizeBytes: 1 }),
      ).toMatch(/holds a line break or an invisible character/);
    }
    // Quotes and brackets are a name's own: the prompt quotes them (harness-core's
    // `quoteAttachmentName`).
    expect(decodes({ name: 'a "b" [c].png' })).toBe(true);
  });
});

describe('what may be attached', () => {
  it('sends the four raster types as images, anything else as a file', () => {
    expect(attachmentTypeOf('image/png')).toBe('image');
    expect(attachmentTypeOf('IMAGE/JPEG')).toBe('image');
    expect(attachmentTypeOf('image/svg+xml')).toBe('file');
    expect(attachmentTypeOf('application/pdf')).toBe('file');
  });

  it('says an attachment is too large before anything is sent', () => {
    expect(
      attachmentRefusal({
        type: 'image',
        name: 'a.png',
        mimeType: 'image/png',
        sizeBytes: 12 * MIB,
      }),
    ).toBe('"a.png" is too large to attach: it is 12 MiB, and an image can be at most 10 MiB.');
    expect(
      attachmentRefusal({
        type: 'file',
        name: 'dump.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: 51 * MIB,
      }),
    ).toMatch(/too large to attach: it is 51 MiB, and a file can be at most 50 MiB/);
    expect(
      attachmentRefusal({ type: 'file', name: 'empty.txt', mimeType: 'text/plain', sizeBytes: 0 }),
    ).toMatch(/is empty/);
    expect(
      attachmentRefusal({ type: 'image', name: 'a.png', mimeType: 'image/png', sizeBytes: MIB }),
    ).toBeUndefined();
  });

  it("says when a message's images are too large together, or too many", () => {
    const image = {
      type: 'image',
      name: 'a.png',
      mimeType: 'image/png',
      sizeBytes: 10 * MIB,
    } as const;
    expect(attachmentsRefusal(Array.from({ length: 8 }, () => image))).toBeUndefined();
    expect(attachmentsRefusal(Array.from({ length: 9 }, () => image))).toMatch(
      /too large to send together\. Images can total up to 80 MiB/,
    );
    const small = { ...image, sizeBytes: 1 };
    expect(attachmentsRefusal(Array.from({ length: 101 }, () => small))).toMatch(/up to 100 files/);
  });

  it("says when a message's attachments, images and files, are over 128 MiB together", () => {
    const file = {
      type: 'file',
      name: 'a.zip',
      mimeType: 'application/zip',
      sizeBytes: 50 * MIB,
    } as const;
    expect(ATTACHMENT_MESSAGE_MAX_BYTES).toBe(128 * MIB);
    // Six files of 50 MiB pass every rule for one attachment, and not together.
    expect(attachmentsRefusal(Array.from({ length: 6 }, () => file))).toBe(
      'These attachments are too large to send together: they are 300 MiB, and a message can carry at most 128 MiB.',
    );
    // 80 MiB of images and 48 MiB of files are a message's whole, and one byte more is not.
    const image = {
      type: 'image',
      name: 'a.png',
      mimeType: 'image/png',
      sizeBytes: 10 * MIB,
    } as const;
    const whole = [...Array.from({ length: 8 }, () => image), { ...file, sizeBytes: 48 * MIB }];
    expect(attachmentsRefusal(whole)).toBeUndefined();
    expect(messageAttachmentLimitRefusal(whole)).toBeUndefined();
    expect(messageAttachmentLimitRefusal([...whole, { ...file, sizeBytes: 1 }])).toMatch(
      /at most 128 MiB/,
    );
  });

  it('writes a size as a person reads it', () => {
    expect(attachmentSizeText(1)).toBe('1 byte');
    expect(attachmentSizeText(300 * 1024)).toBe('300 KiB');
    expect(attachmentSizeText(12.44 * MIB)).toBe('12.4 MiB');
  });
});
