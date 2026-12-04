import { describe, expect, it, vi } from 'vite-plus/test';

import { saidAt } from './times.ts';

const at = (text: string) => new Date(text).getTime();
const now = at('2026-12-03T15:00:00');

describe('when something was said', () => {
  it('says the time alone today', () => {
    expect(saidAt(at('2026-12-03T09:41:30'), now, 'en-GB')?.label).toBe('09:41');
    expect(saidAt(at('2026-12-03T00:00:00'), now, 'en-GB')?.label).toBe('00:00');
  });

  it('adds the day on another day, and the year in another year', () => {
    expect(saidAt(at('2026-12-02T09:41:00'), now, 'en-GB')?.label).toBe('Wed 2 Dec, 09:41');
    expect(saidAt(at('2025-12-03T09:41:00'), now, 'en-GB')?.label).toBe('Wed, 3 Dec 2025, 09:41');
  });

  it("follows the person's locale", () => {
    expect(saidAt(at('2026-12-03T09:41:00'), now, 'en-US')?.label).toBe('09:41 AM');
    expect(saidAt(at('2026-12-02T09:41:00'), now, 'de-DE')?.label).toContain('Dez');
  });

  it('has the whole date, and nothing for a time that is none', () => {
    const said = saidAt(at('2026-12-03T09:41:00'), now, 'en-GB');
    expect(said?.full).toMatch(/Thursday,? 3 December 2026/);
    expect(said?.iso).toBe(new Date('2026-12-03T09:41:00').toISOString());
    expect(saidAt(Number.NaN, now)).toBeNull();
  });

  it('makes each formatter once, however many times are said', () => {
    const made = vi.spyOn(Intl, 'DateTimeFormat');
    for (let minute = 0; minute < 500; minute += 1) saidAt(minute * 60_000, 0, 'en-GB');
    const count = made.mock.calls.length;
    made.mockRestore();
    expect(count).toBeLessThanOrEqual(3);
  });
});
