// @effect-diagnostics nodeBuiltinImport:off - The test writes what the host reads.
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatImageAttachment } from '@consola/conversation';
import { ATTACHMENT_READ_CHUNK_MAX_BYTES } from '@consola/conversation/attachmentRead';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { isThreadAttachmentId, readStoredImage } from './attachmentReads.ts';

const ID = 'sprocket-session-6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'consola-reads-'));
  dirs.push(dir);
  return dir;
};

const png = (size: number) => Uint8Array.from({ length: size }, (_, index) => index % 251);
const image = (sizeBytes: number): ChatImageAttachment => ({
  type: 'image',
  id: ID,
  name: 'catalog-portal.png',
  mimeType: 'image/png',
  sizeBytes,
});

describe('reading a stored image', () => {
  it('answers it a chunk at a time, from the byte asked for', async () => {
    const dir = folder();
    const bytes = png(ATTACHMENT_READ_CHUNK_MAX_BYTES + 100);
    writeFileSync(join(dir, `${ID}.png`), bytes);
    const first = await readStoredImage(dir, image(bytes.length), 0);
    expect(first?.sizeBytes).toBe(bytes.length);
    expect(first?.data).toEqual(bytes.subarray(0, ATTACHMENT_READ_CHUNK_MAX_BYTES));
    const rest = await readStoredImage(dir, image(bytes.length), ATTACHMENT_READ_CHUNK_MAX_BYTES);
    expect(rest?.data).toEqual(bytes.subarray(ATTACHMENT_READ_CHUNK_MAX_BYTES));
  });

  it('answers nothing past its end', async () => {
    const dir = folder();
    writeFileSync(join(dir, `${ID}.png`), png(10));
    expect(await readStoredImage(dir, image(10), 10)).toBeNull();
  });

  it('is none for a missing file, or one of another size than the message says', async () => {
    const dir = folder();
    expect(await readStoredImage(dir, image(10), 0)).toBeNull();
    writeFileSync(join(dir, `${ID}.png`), png(11));
    expect(await readStoredImage(dir, image(10), 0)).toBeNull();
  });

  it('never follows a link', async () => {
    const dir = folder();
    const outside = join(folder(), 'secret.png');
    writeFileSync(outside, png(10));
    symlinkSync(outside, join(dir, `${ID}.png`));
    expect(await readStoredImage(dir, image(10), 0)).toBeNull();
  });
});

describe("an attachment id's thread", () => {
  it('is the one the host stored it for', () => {
    expect(isThreadAttachmentId('sprocket-session', ID)).toBe(true);
    expect(isThreadAttachmentId('another-session', ID)).toBe(false);
    expect(isThreadAttachmentId('sprocket-session', '../sprocket-session')).toBe(false);
  });
});
