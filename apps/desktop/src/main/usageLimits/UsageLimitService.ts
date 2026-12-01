import type { TerminalStatus } from '../../shared/terminalStatus';
import { exhaustedWindows, harnessLimitedUntil, limitResetAt } from '../../shared/usageLimits';
import type {
  HarnessLimits,
  ResumeAtResetAnswer,
  SessionUsageLimit,
  UsageLimitsState,
} from '../../shared/usageLimits';
import type { Session, Workspace } from '../../shared/workspace';
import { findSessionById, findSessionByInstanceId } from '../attention';
import type { Snoozer } from '../attention/Snoozer';
import { armAt } from '../attention/wakeTimer';
import type { ArmedTimer } from '../attention/wakeTimer';
import type { HarnessConfig, HarnessDriver } from '../drivers';
import type { JsonStateFile } from '../state/JsonStateFile';
import type { HarnessLimitsCache } from './HarnessLimitsCache';

/** A reset closer than this is not worth parking a session for: it would be back before the row moved. */
export const MIN_AUTO_SNOOZE_MS = 60_000;

/** Changes inside this window go out as one push, as attention's do. */
const PUSH_MS = 100;

/**
 * How long past its reset a resume the person asked for may still be sent: one that comes due
 * later (Consola closed, the conversation not opened again) is let go, as t3's recovery lets an
 * overdue one go (`MAX_OVERDUE_ARM_MS`), rather than starting a turn a day late.
 */
export const MAX_OVERDUE_RESUME_MS = 24 * 60 * 60 * 1000;

/**
 * What became of a resume main tried to send: taken, not now (nothing follows the conversation,
 * or it is working or waits on the person: tried again when it is next read), or no longer the
 * stop it was for (something ran since).
 */
export type ResumeOutcome = 'sent' | 'wait' | 'stale';

/** Where a session's terminal has come to rest: the turn the limit stopped is over on screen. */
const AT_REST: ReadonlySet<TerminalStatus> = new Set(['ready', 'needs-attention', 'exited']);

/** One limited session, as kept and stored. */
interface StoredLimit extends SessionUsageLimit {
  /** The conversation that stopped. A session moved onto another (a switch, a fresh start) is no longer this limit's. */
  conversationId: string;
  /** The Snoozer has not yet been offered this stop. True once per stop, so an Undo is never snoozed again. */
  newStop: boolean;
  /** The conversation's run that stopped, for a stop its thread recorded: one stop per run. */
  runId?: string;
  /** Its reset came and the person asked to carry on: main resumes it as soon as it can. */
  resumeDue?: boolean;
}

export interface UsageLimitsStateFile {
  sessions: Record<string, StoredLimit>;
}

/** What a session's harness launches as, for asking its CLI. */
export interface HarnessTarget {
  harnessId: string;
  driver: HarnessDriver;
  config: HarnessConfig;
}

export interface UsageLimitServiceDeps {
  getWorkspaces(): Workspace[];
  /** The harness a session runs on, or undefined when its record is gone. */
  harnessOf(session: Session): HarnessTarget | undefined;
  cache: Pick<HarnessLimitsCache, 'ask' | 'fresh'>;
  snoozer: Pick<Snoozer, 'usageLimitStopped' | 'usageLimitHit'>;
  terminalStatus(instanceId: string): TerminalStatus;
  file: JsonStateFile<UsageLimitsStateFile>;
  /**
   * Resumes a conversation's run that stopped on its limit, once the limit reset and the person
   * asked for it ("Resume at reset", `ConversationFollowers.resumeAfterLimit`). Without it, no
   * conversation is offered that. A rejection is a refusal: the resume is let go.
   */
  resume?: (sessionId: string, runId: string) => Promise<ResumeOutcome>;
  /**
   * Whether main derives the session as settled: on the Settled shelf, by hand or by auto-settle
   * (`AttentionService`, from the ledger). A settled conversation is not resumed, and a resume
   * asked for it is let go when it comes due, as t3's recovery resumes no settled thread.
   */
  settled?: (sessionId: string) => boolean;
  now?: () => number;
  arm?: typeof armAt;
}

