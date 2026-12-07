import { ThreadId, TurnItemId } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import type { StepImage } from '../timeline/entries.ts';
import { ImageStore, IMAGES_KEPT } from './imageStore.ts';

const imageOf = (index: number): StepImage => ({
  key: `image-${index}`,
  source: { threadId: ThreadId.make('thread'), itemId: TurnItemId.make(`item-${index}`) },
  image: { kind: 'viewed' },
  name: `${index}.png`,
  pending: false,
});
const PNG = new Blob([Uint8Array.of(1)], { type: 'image/png' });
const settled = () => new Promise((resolve) => setTimeout(resolve));

/** A store whose reads are counted, over an app that answers as `answer` says. */
function storeOf(answer: (key: string) => Promise<Blob | undefined> = async () => PNG) {
  const reads: string[] = [];
  const store = new ImageStore((image) => {
    reads.push(image.key);
    return answer(image.key);
  });
  return { store, reads };
}

describe('ImageStore', () => {
  it('reads each image of a growing group once, however many there are', async () => {
    const { store, reads } = storeOf();
    const releases: Array<() => void> = [];
    for (let index = 0; index < 100; index += 1) releases.push(store.hold(imageOf(index)));
    await settled();
    // Held again, as a row does that is drawn once more.
    for (let index = 0; index < 100; index += 1) store.hold(imageOf(index))();
    await settled();
    expect(reads).toHaveLength(100);
    expect(store.stateOf('image-0')).toEqual({ state: 'ready', blob: PNG });
  });

  it('never lets go of one a row draws, and keeps the ones drawn last', async () => {
    const { store, reads } = storeOf();
    const shown = store.hold(imageOf(0));
    const releases = Array.from({ length: 60 }, (_, index) => store.hold(imageOf(index + 1)));
    await settled();
    for (const release of releases) release();
    expect(store.stateOf('image-0')?.state).toBe('ready');
    const kept = Array.from({ length: 60 }, (_, index) => store.stateOf(`image-${index + 1}`));
    expect(kept.filter((state) => state !== undefined)).toHaveLength(IMAGES_KEPT);
    expect(kept.at(-1)?.state).toBe('ready');
    expect(kept[0]).toBeUndefined();
    // Drawn again, what was kept is not read again.
    store.hold(imageOf(60));
    await settled();
    expect(reads).toHaveLength(61);
    shown();
  });

  it('remembers that there is none, and that one failed, while a row draws it', async () => {
    const { store, reads } = storeOf(async (key) => {
      if (key === 'image-1') return undefined;
      if (key === 'image-2') return new Blob(['<svg/>'], { type: 'image/svg+xml' });
      throw new Error('The connection is down.');
    });
    const releases = [1, 2, 3].map((index) => store.hold(imageOf(index)));
    await settled();
    expect([1, 2, 3].map((index) => store.stateOf(`image-${index}`)?.state)).toEqual([
      'none',
      'none',
      'failed',
    ]);
    for (const index of [1, 2, 3]) store.hold(imageOf(index))();
    await settled();
    expect(reads).toHaveLength(3);
    // Drawn anew later, each is asked for again.
    for (const release of releases) release();
    expect(store.stateOf('image-3')).toBeUndefined();
    store.hold(imageOf(3));
    expect(reads).toHaveLength(4);
  });

  it('reads one that failed again when asked, and says so as it changes', async () => {
    let up = false;
    const { store, reads } = storeOf(async () => {
      if (!up) throw new Error('The connection is down.');
      return PNG;
    });
    store.hold(imageOf(1));
    await settled();
    const seen: Array<string | undefined> = [];
    store.subscribe(() => seen.push(store.stateOf('image-1')?.state));
    up = true;
    store.retry(imageOf(1));
    await settled();
    expect(seen).toEqual(['loading', 'ready']);
    // Only one that failed is.
    store.retry(imageOf(1));
    expect(reads).toHaveLength(2);
  });
});
