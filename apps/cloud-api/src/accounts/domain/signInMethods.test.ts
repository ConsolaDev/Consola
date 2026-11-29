import { describe, expect, it } from 'vitest';
import { offeredSignInMethods, SIGN_IN_METHODS } from './signInMethods.js';

describe('offeredSignInMethods', () => {
  it('is Google alone when nothing else is set up', () => {
    expect(offeredSignInMethods({ github: false, email: false })).toEqual(['google']);
  });

  it('adds each way that is set up, in the page’s order', () => {
    expect(offeredSignInMethods({ github: true, email: false })).toEqual(['google', 'github']);
    expect(offeredSignInMethods({ github: false, email: true })).toEqual(['google', 'email']);
    expect(offeredSignInMethods({ github: true, email: true })).toEqual([...SIGN_IN_METHODS]);
  });
});
