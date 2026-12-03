import { describe, expect, it } from 'vite-plus/test';

import { workedFor } from './turn.ts';

describe('workedFor', () => {
  it('is whole seconds, then minutes and seconds', () => {
    expect([workedFor(-5), workedFor(900), workedFor(59_900), workedFor(760_000)]).toEqual([
      '0s',
      '0s',
      '59s',
      '12m 40s',
    ]);
  });
});
