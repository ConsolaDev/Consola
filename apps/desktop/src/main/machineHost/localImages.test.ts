import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LOCAL_IMAGE_MAX_BYTES,
  LOCAL_IMAGE_READS_MAX,
  rasterTypeOf,
  readLocalImage,
} from './localImages';

const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(40, 7)]);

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

  it('reads nothing larger than the limit', async () => {
    const file = write(root, 'huge.png', PNG);
    fs.truncateSync(file, LOCAL_IMAGE_MAX_BYTES + 1);
    expect(await readLocalImage(file, [root])).toBeNull();
  });
});

describe('rasterTypeOf', () => {
  it.each([
    ['\xff\xd8\xff\xe0', 'image/jpeg'],
    ['GIF89a', 'image/gif'],
    ['RIFF\0\0\0\0WEBPVP8 ', 'image/webp'],
    ['\0\0\0\x1cftypavif', 'image/avif'],
    ['BM\0\0', 'image/bmp'],
    ['<svg xmlns=', undefined],
  ])('%j is %s', (head, type) => {
    expect(rasterTypeOf(Buffer.from(head, 'latin1'))).toBe(type);
  });
});
