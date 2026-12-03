import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LOCAL_IMAGE_MAX_BYTES,
  LOCAL_IMAGE_READS_MAX,
  readLocalImage,
  walkInside,
} from './localImages';
import { pictureHeaderOf } from './pictureSize';

const pngOf = (width: number, height: number) => {
  const size = Buffer.alloc(8);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR', 'latin1'),
    size,
    Buffer.alloc(40, 7),
  ]);
};
const PNG = pngOf(20, 10);

let root: string;
let outside: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-images-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-images-out-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const write = (folder: string, name: string, bytes: Buffer | string) => {
  const file = path.join(folder, name);
  fs.writeFileSync(file, bytes);
  return file;
};

describe('readLocalImage', () => {
  it('reads a picture, its type from its bytes', async () => {
    const file = write(root, 'the shot.jpg', PNG);
    const image = await readLocalImage(file, [root]);
    expect(image?.type).toBe('image/png');
    expect(Buffer.from(image!.bytes).equals(PNG)).toBe(true);
  });

  it('reads no file that is not a raster picture, whatever its name', async () => {
    expect(await readLocalImage(write(root, 'id.png', 'a private key'), [root])).toBeNull();
    expect(await readLocalImage(write(root, 'a.svg', '<svg/>'), [root])).toBeNull();
    expect(await readLocalImage(write(root, 'empty.png', ''), [root])).toBeNull();
  });

  it('reads nothing outside the folders, by path or by link', async () => {
    const file = write(outside, 'shot.png', PNG);
    expect(await readLocalImage(file, [root])).toBeNull();
    const climbing = `${root}/../${path.basename(outside)}/shot.png`;
    expect(await readLocalImage(climbing, [root])).toBeNull();
    const link = path.join(root, 'link.png');
    fs.symlinkSync(file, link);
    expect(await readLocalImage(link, [root])).toBeNull();
    expect(await readLocalImage(link, [root, outside])).not.toBeNull();
    expect(await readLocalImage(file, [])).toBeNull();
  });

  it('reads no folder, missing file, relative path or anything that is not a path', async () => {
    fs.mkdirSync(path.join(root, 'folder.png'));
    for (const file of [
      path.join(root, 'folder.png'),
      path.join(root, 'gone.png'),
      'shot.png',
      `${root}/a\0.png`,
      '',
      7,
      null,
    ]) {
      expect(await readLocalImage(file, [root, '/'])).toBeNull();
    }
  });

  it.runIf(process.platform !== 'win32')('never waits on a pipe', async () => {
    const pipe = path.join(root, 'pipe.png');
    execFileSync('mkfifo', [pipe]);
    expect(await readLocalImage(pipe, [root])).toBeNull();
  });

  it('answers every read of many asked at once, a refused one included', async () => {
    const good = write(root, 'shot.png', PNG);
    const bad = write(root, 'bad.png', 'not a picture');
    const answers = await Promise.all(
      Array.from({ length: LOCAL_IMAGE_READS_MAX * 5 }, (_, index) =>
        readLocalImage(index % 3 === 0 ? bad : good, [root]),
      ),
    );
    expect(answers.map((image) => image !== null)).toEqual(
      answers.map((_, index) => index % 3 !== 0),
    );
    // And every place came back.
    expect(await readLocalImage(good, [root])).not.toBeNull();
  });

  it('reads no picture of too many pixels, however small its file', async () => {
    expect(await readLocalImage(write(root, 'bomb.png', pngOf(30_000, 30_000)), [root])).toBeNull();
    expect(await readLocalImage(write(root, 'wide.png', pngOf(8000, 5000)), [root])).not.toBeNull();
  });

  it('reads nothing larger than the limit', async () => {
    const file = write(root, 'huge.png', PNG);
    fs.truncateSync(file, LOCAL_IMAGE_MAX_BYTES + 1);
    expect(await readLocalImage(file, [root])).toBeNull();
  });
});