/**
 * Which sessions stopped on a usage limit, and when each may go on.
 *
 * Two questions, kept apart. When a session stopped comes from the session:
 * its CLI's hook (`turn-failed` with `limit`), the CLI's own notice on its
 * screen, or, for a conversation on the machine host, its thread (a turn
 * that failed on a usage limit, `threadStopped`). When the limit resets comes
 * only from asking the harness's CLI (`UsageLimitReporting.read`); no session
 * lends another its reset, and no time is ever read off a screen or a thread,
 * or guessed. A hook or a thread is the harness saying so, so it limits the
 * session even before (or without) a time; a notice is words
 * on a screen the agent might have printed itself, so it limits only once
 * the CLI confirms a used-up window that binds the session.
 *
 * Owns when to offer an automatic snooze (the answer is in and the terminal
 * has come to rest, with the reset more than a minute away). The Snoozer
 * owns whether.
 *
 * And, for a conversation on the machine host whose person asked for it
 * ("Resume at reset", `resumeAtReset`), when to carry on: once the reset the
 * CLI gave has come and the CLI no longer says it binds, the run that stopped
 * is resumed (`deps.resume`), if it is still the thread's latest and nothing
 * waits on the person; not now, it is tried again each time main reads the
 * conversation (`conversationRead`), for a day at most past the reset. A
 * conversation settled when its resume comes due, at the reset or at any try
 * after it, is not resumed, and its resume is let go (`deps.settled`), as
 * t3's recovery resumes no settled thread and keeps no resume for one.
 */
export class UsageLimitService {
  private readonly sessions = new Map<string, StoredLimit>();
  private readonly harnesses = new Map<string, { resetsAt: number }>();
  private readonly listeners = new Set<(state: UsageLimitsState) => void>();
  private readonly now: () => number;
  private readonly arm: typeof armAt;
  private timer?: ArmedTimer;
  private push?: ReturnType<typeof setTimeout>;
  /** Sessions whose resume is on its way to the host. */
  private readonly resuming = new Set<string>();

  constructor(private readonly deps: UsageLimitServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.arm = deps.arm ?? armAt;
  }

  /** Read what was stored, then wait for the next reset. Never throws: a lost file forgets limits that will be seen again. */
  public load(): void {
    let stored: unknown = null;
    try {
      stored = this.deps.file.read();
    } catch (error) {
      console.error('Could not read usage limits; starting empty.', error);
    }
    const rows = (stored as { sessions?: unknown } | null)?.sessions;
    if (typeof rows === 'object' && rows !== null) {
      for (const [sessionId, row] of Object.entries(rows)) {
        const limit = normalize(row);
        if (limit) this.sessions.set(sessionId, limit);
      }
    }
    this.sync();
    this.rearm();
  }

  public stop(): void {
    this.timer?.cancel();
    this.timer = undefined;
    if (this.push) clearTimeout(this.push);
    this.push = undefined;
  }

  public state(): UsageLimitsState {
    const sessions: UsageLimitsState['sessions'] = {};
    for (const [
      sessionId,
      { conversationId: _c, newStop: _n, runId: _r, resumeDue: _d, ...limit },
    ] of this.sessions) {
      sessions[sessionId] = limit;
    }
    return { sessions, harnesses: Object.fromEntries(this.harnesses) };
  }

