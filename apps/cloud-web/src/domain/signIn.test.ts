import { describe, expect, it } from 'vitest';
import {
  CODE_LENGTH,
  codeDigits,
  emailProblem,
  isWholeCode,
  lastUsedOf,
  nameProblem,
  offeredMethods,
  providersOf,
  SIGN_IN_METHODS,
  waitWords,
} from './signIn';
import type { SignInMethod } from './signIn';

// The page names every way the contract has: a way the API gains fails the typecheck here.
const everyWay: Record<SignInMethod, true> = { google: true, github: true, email: true };

describe('SIGN_IN_METHODS', () => {
  it('is every way the contract has, in the order the page offers them', () => {
    expect([...SIGN_IN_METHODS].sort()).toEqual(Object.keys(everyWay).sort());
    expect(SIGN_IN_METHODS).toEqual(['google', 'github', 'email']);
  });
});

describe('offeredMethods', () => {
  it('keeps the ways the page knows, once each, in its order', () => {
    expect(offeredMethods(['email', 'google', 'github', 'email'])).toEqual([
      'google',
      'github',
      'email',
    ]);
    expect(offeredMethods(['google', 'email'])).toEqual(['google', 'email']);
  });

  it('drops a way the page does not know', () => {
    expect(offeredMethods(['google', 'passkey', 7])).toEqual(['google']);
  });

  it('is Google alone when nothing it knows is left', () => {
    expect(offeredMethods([])).toEqual(['google']);
    expect(offeredMethods(['passkey'])).toEqual(['google']);
  });
});

describe('providersOf', () => {
  it('is the ways that go to another site, in order', () => {
    expect(providersOf(['google', 'github', 'email'])).toEqual(['google', 'github']);
    expect(providersOf(['google', 'email'])).toEqual(['google']);
  });
});

describe('lastUsedOf', () => {
  const offered: SignInMethod[] = ['google', 'github', 'email'];

  it('is the way the cookie names, when it is offered', () => {
    expect(lastUsedOf('github', offered)).toBe('github');
    expect(lastUsedOf('email', offered)).toBe('email');
  });

  it('is null with no cookie, a word the page does not know, or a way not offered here', () => {
    expect(lastUsedOf(null, offered)).toBeNull();
    expect(lastUsedOf('email-otp', offered)).toBeNull();
    expect(lastUsedOf('github', ['google', 'email'])).toBeNull();
  });
});

describe('codeDigits', () => {
  it('keeps the digits of what was typed or pasted', () => {
    expect(codeDigits('482915')).toBe('482915');
    expect(codeDigits('482 915')).toBe('482915');
    expect(codeDigits(' 482-915\n')).toBe('482915');
    expect(codeDigits('48a2')).toBe('482');
  });

  it('keeps at most CODE_LENGTH of them', () => {
    expect(codeDigits('48291577')).toHaveLength(CODE_LENGTH);
  });
});

describe('isWholeCode', () => {
  it('is true only for every digit there', () => {
    expect(isWholeCode('482915')).toBe(true);
    expect(isWholeCode('48291')).toBe(false);
    expect(isWholeCode('48291a')).toBe(false);
  });
});

describe('emailProblem', () => {
  it('asks for an address when there is none', () => {
    expect(emailProblem('')).toBe('Enter your email address.');
    expect(emailProblem('   ')).toBe('Enter your email address.');
  });

  it('shows the shape of one that is not an address', () => {
    for (const input of ['dana', 'dana@', 'dana@acme', '@acme.test', 'da na@acme.test']) {
      expect([input, emailProblem(input)]).toEqual([
        input,
        'Enter an email address like name@company.com.',
      ]);
    }
  });

  it('takes an address, spaces around it aside', () => {
    expect(emailProblem(' dana@acme.test ')).toBeNull();
    expect(emailProblem('dana+cloud@mail.acme.test')).toBeNull();
  });
});

describe('nameProblem', () => {
  it('asks for a name when there is none', () => {
    expect(nameProblem('  ')).toBe('Enter your name.');
    expect(nameProblem('Dana')).toBeNull();
  });
});

describe('waitWords', () => {
  it('is minutes and seconds, rounded up, never below nothing', () => {
    expect(waitWords(30)).toBe('0:30');
    expect(waitWords(4.2)).toBe('0:05');
    expect(waitWords(75)).toBe('1:15');
    expect(waitWords(-3)).toBe('0:00');
  });
});
