import { describe, expect, it } from 'vite-plus/test';

import { formatGeneratedBranchName, sanitizeBranchFragment } from './git.ts';
import { expectQuick, LONG } from '../testing/quick.ts';

describe('sanitizeBranchFragment', () => {
  it('drops separators and white space from both ends', () => {
    expect(sanitizeBranchFragment(' ./_- Fix the Catalog Portal! -_/. ')).toBe(
      'fix-the-catalog-portal',
    );
    expect(sanitizeBranchFragment('feature//catalog--portal')).toBe('feature/catalog-portal');
    expect(sanitizeBranchFragment(`${'a'.repeat(63)}-b`)).toBe('a'.repeat(63));
    expect(sanitizeBranchFragment('./-_')).toBe('update');
  });

  it('takes time in proportion to a long run of separators', () => {
    expectQuick(() => expect(sanitizeBranchFragment(`a${' '.repeat(LONG)}b`)).toBe('a-b'));
  });
});

describe('formatGeneratedBranchName', () => {
  it('cleans each part of a static prefix', () => {
    expect(
      formatGeneratedBranchName('Fix it', {
        mode: 'static',
        prefix: '--sprocket--/ team ',
        instructions: '',
      }),
    ).toBe('sprocket/team/fix-it');
  });

  it('takes time in proportion to a long prefix of dashes', () => {
    const prefix = `${'-!'.repeat(LONG)}x`;
    expectQuick(() =>
      expect(
        formatGeneratedBranchName('Fix it', { mode: 'static', prefix, instructions: '' }),
      ).toBe('x/fix-it'),
    );
  });
});
