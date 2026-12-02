import { describe, expect, it } from 'vitest';
import { createLanes } from './lanes.js';

/** Work that ends when the test says so. */
function held() {
  let end: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    end = resolve;
  });
  return { done, end };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createLanes', () => {
  it('runs a lane’s work one at a time, in order', async () => {
    const run = createLanes(3);
    const order: string[] = [];
    const first = held();
    const one = run('a', async () => {
      order.push('one starts');
      await first.done;
      order.push('one ends');
    });
    const two = run('a', async () => void order.push('two'));
    await settled();
    expect(order).toEqual(['one starts']);
    first.end();
    await Promise.all([one, two]);
    expect(order).toEqual(['one starts', 'one ends', 'two']);
  });

  it('keeps no lane waiting behind another’s work, however much it has', async () => {
    const run = createLanes(2);
    const order: string[] = [];
    const many = Array.from({ length: 5 }, held);
    for (const [index, each] of many.entries()) {
      void run('busy', async () => {
        order.push(`busy ${index}`);
        await each.done;
      });
    }
    await run('other', async () => void order.push('other'));
    expect(order).toEqual(['busy 0', 'other']);
    for (const each of many) each.end();
  });

  it('runs no more lanes at once than it may, each in its turn', async () => {
    const run = createLanes(2);
    const order: string[] = [];
    const ends = new Map(['a', 'b', 'c'].map((lane) => [lane, held()]));
    const runs = [...ends].map(([lane, { done }]) =>
      run(lane, async () => {
        order.push(lane);
        await done;
      }),
    );
    await settled();
    expect(order).toEqual(['a', 'b']);
    ends.get('b')?.end();
    await settled();
    expect(order).toEqual(['a', 'b', 'c']);
    for (const { end } of ends.values()) end();
    await Promise.all(runs);
  });

  it('goes on after work that fails, which only its asker hears', async () => {
    const run = createLanes(1);
    const failed = run('a', () => Promise.reject(new Error('no')));
    const after = run('a', () => Promise.resolve('yes'));
    await expect(failed).rejects.toThrow('no');
    expect(await after).toBe('yes');
  });
});
