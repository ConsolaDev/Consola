import { describe, expect, it } from 'vite-plus/test';

import { modelShortName } from './modelShortName.ts';
import { expectQuick, LONG } from './testing/quick.ts';

describe('modelShortName', () => {
  it.each([
    ['Claude Opus 5.5', ['Claude '], 'Opus 5.5'],
    ['GPT-6.1-Sol', ['GPT-'], '6.1 Sol'],
    ['GPT 6.0 Astra', ['GPT-', 'GPT '], '6.0 Astra'],
    ['Grok 4 Pro', [], undefined],
    ['Claude Opus 5.5', [], 'Opus 5.5'],
    ['NVIDIA: Nemotron 3 Super', [], 'Nemotron 3 Super'],
    ['GPT-5.5', ['GPT-'], undefined],
    ['Gemini 3.1 Pro', ['Gemini '], '3.1 Pro'],
  ] as const)('gives %s on families %j the short name %s', (name, families, expected) => {
    expect(modelShortName(name, families)).toBe(expected);
  });

  it('reads past a parenthetical, but only one closed on its own line', () => {
    expect(modelShortName('Claude Opus 5.5 (1M context)', ['Claude '])).toBe(
      'Opus 5.5 (1M context)',
    );
    expect(modelShortName('Claude 5.5 (latest)', ['Claude '])).toBeUndefined();
    expect(modelShortName('Claude 5.5 (latest\n)', ['Claude '])).toBe('5.5 (latest\n)');
  });

  it('takes time in proportion to a long name of unclosed parentheses', () => {
    const name = `Claude ${'('.repeat(LONG)}`;
    expectQuick(() => expect(modelShortName(name, ['Claude '])).toBe('('.repeat(LONG)));
  });
});
