import { describe, expect, it } from 'vite-plus/test';

import {
  NO_RESET_TIME_WORDS,
  nextTick,
  resetClockWords,
  untilWords,
  usageLimitAnnouncement,
  usageLimitLine,
} from './usageLimit.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const choice = (on: boolean) => ({ on, change: async () => undefined });

describe('untilWords', () => {
  it('says how long is left in whole minutes, hours and days, and never "in 0m"', () => {
    expect(untilWords(2 * HOUR + 14 * MINUTE + 30_000, 0)).toBe('in 2h 14m');
    expect(untilWords(3 * HOUR, 0)).toBe('in 3h');
    expect(untilWords(14 * MINUTE + 59_000, 0)).toBe('in 14m');
    expect(untilWords(MINUTE, 0)).toBe('in 1m');
    expect(untilWords(59_000, 0)).toBe('any moment now');
    expect(untilWords(0, 10)).toBe('any moment now');
    expect(untilWords(27 * HOUR + 10 * MINUTE, 0)).toBe('in 1d 3h');
    expect(untilWords(48 * HOUR + 5 * MINUTE, 0)).toBe('in 2d');
  });
});

describe('resetClockWords', () => {
  const now = new Date(2026, 11, 1, 15, 46).getTime();
  it('says the clock alone today, the weekday within the week, else the date', () => {
    expect(resetClockWords(new Date(2026, 11, 1, 18, 0).getTime(), now, 'en-GB')).toBe('18:00');
    expect(resetClockWords(new Date(2026, 11, 3, 18, 0).getTime(), now, 'en-GB')).toBe('Thu 18:00');
    expect(resetClockWords(new Date(2026, 11, 12, 9, 5).getTime(), now, 'en-GB')).toBe(
      '12 Dec, 9:05',
    );
    expect(resetClockWords(Number.NaN, now)).toBe('');
  });
});

describe('usageLimitLine', () => {
  const now = new Date(2026, 11, 1, 15, 46).getTime();
  const resetsAt = new Date(2026, 11, 1, 18, 0).getTime();
  it('says when it resets and how long until then, or that the CLI gave no time', () => {
    expect(usageLimitLine({ resetsAt }, now, 'en-GB')).toEqual({
      lead: 'Resets at',
      clock: '18:00',
      until: 'in 2h 14m',
    });
    expect(usageLimitLine({ resetsAt: null, resume: choice(true) }, now)).toEqual({
      lead: NO_RESET_TIME_WORDS,
      clock: null,
      until: null,
    });
  });

  it('says it picks up where it left off once the person chose that, and the snooze else', () => {
    expect(usageLimitLine({ resetsAt, resume: choice(true) }, now, 'en-GB').lead).toBe(
      'Picks up where it left off at',
    );
    expect(usageLimitLine({ resetsAt, snooze: choice(true) }, now, 'en-GB').lead).toBe(
      'Snoozed until it resets at',
    );
    expect(
      usageLimitLine({ resetsAt, resume: choice(true), snooze: choice(true) }, now, 'en-GB').lead,
    ).toBe('Picks up where it left off at');
  });

  it('tells a screen reader when, never how long until', () => {
    expect(usageLimitAnnouncement({ resetsAt }, now, 'en-GB')).toBe(
      'Usage limit reached. Resets at 18:00.',
    );
    expect(usageLimitAnnouncement({ resetsAt: null }, now)).toBe(
      'Usage limit reached. The CLI gave no reset time.',
    );
  });
});

describe('nextTick', () => {
  it('reads again just past each whole minute of what is left, then at the reset', () => {
    // A whole minute left still reads as that minute, so the words change a millisecond after it.
    expect(nextTick(10 * MINUTE + 15_000, 0)).toBe(15_001);
    expect(untilWords(10 * MINUTE, 0)).toBe(untilWords(10 * MINUTE + 15_000, 0));
    expect(untilWords(10 * MINUTE - 1, 0)).not.toBe(untilWords(10 * MINUTE, 0));
    expect(nextTick(10 * MINUTE, 0)).toBe(1);
    // The last whole minute gives way to "any moment now", never holding "in 1m" to the reset.
    expect(nextTick(MINUTE, 0)).toBe(1);
    expect(untilWords(MINUTE - 1, 0)).toBe('any moment now');
    expect(nextTick(40_000, 0)).toBe(40_000);
    expect(nextTick(5, 10)).toBeNull();
    expect(nextTick(null, 0)).toBeNull();
  });
});
