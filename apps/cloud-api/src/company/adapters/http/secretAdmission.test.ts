import { timingSafeEqual } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { secretAdmission } from './secretAdmission.js';

// The comparison itself is watched: every refusal must compare two hashes of one length, so how
// long it takes says nothing of what was presented.
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

const SECRET = 'sprocket-relay-secret-0123456789abcdef';

beforeEach(() => {
  vi.mocked(timingSafeEqual).mockClear();
});

describe('secretAdmission', () => {
  it('admits `Bearer <secret>` alone', () => {
    const admits = secretAdmission(SECRET);
    expect(admits(`Bearer ${SECRET}`)).toBe(true);
    expect(admits(`bearer ${SECRET}`)).toBe(true);
    for (const presented of [
      undefined,
      '',
      SECRET,
      `Basic ${SECRET}`,
      'Bearer ',
      'Bearer short',
      `Bearer ${SECRET}x`,
      `Bearer ${SECRET.repeat(40)}`,
    ]) {
      expect([presented, admits(presented)]).toEqual([presented, false]);
    }
  });

  it('compares two SHA-256 hashes in constant time, whatever was presented', () => {
    const admits = secretAdmission(SECRET);
    const presented = [
      undefined,
      'Bearer short',
      `Bearer ${SECRET.repeat(40)}`,
      `Bearer ${SECRET}`,
    ];
    for (const each of presented) admits(each);
    const calls = vi.mocked(timingSafeEqual).mock.calls;
    expect(calls).toHaveLength(presented.length);
    for (const [a, b] of calls) {
      expect([(a as Buffer).length, (b as Buffer).length]).toEqual([32, 32]);
    }
  });

  it('admits nothing with no secret configured', () => {
    const admits = secretAdmission(null);
    expect(admits(`Bearer ${SECRET}`)).toBe(false);
    expect(admits('Bearer ')).toBe(false);
    expect(secretAdmission([])(`Bearer ${SECRET}`)).toBe(false);
  });

  it('admits each of a list of secrets, comparing against every one each time', () => {
    const previous = 'sprocket-runner-secret-previous-0123456789';
    const admits = secretAdmission([SECRET, previous]);
    expect(admits(`Bearer ${SECRET}`)).toBe(true);
    expect(admits(`Bearer ${previous}`)).toBe(true);
    expect(admits(`Bearer ${SECRET}${previous}`)).toBe(false);
    expect(admits(undefined)).toBe(false);
    // Four checks, two secrets each: whichever matched, every one was compared.
    expect(vi.mocked(timingSafeEqual).mock.calls).toHaveLength(8);
  });
});
