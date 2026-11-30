import { describe, expect, it } from 'vite-plus/test';

import { parseGrokModelsCliOutput } from './status.ts';

describe('parseGrokModelsCliOutput', () => {
  it('reads each bulleted model, and which is the default', () => {
    const { authenticated, models } = parseGrokModelsCliOutput(
      'You are logged in\n  * grok-4 (default)\n\t- grok-code-fast\n*not-a-bullet\n- \n',
    );
    expect(authenticated).toBe(true);
    expect(models.map(({ slug, isDefault }) => ({ slug, isDefault }))).toEqual([
      { slug: 'grok-4', isDefault: true },
      { slug: 'grok-code-fast', isDefault: undefined },
    ]);
  });

  it('reads no model from a bullet whose line holds a lone carriage return', () => {
    expect(parseGrokModelsCliOutput('* grok-4 (default)\rmore').models).toEqual([]);
  });

  it('reads a long line in time in proportion to it', () => {
    // The expression this replaced split the word every way it could: seconds on this line.
    const line = `*\t!${'!!'.repeat(100_000)}\r!`;
    const start = process.hrtime.bigint();
    expect(parseGrokModelsCliOutput(line).models).toEqual([]);
    expect(Number(process.hrtime.bigint() - start) / 1e6).toBeLessThan(1000);
  });
});
