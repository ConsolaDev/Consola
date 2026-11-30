import { describe, expect, it } from 'vite-plus/test';

import { formatDuration } from './formatDuration.ts';

describe('formatDuration', () => {
  it.each([
    [59_000, '59s'],
    [59_500, '1m 0s'],
    [60_000, '1m 0s'],
    [720_000, '12m 0s'],
    [736_000, '12m 16s'],
    [3_600_000, '1h'],
    [3_660_000, '1h 1m 0s'],
  ])('formats %i milliseconds as %s', (durationMs, expected) => {
    expect(formatDuration(durationMs)).toBe(expected);
  });
});
