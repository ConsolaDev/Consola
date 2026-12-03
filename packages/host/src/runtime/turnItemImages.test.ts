// @effect-diagnostics nodeBuiltinImport:off - It writes images, links, a folder and a FIFO on disk.
import { execFileSync } from 'node:child_process';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TURN_ITEM_IMAGE_CHUNK_MAX_BYTES } from '@consola/conversation/turnItemImage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { readImageFile } from './turnItemImages.ts';

/** What happens just after a path was looked at, before its file is opened. */
let afterLook: (() => Promise<void>) | null = null;
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fsPromises>();
  return {
    ...real,
    lstat: async (path: string) => {
      const found = await real.lstat(path);
      await afterLook?.();
      return found;
    },
  };
});

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const GIF = [...Buffer.from('GIF89a')];
const WEBP = [...Buffer.from('RIFF'), 1, 2, 3, 4, ...Buffer.from('WEBP')];
const SECRET = 'a secret that is no image';

describe('an image file a tool opened', () => {
  let folder = '';
  const at = (name: string) => join(folder, name);
  const write = async (name: string, head: readonly number[], size = 64) => {
    const bytes = new Uint8Array(size);
    bytes.set(head);
    await fsPromises.writeFile(at(name), bytes);
    return bytes;
  };
  beforeEach(async () => {
    folder = await fsPromises.mkdtemp(join(tmpdir(), 'sprocket-images-'));
  });
  afterEach(async () => {
    afterLook = null;
    await fsPromises.rm(folder, { recursive: true, force: true });
  });

  it.each([
    ['image/png', PNG],
    ['image/jpeg', JPEG],
    ['image/gif', GIF],
    ['image/webp', WEBP],
  ])('is served as the %s its bytes are, whatever its name says', async (mimeType, head) => {
    const bytes = await write('notes.txt', head);
    expect(await readImageFile(at('notes.txt'), 0)).toEqual({
      data: bytes,
      mimeType,
      sizeBytes: 64,
    });
  });

  it('comes a chunk at a time', async () => {
    const size = TURN_ITEM_IMAGE_CHUNK_MAX_BYTES + 10;
    const bytes = await write('large.png', PNG, size);
    bytes.fill(7, size - 10);
    await fsPromises.writeFile(at('large.png'), bytes);
    const first = await readImageFile(at('large.png'), 0);
    expect(first?.data).toHaveLength(TURN_ITEM_IMAGE_CHUNK_MAX_BYTES);
    expect(await readImageFile(at('large.png'), TURN_ITEM_IMAGE_CHUNK_MAX_BYTES)).toEqual({
      data: new Uint8Array(10).fill(7),
      mimeType: 'image/png',
      sizeBytes: size,
    });
    expect(await readImageFile(at('large.png'), size)).toBeNull();
  });

  it('is none when its bytes are not an image: text, HTML or SVG under an image name', async () => {
    for (const text of [SECRET, '<html></html>', '<svg xmlns="http://www.w3.org/2000/svg"/>']) {
      await fsPromises.writeFile(at('fake.png'), text);
      expect(await readImageFile(at('fake.png'), 0)).toBeNull();
    }
    // Nor is the rest of a file handed out by asking from past its first bytes.
    expect(await readImageFile(at('fake.png'), 12)).toBeNull();
  });

  it('is none when it is empty or too large', async () => {
    await fsPromises.writeFile(at('empty.png'), '');
    expect(await readImageFile(at('empty.png'), 0)).toBeNull();
    await write('huge.png', PNG);
    await fsPromises.truncate(at('huge.png'), 10 * 1024 * 1024 + 1);
    expect(await readImageFile(at('huge.png'), 0)).toBeNull();
    await fsPromises.truncate(at('huge.png'), 10 * 1024 * 1024);
    expect(await readImageFile(at('huge.png'), 0)).not.toBeNull();
  });

  it('follows a link to the file it leads to, which must be an image too', async () => {
    const bytes = await write('real.png', PNG);
    await fsPromises.symlink(at('real.png'), at('link.png'));
    expect((await readImageFile(at('link.png'), 0))?.data).toEqual(bytes);
    await fsPromises.writeFile(at('secret'), SECRET);
    await fsPromises.symlink(at('secret'), at('secret.png'));
    expect(await readImageFile(at('secret.png'), 0)).toBeNull();
  });

  it('is none for a folder', async () => {
    await fsPromises.mkdir(at('folder.png'));
    expect(await readImageFile(at('folder.png'), 0)).toBeNull();
  });

  it('is none for a FIFO, at once, with no writer to wait for', async () => {
    execFileSync('mkfifo', [at('fifo.png')]);
    expect(await readImageFile(at('fifo.png'), 0)).toBeNull();
  }, 5000);

  it('is not read once it was swapped for a link after it was looked at', async () => {
    await write('real.png', PNG);
    await write('other.png', PNG);
    afterLook = async () => {
      await fsPromises.rm(at('real.png'));
      await fsPromises.symlink(at('other.png'), at('real.png'));
    };
    await expect(readImageFile(at('real.png'), 0)).rejects.toThrow();
  });

  it('is not read once it was swapped for another file after it was looked at', async () => {
    await write('real.png', PNG);
    await write('other.png', PNG);
    afterLook = () => fsPromises.rename(at('other.png'), at('real.png'));
    expect(await readImageFile(at('real.png'), 0)).toBeNull();
  });
});
