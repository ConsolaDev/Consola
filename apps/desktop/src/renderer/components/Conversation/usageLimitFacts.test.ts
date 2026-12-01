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
    expect(ownTime).toEqual({ resetsAt });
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
