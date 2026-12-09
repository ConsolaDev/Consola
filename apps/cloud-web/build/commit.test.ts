import { describe, expect, it } from 'vitest';
import { commitOf } from './commit';

const COMMIT = 'c9499eab7aa1a9e35b3a7e3ab6c1f1b0f6c2d2e4';
const neverAsked = () => {
  throw new Error('git was asked');
};

describe('the commit a build names', () => {
  it('is the one the build is handed, and git is not asked', () => {
    expect(commitOf({ CONSOLA_COMMIT: COMMIT }, neverAsked)).toBe(COMMIT);
    expect(commitOf({ CONSOLA_COMMIT: ` ${COMMIT}\n` }, neverAsked)).toBe(COMMIT);
  });

  it("is git's HEAD when the build is handed none", () => {
    expect(commitOf({}, () => COMMIT)).toBe(COMMIT);
    expect(commitOf({ CONSOLA_COMMIT: '  ' }, () => COMMIT)).toBe(COMMIT);
  });

  it('is empty with neither, so the link names the repository', () => {
    expect(commitOf({}, () => '')).toBe('');
  });

  it('refuses one that is not a whole commit id, rather than name the wrong source', () => {
    for (const wrong of [COMMIT.slice(0, 7), COMMIT.toUpperCase(), `${COMMIT}0`, 'main', 'HEAD']) {
      expect(() => commitOf({ CONSOLA_COMMIT: wrong }, neverAsked), wrong).toThrow(
        /CONSOLA_COMMIT must be the whole id/,
      );
    }
  });
});