describe.runIf(process.platform !== 'win32')('walkInside', () => {
  /** Walks over `links` alone, every other name a plain folder or file; keeps what was looked at. */
  const walk = async (file: string, links: Record<string, string> = {}) => {
    const looked: string[] = [];
    const at = await walkInside(file, ['/home/sprocket', '/tmp', '/private/tmp'], {
      lstat: async (name) => {
        looked.push(name);
        return { isSymbolicLink: () => name in links };
      },
      readlink: async (name) => links[name],
    });
    return { at, looked };
  };
  const reached = (looked: string[]) => looked.filter((name) => name.startsWith('/net'));

  it('follows links that stay inside, the folders’ own included', async () => {
    expect((await walk('/tmp/a/shot.png', { '/tmp': 'private/tmp' })).at).toBe(
      '/private/tmp/a/shot.png',
    );
    expect((await walk('/home/sprocket/l/shot.png', { '/home/sprocket/l': './x/../y' })).at).toBe(
      '/home/sprocket/y/shot.png',
    );
  });

  it('never looks at a network mount a path goes through and comes back from', async () => {
    const { at, looked } = await walk('/net/secret.evil.test/x/../../../home/sprocket/shot.png');
    expect(reached(looked)).toEqual([]);
    expect(at).toBe('/home/sprocket/shot.png');
  });

  it.each([
    ['/home/sprocket/n/secret.evil.test/x.png', { '/home/sprocket/n': '/net' }],
    ['/home/sprocket/n/secret.evil.test/x.png', { '/home/sprocket/n': '../../net' }],
    ['/home/sprocket/n/x.png', { '/home/sprocket/n': '/net/evil.test/../../home/sprocket' }],
  ])('never looks at one behind a link: %s', async (file, links) => {
    const { at, looked } = await walk(file, links);
    expect(reached(looked)).toEqual([]);
    expect(at).toBeNull();
  });

  it('gives up on links that lead to each other', async () => {
    const links = { '/tmp/a': '/tmp/b', '/tmp/b': '/tmp/a' };
    expect((await walk('/tmp/a/shot.png', links)).at).toBeNull();
  });
});

describe('pictureHeaderOf', () => {
  const read = (head: string) => {
    const header = pictureHeaderOf(Buffer.from(head, 'latin1'));
    return header && [header.type, header.width, header.height];
  };

  it.each([
    [
      '\xff\xd8\xff\xe0\0\x04ab\xff\xc4\0\x03c\xff\xc2\0\x0b\x08\x01\0\x02\0abc',
      'image/jpeg',
      512,
      256,
    ],
    ['GIF89a\x02\0\x03\0\0\0\0!\xf9\x01a\0,\0\0\0\0\0\x10\x05\0\0', 'image/gif', 4096, 5],
    ['RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0\x0f\0\0\x07\0\0', 'image/webp', 16, 8],
    ['RIFF\0\0\0\0WEBPVP8L\0\0\0\0\x2f\x0f\xc0\x01\0', 'image/webp', 16, 8],
    ['RIFF\0\0\0\0WEBPVP8 \0\0\0\0abc\x9d\x01\x2a\x10\0\x08\0', 'image/webp', 16, 8],
  ])('%j', (head, type, width, height) => {
    expect(read(head)).toEqual([type, width, height]);
  });

  it('reads a PNG', () => {
    expect(pictureHeaderOf(pngOf(20, 10))).toEqual({ type: 'image/png', width: 20, height: 10 });
  });

  it.each([
    '\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0',
    '\xff\xd8\xff',
    '\xff\xd8\xff\xe0\0\0',
    // A marker with no length, and a scan, before a frame that says it is small.
    '\xff\xd8\xff\xd0\0\x02\xff\xc0\0\x0b\x08\0\x01\0\x01abc',
    '\xff\xd8\xff\xda\0\x02\xff\xc0\0\x0b\x08\0\x01\0\x01abc',
    'GIF89a',
    'GIF89a\x02\0\x03\0\0\0\0!\xf9\xff',
    'RIFF\0\0\0\0WEBPVP8X',
    '<svg xmlns=',
    'BM\0\0',
    '',
  ])('reads nothing from %j', (head) => {
    expect(read(head)).toBeUndefined();
  });
});