  /** Hear the state after each change, coalesced. Returns the unsubscribe. */
  public onChange(listener: (state: UsageLimitsState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** When a limited session may go on, while that is still ahead. */
  public resetFor(sessionId: string): number | undefined {
    const resetsAt = this.sessions.get(sessionId)?.resetsAt;
    return resetsAt !== undefined && resetsAt > this.now() ? resetsAt : undefined;
  }

  /** When a harness can be used again by any model, while that is still ahead. */
  public limitedUntil(harnessId: string): number | undefined {
    const resetsAt = this.harnesses.get(harnessId)?.resetsAt;
    return resetsAt !== undefined && resetsAt > this.now() ? resetsAt : undefined;
  }

  /**
   * The person asked a conversation to carry on by itself once its limit resets, or no longer
   * (the strip's "Resume at reset" and "Cancel auto-resume"). Only a conversation main follows on
   * the machine host, stopped by its thread, with a reset ahead the CLI gave; nothing is guessed.
   * Not one that is settled, which would not be resumed: t3 refuses it the same way.
   */
  public resumeAtReset(sessionId: string, on: boolean): ResumeAtResetAnswer {
    const limit = this.sessions.get(sessionId);
    if (!limit) return { ok: false, reason: 'It is not stopped on a usage limit.' };
    if (!on) {
      if (limit.resumeAtReset) {
        const { resumeAtReset: _armed, ...rest } = limit;
        this.sessions.set(sessionId, rest);
        this.changed();
      }
      return { ok: true };
    }
    const session = findSessionById(this.deps.getWorkspaces(), sessionId)?.session;
    if (
      !this.deps.resume ||
      !session?.onMachineHost ||
      limit.signal !== 'thread' ||
      limit.runId === undefined ||
      session.claudeSessionId !== limit.conversationId
    ) {
      return { ok: false, reason: 'Only a conversation can carry on by itself at the reset.' };
    }
    if (this.deps.settled?.(sessionId)) {
      return {
        ok: false,
        reason: 'It is settled. Move it back to the list to resume at the reset.',
      };
    }
    if (limit.resetsAt === undefined || limit.resetsAt <= this.now()) {
      return { ok: false, reason: 'No reset time is known for its usage limit.' };
    }
    if (!limit.resumeAtReset) {
      this.sessions.set(sessionId, { ...limit, resumeAtReset: true });
      this.changed();
    }
    return { ok: true };
  }

  /**
   * Main read a conversation it follows: a resume that came due while it could not be sent (the
   * conversation not open on the host, a turn under way, a question waiting) is tried again.
   */
  public conversationRead(sessionId: string): void {
    if (this.sessions.get(sessionId)?.resumeDue) void this.resumeNow(sessionId);
  }

  /** The CLI's hook said a turn stopped on a usage limit: the session is limited now, time or none. */
  public hookStopped(instanceId: string): void {
    const located = findSessionByInstanceId(this.deps.getWorkspaces(), instanceId);
    if (!located) return;
    const { session } = located;
    const at = this.now();
    this.sessions.set(session.id, {
      stoppedAt: at,
      signal: 'hook',
      conversationId: session.claudeSessionId,
      newStop: true,
    });
    this.changed();
    this.deps.snoozer.usageLimitStopped(session.id, { at });
    void this.learn(session.id, at, 'hook');
  }

  /**
   * A conversation's thread recorded a turn that failed on a usage limit (42.38): the session is
   * limited now, time or none, once per run. When it resets is asked of the harness's CLI, as
   * for a hook; the thread's own reset time is never read.
   */
  public threadStopped(instanceId: string, stop: { runId: string; at: number }): void {
    const located = findSessionByInstanceId(this.deps.getWorkspaces(), instanceId);
    if (!located) return;
    const { session } = located;
    const current = this.sessions.get(session.id);
    if (current?.runId === stop.runId && current.conversationId === session.claudeSessionId) return;
    this.sessions.set(session.id, {
      stoppedAt: stop.at,
      signal: 'thread',
      conversationId: session.claudeSessionId,
      newStop: true,
      runId: stop.runId,
    });
    this.changed();
    this.deps.snoozer.usageLimitStopped(session.id, { at: stop.at });
    void this.learn(session.id, stop.at, 'thread');
  }

  /** A conversation's later turn ran: a limit its thread recorded is over. */
  public threadCleared(instanceId: string): void {
    const located = findSessionByInstanceId(this.deps.getWorkspaces(), instanceId);
    if (!located || this.sessions.get(located.session.id)?.signal !== 'thread') return;
    this.sessions.delete(located.session.id);
    this.changed();
  }

  /** What the hooks say the turn did next: a turn that ended, or the CLI done waiting, ends the limit. */
  public hookCleared(instanceId: string): void {
    const located = findSessionByInstanceId(this.deps.getWorkspaces(), instanceId);
    if (located && this.sessions.delete(located.session.id)) this.changed();
  }

  /**
   * The screen began or stopped showing the CLI's notice. Acted on when it
   * appears, never on every settle. One that leaves ends a limit only the
   * notice said; a hook's stands until a hook ends it.
   */
  public noticeChanged(instanceId: string, showing: boolean): void {
    const located = findSessionByInstanceId(this.deps.getWorkspaces(), instanceId);
    if (!located) return;
    const id = located.session.id;
    const current = this.sessions.get(id);
    if (!showing) {
      if (current?.signal === 'notice') {
        this.sessions.delete(id);
        this.changed();
      }
      return;
    }
    if (current) return;
    void this.learn(id, this.now(), 'notice');
  }

  /** A terminal's status changed: one that has come to rest may now be parked until its reset. */
  public statusChanged(instanceId: string, status: TerminalStatus): void {
    if (!AT_REST.has(status)) return;
    const located = findSessionByInstanceId(this.deps.getWorkspaces(), instanceId);
    if (located && this.sessions.has(located.session.id)) this.offerSnooze(located.session.id);
  }

  /**
   * The session list changed: a deleted session's limit goes, and so does
   * one whose conversation was replaced (a harness switch, a fresh start).
   */
  public sync(): void {
    let removed = false;
    for (const [sessionId, limit] of this.sessions) {
      const located = findSessionById(this.deps.getWorkspaces(), sessionId);
      if (located && located.session.claudeSessionId === limit.conversationId) continue;
      this.sessions.delete(sessionId);
      removed = true;
    }
    if (removed) this.changed();
  }

  /**
   * Ask the session's harness for its limits, and settle what the stop at
   * `stoppedAt` means: whether it is a limit at all (for a notice), when it
   * resets, and whether to offer a snooze.
   */
  private async learn(
    sessionId: string,
    stoppedAt: number,
    signal: SessionUsageLimit['signal'],
  ): Promise<void> {
    const located = findSessionById(this.deps.getWorkspaces(), sessionId);
    if (!located) return;
    const { session } = located;
    const target = this.deps.harnessOf(session);
    if (!target?.driver.usageLimits) {
      if (signal !== 'notice') this.explain(session, 'its CLI reports no usage limits to Consola');
      return;
    }
    const limits = await this.deps.cache.ask(target.driver, target.config);
    const now = this.now();
    if (limits) this.noteHarness(target.harnessId, limits, now);
    if (!limits) {
      if (signal !== 'notice') this.explain(session, 'the CLI did not answer');
      return;
    }
    const model = session.model;
    const exhausted = exhaustedWindows(limits, { now, model });
    if (signal === 'notice') {
      // Words on a screen limit nothing until the CLI agrees.
      if (this.sessions.has(sessionId) || exhausted.length === 0) return;
      this.sessions.set(sessionId, {
        stoppedAt,
        signal,
        conversationId: session.claudeSessionId,
        newStop: true,
      });
      this.deps.snoozer.usageLimitStopped(sessionId, { at: stoppedAt });
    }
    const limit = this.sessions.get(sessionId);
    // Superseded while the CLI was asked: a later stop learns for itself.
    if (!limit || limit.stoppedAt !== stoppedAt) return;
    const resetsAt = limitResetAt(limits, { now, stoppedAt, model });
    if (resetsAt === undefined) {
      this.explain(
        session,
        !limits.available
          ? 'the CLI reports no plan limits'
          : exhausted.length === 0
            ? 'no window is used up'
            : 'a used-up window has no reset time',
      );
    }
    const next: StoredLimit = { ...limit };
    if (resetsAt !== undefined) next.resetsAt = resetsAt;
    else delete next.resetsAt;
    if (exhausted[0]) next.window = exhausted[0].id;
    this.sessions.set(sessionId, next);
    this.changed();
    this.rearm();
    this.offerSnooze(sessionId);
  }

  /**
   * Offer the Snoozer a parked wait until the reset, once the answer is in
   * and the terminal has come to rest. `newStop` is spent on the first
   * offer, whatever the Snoozer does with it.
   */
  private offerSnooze(sessionId: string): void {
    const limit = this.sessions.get(sessionId);
    if (limit?.resetsAt === undefined || limit.resetsAt - this.now() <= MIN_AUTO_SNOOZE_MS) return;
    const located = findSessionById(this.deps.getWorkspaces(), sessionId);
    if (!located || !AT_REST.has(this.deps.terminalStatus(located.session.instanceId))) return;
    this.deps.snoozer.usageLimitHit(sessionId, {
      stoppedAt: limit.stoppedAt,
      resetsAt: limit.resetsAt,
      newStop: limit.newStop,
    });
    if (limit.newStop) {
      this.sessions.set(sessionId, { ...limit, newStop: false });
      this.persist();
    }
  }

  /** What a harness's answer says about the harness as a whole. */
  private noteHarness(harnessId: string, limits: HarnessLimits, now: number): void {
    const until = harnessLimitedUntil(limits, now);
    const before = this.harnesses.get(harnessId)?.resetsAt;
    if (until === before) return;
    if (until === undefined) this.harnesses.delete(harnessId);
    else this.harnesses.set(harnessId, { resetsAt: until });
    this.changed();
    this.rearm();
  }

  /** Wait for the earliest known reset, then ask again whether it really passed. */
  private rearm(): void {
    this.timer?.cancel();
    this.timer = undefined;
    const times = [
      ...[...this.sessions.values()]
        .filter((limit) => !limit.resumeDue)
        .map((limit) => limit.resetsAt),
      ...[...this.harnesses.values()].map((harness) => harness.resetsAt),
    ].filter((at): at is number => at !== undefined);
    if (times.length === 0) return;
    this.timer = this.arm(Math.min(...times), () => void this.resetPassed(), this.now);
  }

  /**
   * Bring what each of these harnesses says up to date, for a picker about
   * to show them: asked again when the last answer is over a minute old,
   * waiting at most three seconds for all of them together.
   */
  public async refreshHarnesses(targets: HarnessTarget[]): Promise<void> {
    await Promise.all(
      targets.map(async (target) => {
        const known = await this.deps.cache.fresh(target.driver, target.config, {
          maxAgeMs: 60_000,
          waitMs: 3000,
        });
        if (known) this.noteHarness(target.harnessId, known.limits, this.now());
      }),
    );
  }

  /** The machine woke: a reset may have passed while it slept. */
  public recheck(): void {
    void this.resetPassed();
  }

  /**
   * A known reset came. Ask each harness concerned once, and keep only the
   * limits its answer still shows; one whose reset moved later follows it,
   * and a snooze waiting on it is told.
   */
  private async resetPassed(): Promise<void> {
    const now = this.now();
    const dueHarnesses = [...this.harnesses].filter(([, harness]) => harness.resetsAt <= now);
    for (const [harnessId] of dueHarnesses) this.harnesses.delete(harnessId);
    const due = [...this.sessions].filter(
      ([, limit]) => !limit.resumeDue && limit.resetsAt !== undefined && limit.resetsAt <= now,
    );
    if (dueHarnesses.length > 0) this.changed();
    const asked = new Map<string, Promise<HarnessLimits | undefined>>();
    for (const [sessionId, limit] of due) {
      const located = findSessionById(this.deps.getWorkspaces(), sessionId);
      const target = located && this.deps.harnessOf(located.session);
      if (!located || !target) {
        this.sessions.delete(sessionId);
        continue;
      }
      let answer = asked.get(target.harnessId);
      if (!answer) {
        answer = this.deps.cache.ask(target.driver, target.config);
        asked.set(target.harnessId, answer);
      }
      const limits = await answer;
      const later = this.now();
      if (limits) this.noteHarness(target.harnessId, limits, later);
      const resetsAt =
        limits &&
        limitResetAt(limits, {
          now: later,
          stoppedAt: limit.stoppedAt,
          model: located.session.model,
        });
      // Passed and confirmed, or no answer to keep it on: the limit is over. A conversation whose
      // person asked to carry on then is resumed first, and its limit kept until it is.
      if (resetsAt === undefined || resetsAt <= later) {
        if (limit.resumeAtReset && limit.runId !== undefined) {
          this.sessions.set(sessionId, { ...limit, resumeDue: true });
          void this.resumeNow(sessionId);
        } else this.sessions.delete(sessionId);
      } else {
        this.sessions.set(sessionId, { ...limit, resetsAt });
        this.offerSnooze(sessionId);
      }
    }
    this.changed();
    this.rearm();
  }

  /**
   * Resume a conversation whose reset came and whose person asked to carry on: taken, the limit
   * is over; not now, it waits for the next reading; no longer that stop, refused, settled, or
   * over a day past its reset, it is let go. One at a time per session.
   */
  private async resumeNow(sessionId: string): Promise<void> {
    const limit = this.sessions.get(sessionId);
    const resume = this.deps.resume;
    if (!limit?.resumeDue || limit.runId === undefined || !resume) return;
    if (this.resuming.has(sessionId)) return;
    // Asked at the reset and at every try after it, as t3's recovery asks at every sweep. Settled,
    // it is let go, not kept for later: t3 keeps no resume for a settled thread (settling one
    // disarms it), so moving the session back to the list afterwards does not start it.
    if (this.deps.settled?.(sessionId)) {
      console.info("A resume at a usage limit's reset was let go: the conversation is settled.");
      this.sessions.delete(sessionId);
      this.changed();
      return;
    }
    if (limit.resetsAt !== undefined && this.now() - limit.resetsAt > MAX_OVERDUE_RESUME_MS) {
      console.info("A resume at a usage limit's reset came over a day late, and was let go.");
      this.sessions.delete(sessionId);
      this.changed();
      return;
    }
    this.resuming.add(sessionId);
    let outcome: ResumeOutcome | 'refused';
    try {
      outcome = await resume(sessionId, limit.runId);
    } catch (error) {
      console.warn("A resume at a usage limit's reset was not taken:", error);
      outcome = 'refused';
    } finally {
      this.resuming.delete(sessionId);
    }
    const current = this.sessions.get(sessionId);
    // Superseded meanwhile (a new stop, a later turn, the session gone): nothing left to do.
    if (!current?.resumeDue || current.runId !== limit.runId) return;
    if (outcome === 'wait') return;
    this.sessions.delete(sessionId);
    this.changed();
  }

  /** One line per stop with no time, naming why. */
  private explain(session: Session, why: string): void {
    console.info(`Usage limit for "${session.name || session.id}" has no reset time: ${why}.`);
  }

  private changed(): void {
    this.persist();
    if (this.push) return;
    this.push = setTimeout(() => {
      this.push = undefined;
      const state = this.state();
      for (const listener of [...this.listeners]) {
        try {
          listener(state);
        } catch (error) {
          console.error('A usage-limit listener failed:', error);
        }
      }
    }, PUSH_MS);
    this.push.unref?.();
  }

  private persist(): void {
    try {
      this.deps.file.write({ sessions: Object.fromEntries(this.sessions) });
    } catch (error) {
      console.error('Could not write usage limits.', error);
    }
  }
}

/** A stored limit, or null when the row is not one. */
function normalize(value: unknown): StoredLimit | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.stoppedAt !== 'number' || !Number.isFinite(row.stoppedAt)) return null;
  if (row.signal !== 'hook' && row.signal !== 'notice' && row.signal !== 'thread') return null;
  if (typeof row.conversationId !== 'string') return null;
  const limit: StoredLimit = {
    stoppedAt: row.stoppedAt,
    signal: row.signal,
    conversationId: row.conversationId,
    newStop: row.newStop === true,
  };
  if (typeof row.resetsAt === 'number' && Number.isFinite(row.resetsAt)) {
    limit.resetsAt = row.resetsAt;
  }
  if (typeof row.window === 'string') limit.window = row.window;
  if (typeof row.runId === 'string') limit.runId = row.runId;
  if (row.resumeAtReset === true) limit.resumeAtReset = true;
  if (row.resumeDue === true) limit.resumeDue = true;
  return limit;
}
