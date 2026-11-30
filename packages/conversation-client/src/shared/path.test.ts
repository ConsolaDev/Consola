import { describe, expect, it } from 'vite-plus/test';

import { fileBasename } from './path.ts';
import { expectQuick, LONG } from '../testing/quick.ts';

describe('fileBasename', () => {
  it('reads the last segment past trailing separators', () => {
    expect(fileBasename('/catalog-portal/src///')).toBe('src');
    expect(fileBasename(String.raw`C:\catalog-portal\src\/`)).toBe('src');
    expect(fileBasename('/catalog-portal/src\\')).toBe('src\\');
    expect(fileBasename('///')).toBe('///');
  });

  it('takes time in proportion to a long run of separators inside the path', () => {
    expectQuick(() => expect(fileBasename(`/a${'/'.repeat(LONG)}b`)).toBe('b'));
    expectQuick(() => expect(fileBasename(`C:\\a${'\\'.repeat(LONG)}b`)).toBe('b'));
  });
});
