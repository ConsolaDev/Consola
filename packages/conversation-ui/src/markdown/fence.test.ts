import { describe, expect, it } from 'vite-plus/test';

import { readInfo } from './fence.ts';

describe('what a fence says', () => {
  it('reads its language and the file it names', () => {
    for (const [info, language, title] of [
      ['', null, null],
      ['ts', 'ts', null],
      ['ts title="src/search.ts"', 'ts', 'src/search.ts'],
      ["ts filename='a b.ts'", 'ts', 'a b.ts'],
      ['ts file=src/search.ts', 'ts', 'src/search.ts'],
      ['ts src/search.ts', 'ts', 'src/search.ts'],
      ['ts {1,3} showLineNumbers', 'ts', null],
      ['ts:src/search.ts', 'ts', 'src/search.ts'],
      ['src/search.ts', 'ts', 'src/search.ts'],
      ['objective-c', 'objective-c', null],
    ] as const) {
      expect(readInfo(info), info).toEqual({ language, title });
    }
  });

  it('keeps no character that draws nothing or turns the text around it, and no long title', () => {
    expect(readInfo('ts title="a\u202Egnp.exe"').title).toBe('agnp.exe');
    expect(readInfo(`ts title="${'a'.repeat(500)}"`).title).toHaveLength(121);
    expect(readInfo('a'.repeat(500)).language).toHaveLength(31);
  });
});
