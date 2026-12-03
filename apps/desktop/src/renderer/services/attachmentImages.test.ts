import type { ChatAttachment } from '@consola/conversation';
import { ThreadId } from '@consola/conversation';
import { describe, expect, it, vi } from 'vitest';
import { AttachmentImages, MAX_KEPT_IMAGES } from './attachmentImages';

const THREAD = ThreadId.make('thread-1');
const image = (id: string) =>
  ({
    type: 'image',
    id,
    name: 'catalog-portal.png',
    mimeType: 'image/png',
    sizeBytes: 3,
  }) as ChatAttachment;
const bytes = async () => new Uint8Array([1, 2, 3]);

describe("a conversation's images", () => {
  it('reads an image from its thread once, however often it is drawn', async () => {
    const read = vi.fn(bytes);
    const images = new AttachmentImages(read);
    const [first, again] = await Promise.all([
      images.load(THREAD, image('a')),
      images.load(THREAD, image('a')),
    ]);
    expect(read).toHaveBeenCalledExactlyOnceWith(THREAD, image('a'));
    expect(again).toBe(first);
    expect(first?.type).toBe('image/png');
    expect(new Uint8Array(await first!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('answers none for an image that did not come, and asks again the next time', async () => {
    const read = vi.fn(bytes).mockRejectedValueOnce(new Error('Not connected.'));
    const images = new AttachmentImages(read);
    expect(await images.load(THREAD, image('a'))).toBeUndefined();
    expect(await images.load(THREAD, image('a'))).toBeInstanceOf(Blob);
  });

  it('lets the least recently used image go past its limit', async () => {
    const read = vi.fn(bytes);
    const images = new AttachmentImages(read);
    for (let index = 0; index < MAX_KEPT_IMAGES; index += 1) {
      await images.load(THREAD, image(`image-${index}`));
    }
    await images.load(THREAD, image('image-0'));
    await images.load(THREAD, image('one-more'));
    read.mockClear();
    await images.load(THREAD, image('image-0'));
    expect(read).not.toHaveBeenCalled();
    await images.load(THREAD, image('image-1'));
    expect(read).toHaveBeenCalledTimes(1);
  });
});
