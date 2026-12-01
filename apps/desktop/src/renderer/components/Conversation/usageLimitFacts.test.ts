import { describe, expect, it, vi } from 'vitest';
import type { SessionUsageLimit } from '../../../shared/usageLimits';
import { composerUsageLimitOf } from './usageLimitFacts';
import type { UsageLimitActions } from './usageLimitFacts';

const resetsAt = Date.UTC(2026, 11, 1, 18, 0);
const stopped: SessionUsageLimit = { stoppedAt: resetsAt - 3_600_000, resetsAt, signal: 'thread' };

const recording = (): UsageLimitActions & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    snoozeUntilReset: vi.fn(async () => {
      calls.push('snooze');
    }),
    wake: vi.fn(async () => {
      calls.push('wake');
    }),
    resumeAtReset: vi.fn(async (on: boolean) => {
      calls.push(on ? 'resume' : 'cancel resume');
    }),
  };
};

describe('composerUsageLimitOf', () => {
  it('is null while no limit holds', () => {
    expect(
      composerUsageLimitOf({
        limit: undefined,
        attention: 'ready',
        snooze: undefined,
        actions: recording(),
      }),
    ).toBeNull();
  });

  it('offers Snooze until reset, through main, while the session is not snoozed', async () => {
    const actions = recording();
    const limit = composerUsageLimitOf({
      limit: stopped,
      attention: 'ready',
      snooze: undefined,
      actions,
    });
    expect(limit?.resetsAt).toBe(resetsAt);
    expect(limit?.snooze?.on).toBe(false);
    await limit?.snooze?.change(true);
    expect(actions.calls).toEqual(['snooze']);
  });

  it('offers Wake now while snoozed until the limit resets, and nothing over a snooze of the person’s own', async () => {
    const actions = recording();
    const untilReset = composerUsageLimitOf({
      limit: stopped,
      attention: 'snoozed',
      snooze: { until: resetsAt, reason: 'usage-limit' },
      actions,
    });
    expect(untilReset?.snooze?.on).toBe(true);
    await untilReset?.snooze?.change(false);
    expect(actions.calls).toEqual(['wake']);

    const ownTime = composerUsageLimitOf({
      limit: stopped,
      attention: 'snoozed',
      snooze: { until: resetsAt + 86_400_000 },
      actions,
    });
    expect(ownTime?.snooze).toBeUndefined();
    expect(ownTime?.resume?.on).toBe(false);
  });

  it('offers Resume at reset for a stop the thread recorded, and Cancel auto-resume once asked', async () => {
    const actions = recording();
    const limit = composerUsageLimitOf({
      limit: stopped,
      attention: 'ready',
      snooze: undefined,
      actions,
    });
    expect(limit?.resume?.on).toBe(false);
    await limit?.resume?.change(true);
    const asked = composerUsageLimitOf({
      limit: { ...stopped, resumeAtReset: true },
      attention: 'ready',
      snooze: undefined,
      actions,
    });
    expect(asked?.resume?.on).toBe(true);
    await asked?.resume?.change(false);
    expect(actions.calls).toEqual(['resume', 'cancel resume']);
    // A stop a terminal's hook or notice said: no conversation for main to resume.
    expect(
      composerUsageLimitOf({
        limit: { ...stopped, signal: 'hook' },
        attention: 'ready',
        snooze: undefined,
        actions,
      })?.resume,
    ).toBeUndefined();
  });

  it('offers no resume for a settled conversation, armed or not, which main would not resume', () => {
    for (const limit of [stopped, { ...stopped, resumeAtReset: true }]) {
      const settled = composerUsageLimitOf({
        limit,
        attention: 'settled',
        snooze: undefined,
        actions: recording(),
      });
      expect(settled?.resume).toBeUndefined();
      // The rest of the strip stays: when it resets, and the snooze.
      expect(settled?.resetsAt).toBe(resetsAt);
      expect(settled?.snooze?.on).toBe(false);
    }
  });

  it('offers nothing with no reset time, or no workspace to act in', () => {
    const { resetsAt: _gone, ...noTime } = stopped;
    expect(
      composerUsageLimitOf({
        limit: noTime,
        attention: 'ready',
        snooze: undefined,
        actions: recording(),
      }),
    ).toEqual({ resetsAt: null });
    expect(
      composerUsageLimitOf({
        limit: stopped,
        attention: 'ready',
        snooze: undefined,
        actions: null,
      }),
    ).toEqual({ resetsAt });
  });
});
