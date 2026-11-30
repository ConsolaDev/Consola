import { describe, expect, it } from 'vite-plus/test';

import { appendReplayImageEmbeds } from './CodexAdapterV2.testkit.ts';

describe('appendReplayImageEmbeds', () => {
  it('appends an embed for each saved image the reply does not already embed', () => {
    expect(
      appendReplayImageEmbeds('Here: ![chart](</tmp/a.png>) and ![x](<', [
        '/tmp/a.png',
        '/tmp/b.png',
        '/tmp/b.png',
      ]),
    ).toBe('Here: ![chart](</tmp/a.png>) and ![x](<\n\n![](</tmp/b.png>)');
    expect(appendReplayImageEmbeds('', ['/tmp/a.png'])).toBe('![](</tmp/a.png>)');
  });

  it('reads a long reply in time in proportion to it', () => {
    // The expression this replaced read to the end from every `![`: seconds on these.
    for (const reply of [
      '!['.repeat(100_000),
      '![](<'.repeat(100_000),
      '![](<=>'.repeat(100_000),
    ]) {
      const start = process.hrtime.bigint();
      expect(appendReplayImageEmbeds(reply, [])).toBe(reply);
      expect(Number(process.hrtime.bigint() - start) / 1e6).toBeLessThan(1000);
    }
  });
});
