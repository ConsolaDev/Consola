import { describe, expect, it } from 'vite-plus/test';

import { movedBy } from './stay.ts';

const laid = (...entries: ReadonlyArray<readonly [key: string, size: number]>) => {
  let end = 0;
  return entries.map(([key, size]) => {
    const start = end;
    end += size;
    return { key, start, end };
  });
};

describe('what the person reads moves', () => {
  const before = laid(['ask', 60], ['steps', 300], ['steer', 60], ['answer', 400]);

  it('by what came or went above it', () => {
    const folded = laid(['ask', 60], ['fold', 30], ['steer', 60], ['answer', 400]);
    expect(movedBy(before, folded, 360)).toBe(-270);
    expect(movedBy(folded, before, 100)).toBe(270);
  });

  it('not by what changes below it', () => {
    const grown = laid(['ask', 60], ['steps', 300], ['steer', 60], ['answer', 900], ['more', 60]);
    expect(movedBy(before, grown, 100)).toBe(0);
  });

  it('by the first entry that is in both, and not at all when none is', () => {
    const gone = laid(['ask', 60], ['fold', 30], ['answer', 400]);
    expect(movedBy(before, gone, 100)).toBe(-330);
    expect(movedBy(before, laid(['other', 10]), 0)).toBe(0);
    expect(movedBy([], before, 0)).toBe(0);
  });
});
