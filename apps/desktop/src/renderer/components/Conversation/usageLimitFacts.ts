import type { ComposerUsageLimit } from '@consola/conversation-ui';
import type { Attention, SnoozeView } from '../../../shared/attention';
import type { SessionUsageLimit } from '../../../shared/usageLimits';

/** What the strip's choices do: each through the window's own way to it, which says so in a toast. */
export interface UsageLimitActions {
  /** Snooze until the limit resets: main knows when, and the renderer only says "until it resets". */
  snoozeUntilReset(): Promise<void>;
  /** Wake the session now. */
  wake(): Promise<void>;
  /**
   * Ask main to carry the conversation on by itself once the limit resets, or no longer. Rejects
   * with main's words when it may not.
   */
  resumeAtReset(on: boolean): Promise<void>;
}

/**
 * The usage-limit strip's facts for a conversation (conversation-ui's `ComposerUsageLimit`), from
 * main's one answer: the limit as main learned it from the harness's own CLI (`usageLimitsStore`),
 * and the session's snooze as main derives it (`attentionStore`). Null while no limit holds.
 *
 * Resume at reset (Cancel auto-resume once asked) is offered for a stop the conversation's thread
 * recorded, which main can resume, unless the session is settled: main resumes no settled
 * conversation, and t3's chat offered no resume for a settled thread. Snooze until reset is
 * offered while the session is not snoozed; Wake now while it is snoozed until its limit resets. A
 * snooze the person chose for another time is theirs: the strip offers nothing over it (the
 * sidebar wakes it). Without a reset time nothing is offered, as the strip itself offers nothing
 * that waits for one.
 */
export function composerUsageLimitOf({
  limit,
  attention,
  snooze,
  actions,
}: {
  readonly limit: SessionUsageLimit | undefined;
  readonly attention: Attention;
  readonly snooze: SnoozeView | undefined;
  readonly actions: UsageLimitActions | null;
}): ComposerUsageLimit | null {
  if (limit === undefined) return null;
  const resetsAt = limit.resetsAt ?? null;
  if (actions === null || resetsAt === null) return { resetsAt };
  const resume: ComposerUsageLimit['resume'] =
    limit.signal === 'thread' && attention !== 'settled'
      ? { on: limit.resumeAtReset === true, change: (on) => actions.resumeAtReset(on) }
      : undefined;
  const snoozed = attention === 'snoozed';
  const untilReset = snoozed && snooze?.reason === 'usage-limit';
  // A snooze the person chose for another time is theirs: nothing is offered over it.
  const offersSnooze = !snoozed || untilReset;
  return {
    resetsAt,
    resume,
    snooze: offersSnooze
      ? {
          on: untilReset,
          change: (on: boolean) => (on ? actions.snoozeUntilReset() : actions.wake()),
        }
      : undefined,
  };
}
