import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { Snoozer } from '../attention/Snoozer';
import type { TerminalStatus } from '../../shared/terminalStatus';
import type { HarnessLimits } from '../../shared/usageLimits';
import type { Workspace } from '../../shared/workspace';
import { makeSession, makeWorkspace } from '../conductor/ConductorTools.test-helpers';
import type { HarnessDriver } from '../drivers';
import { JsonStateFile } from '../state/JsonStateFile';
import { HarnessLimitsCache } from './HarnessLimitsCache';
import { UsageLimitService } from './UsageLimitService';
import type { ResumeOutcome, UsageLimitsStateFile } from './UsageLimitService';

const HOUR = 60 * 60 * 1000;
const T0 = 10_000_000;

let dir: string;
let workspace: Workspace;
let terminals: Map<string, TerminalStatus>;
let answer: HarnessLimits | Error;
let reads: number;
let snoozer: {
  usageLimitStopped: Mock<Snoozer['usageLimitStopped']>;
  usageLimitHit: Mock<Snoozer['usageLimitHit']>;
};
let service: UsageLimitService;
/** What main's resume answers next, and every resume it was asked for. */
let resumeAnswer: ResumeOutcome | Error;
let resumes: Array<[string, string]>;
/** The sessions main derives as settled. */
let settledSessions: Set<string>;

const driver = {
  id: 'claude',
  usageLimits: {
    read: async () => {
      reads++;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  },
} as unknown as HarnessDriver;

const usedUp = (resetsAt?: number): HarnessLimits => ({
  available: true,
  checkedAt: T0,
  windows: [{ id: 'five_hour', kind: 'session', usedPercent: 100, resetsAt }],
});
const below: HarnessLimits = {
  available: true,
  checkedAt: T0,
  windows: [{ id: 'five_hour', kind: 'session', usedPercent: 40, resetsAt: T0 + HOUR }],
};

function build() {
  service?.stop();
  service = new UsageLimitService({
    getWorkspaces: () => [workspace],
    harnessOf: () => ({ harnessId: 'h1', driver, config: { extraArgs: [] } }),
    cache: new HarnessLimitsCache(() => Date.now()),
    snoozer,
    terminalStatus: (instanceId) => terminals.get(instanceId) ?? 'exited',
    file: new JsonStateFile<UsageLimitsStateFile>(path.join(dir, 'usage-limits.json')),
    resume: async (sessionId, runId) => {
      resumes.push([sessionId, runId]);
      if (resumeAnswer instanceof Error) throw resumeAnswer;
      return resumeAnswer;
    },
    settled: (sessionId) => settledSessions.has(sessionId),
  });
  service.load();
}

/** Let the asked CLI answer, and the service act on it. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-usage-'));
  workspace = makeWorkspace({
    id: 'w1',
    sessions: [
      makeSession({
        id: 's1',
        name: 's1',
        instanceId: 'inst-1',
        kind: 'interactive',
        claudeSessionId: 'conv-1',
      }),
    ],
  });
  terminals = new Map([['inst-1', 'ready']]);
  answer = usedUp(T0 + 2 * HOUR);
  reads = 0;
  resumeAnswer = 'sent';
  resumes = [];
  settledSessions = new Set();
  snoozer = {
    usageLimitStopped: vi.fn<Snoozer['usageLimitStopped']>(),
    usageLimitHit: vi.fn<Snoozer['usageLimitHit']>(() => 'snoozed'),
  };
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  build();
});

afterEach(() => {
  service.stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a hook says a turn stopped on a limit', () => {
  it('limits the session at once, then learns the reset from the CLI', async () => {
    service.hookStopped('inst-1');
    expect(service.state().sessions.s1).toEqual({ stoppedAt: T0, signal: 'hook' });
    expect(snoozer.usageLimitStopped).toHaveBeenCalledWith('s1', { at: T0 });
    await settle();
    expect(service.state().sessions.s1).toMatchObject({
      resetsAt: T0 + 2 * HOUR,
      window: 'five_hour',
    });
    expect(service.resetFor('s1')).toBe(T0 + 2 * HOUR);
  });

  it('stays limited with no time when nothing is used up, or the CLI does not answer', async () => {
    answer = below;
    service.hookStopped('inst-1');
    await settle();
    expect(service.state().sessions.s1).toEqual({ stoppedAt: T0, signal: 'hook' });
    answer = new Error('no answer');
    service.hookStopped('inst-1');
    await settle();
    expect(service.resetFor('s1')).toBeUndefined();
  });

  it('ends on the next finished turn or when the CLI is done waiting', async () => {
    service.hookStopped('inst-1');
    await settle();
    service.hookCleared('inst-1');
    expect(service.state().sessions).toEqual({});
  });
});

describe('a conversation’s thread says a turn failed on a usage limit (42.38)', () => {
  it('limits the session from the run’s end, then learns the reset from the CLI, never the thread', async () => {
    service.threadStopped('inst-1', { runId: 'run-1', at: T0 - 1000 });
    expect(service.state().sessions.s1).toEqual({ stoppedAt: T0 - 1000, signal: 'thread' });
    expect(snoozer.usageLimitStopped).toHaveBeenCalledWith('s1', { at: T0 - 1000 });
    await settle();
    expect(reads).toBe(1);
    expect(service.resetFor('s1')).toBe(T0 + 2 * HOUR);
    expect(service.state().sessions.s1).toMatchObject({ signal: 'thread', window: 'five_hour' });
  });

  it('records each run’s stop once, across a restart too', async () => {
    service.threadStopped('inst-1', { runId: 'run-1', at: T0 });
    await settle();
    service.threadStopped('inst-1', { runId: 'run-1', at: T0 });
    expect(snoozer.usageLimitStopped).toHaveBeenCalledTimes(1);
    build();
    service.threadStopped('inst-1', { runId: 'run-1', at: T0 });
    expect(snoozer.usageLimitStopped).toHaveBeenCalledTimes(1);
    expect(service.state().sessions.s1).toMatchObject({ signal: 'thread' });
    // Another run's stop is a new one.
    service.threadStopped('inst-1', { runId: 'run-2', at: T0 + 10 });
    expect(snoozer.usageLimitStopped).toHaveBeenCalledTimes(2);
  });

  it('ends when a later turn runs, and only a limit its thread recorded', async () => {
    service.threadStopped('inst-1', { runId: 'run-1', at: T0 });
    await settle();
    service.threadCleared('inst-1');
    expect(service.state().sessions).toEqual({});
    service.hookStopped('inst-1');
    service.threadCleared('inst-1');
    expect(service.state().sessions.s1).toMatchObject({ signal: 'hook' });
  });
});

describe('the CLI’s notice on screen', () => {
  it('limits only once the CLI confirms a used-up window', async () => {
    answer = below;
    service.noticeChanged('inst-1', true);
    await settle();
    expect(service.state().sessions).toEqual({});
    expect(snoozer.usageLimitStopped).not.toHaveBeenCalled();

    service.noticeChanged('inst-1', false);
    answer = usedUp(T0 + HOUR);
    service.noticeChanged('inst-1', true);
    await settle();
    expect(service.state().sessions.s1).toMatchObject({ signal: 'notice', resetsAt: T0 + HOUR });
    expect(snoozer.usageLimitStopped).toHaveBeenCalledTimes(1);
  });

  it('ends when the notice leaves, for a limit only it said', async () => {
    service.noticeChanged('inst-1', true);
    await settle();
    service.noticeChanged('inst-1', false);
    expect(service.state().sessions).toEqual({});
  });
});

describe('offering a snooze', () => {
  it('waits for the answer and for the terminal to come to rest, and offers a stop once', async () => {
    terminals.set('inst-1', 'working');
    service.hookStopped('inst-1');
    await settle();
    expect(snoozer.usageLimitHit).not.toHaveBeenCalled();
    terminals.set('inst-1', 'ready');
    service.statusChanged('inst-1', 'ready');
    expect(snoozer.usageLimitHit).toHaveBeenCalledWith('s1', {
      stoppedAt: T0,
      resetsAt: T0 + 2 * HOUR,
      newStop: true,
    });
    service.statusChanged('inst-1', 'ready');
    expect(snoozer.usageLimitHit).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ newStop: false }),
    );
  });

  it('never for a reset under a minute away', async () => {
    answer = usedUp(T0 + 30_000);
    service.hookStopped('inst-1');
    await settle();
    expect(snoozer.usageLimitHit).not.toHaveBeenCalled();
  });

  it('remembers a stop was offered across a restart, so an Undo stays undone', async () => {
    service.hookStopped('inst-1');
    await settle();
    build();
    service.statusChanged('inst-1', 'ready');
    expect(snoozer.usageLimitHit).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ newStop: false }),
    );
  });
});

describe('when the reset passes', () => {
  it('asks again and ends the limit the CLI no longer shows', async () => {
    service.hookStopped('inst-1');
    await settle();
    answer = below;
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(reads).toBe(2);
    expect(service.state().sessions).toEqual({});
  });

  it('follows a reset that moved later', async () => {
    service.hookStopped('inst-1');
    await settle();
    answer = usedUp(T0 + 5 * HOUR);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(service.resetFor('s1')).toBe(T0 + 5 * HOUR);
    expect(snoozer.usageLimitHit).toHaveBeenLastCalledWith('s1', {
      stoppedAt: T0,
      resetsAt: T0 + 5 * HOUR,
      newStop: false,
    });
  });
});

describe('resuming at the reset, as the person asked (a conversation)', () => {
  /** The session as a conversation on the machine host, stopped by its thread on run-1. */
  const conversationStopped = async () => {
    workspace.sessions[0] = { ...workspace.sessions[0], onMachineHost: true };
    service.threadStopped('inst-1', { runId: 'run-1', at: T0 });
    await settle();
  };

  it('is asked for and taken back by the person, and said in the state', async () => {
    await conversationStopped();
    expect(service.resumeAtReset('s1', true)).toEqual({ ok: true });
    expect(service.state().sessions.s1).toMatchObject({ resumeAtReset: true });
    // Kept across a restart.
    build();
    expect(service.state().sessions.s1).toMatchObject({ resumeAtReset: true });
    expect(service.resumeAtReset('s1', false)).toEqual({ ok: true });
    expect(service.state().sessions.s1?.resumeAtReset).toBeUndefined();
  });

  it('resumes the run that stopped once the CLI says the reset came, and then the limit is over', async () => {
    await conversationStopped();
    service.resumeAtReset('s1', true);
    answer = below;
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(resumes).toEqual([['s1', 'run-1']]);
    expect(service.state().sessions).toEqual({});
  });

  it('waits for a reset that moved later, still asked for', async () => {
    await conversationStopped();
    service.resumeAtReset('s1', true);
    answer = usedUp(T0 + 5 * HOUR);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(resumes).toEqual([]);
    expect(service.state().sessions.s1).toMatchObject({
      resetsAt: T0 + 5 * HOUR,
      resumeAtReset: true,
    });
    answer = below;
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(resumes).toEqual([['s1', 'run-1']]);
  });

  it('sends nothing at the reset unless asked', async () => {
    await conversationStopped();
    answer = below;
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(resumes).toEqual([]);
    expect(service.state().sessions).toEqual({});
  });

  it('tries again when the conversation is next read, while it cannot be sent now', async () => {
    await conversationStopped();
    service.resumeAtReset('s1', true);
    answer = below;
    resumeAnswer = 'wait';
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(resumes).toHaveLength(1);
    // Kept, and the timer does not spin on a reset that has passed.
    expect(service.state().sessions.s1).toMatchObject({ resumeAtReset: true });
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(resumes).toHaveLength(1);
    expect(reads).toBe(2);
    // Kept across a restart too, and sent once its conversation is read.
    build();
    resumeAnswer = 'sent';
    service.conversationRead('s1');
    await settle();
    expect(resumes).toEqual([
      ['s1', 'run-1'],
      ['s1', 'run-1'],
    ]);
    expect(service.state().sessions).toEqual({});
  });

  it('lets a resume go when something ran since', async () => {
    await conversationStopped();
    service.resumeAtReset('s1', true);
    answer = below;
    resumeAnswer = 'stale';
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(resumes).toEqual([['s1', 'run-1']]);
    expect(service.state().sessions).toEqual({});
  });

  it('lets a resume go that the host refused', async () => {
    await conversationStopped();
    service.resumeAtReset('s1', true);
    answer = below;
    resumeAnswer = new Error('This thread can no longer be resumed from that run.');
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(resumes).toEqual([['s1', 'run-1']]);
    expect(service.state().sessions).toEqual({});
  });

  it('lets a resume go that comes due over a day past its reset', async () => {
    await conversationStopped();
    service.resumeAtReset('s1', true);
    answer = below;
    resumeAnswer = 'wait';
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(resumes).toHaveLength(1);
    vi.setSystemTime(Date.now() + 25 * HOUR);
    service.conversationRead('s1');
    await settle();
    expect(resumes).toHaveLength(1);
    expect(service.state().sessions).toEqual({});
  });

  it('lets a resume go, unsent, when the conversation is settled at its reset', async () => {
    await conversationStopped();
    service.resumeAtReset('s1', true);
    settledSessions.add('s1');
    answer = below;
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(resumes).toEqual([]);
    expect(service.state().sessions).toEqual({});
    // Let go, not kept: moving it back to the list sends nothing.
    settledSessions.delete('s1');
    service.conversationRead('s1');
    await settle();
    expect(resumes).toEqual([]);
  });

  it('lets a waiting resume go when it is tried again with the conversation settled', async () => {
    await conversationStopped();
    service.resumeAtReset('s1', true);
    answer = below;
    resumeAnswer = 'wait';
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(resumes).toHaveLength(1);
    expect(service.state().sessions.s1).toMatchObject({ resumeAtReset: true });
    settledSessions.add('s1');
    resumeAnswer = 'sent';
    service.conversationRead('s1');
    await settle();
    expect(resumes).toHaveLength(1);
    expect(service.state().sessions).toEqual({});
    settledSessions.delete('s1');
    service.conversationRead('s1');
    await settle();
    expect(resumes).toHaveLength(1);
  });

  it('asks whether it is settled when the resume comes due, not before', async () => {
    await conversationStopped();
    service.resumeAtReset('s1', true);
    // Settled for an hour, and moved back to the list before the reset.
    settledSessions.add('s1');
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(service.state().sessions.s1).toMatchObject({ resumeAtReset: true });
    settledSessions.delete('s1');
    answer = below;
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(resumes).toEqual([['s1', 'run-1']]);
  });

  it('is not asked for while the conversation is settled', async () => {
    await conversationStopped();
    settledSessions.add('s1');
    expect(service.resumeAtReset('s1', true)).toEqual({
      ok: false,
      reason: 'It is settled. Move it back to the list to resume at the reset.',
    });
    expect(service.state().sessions.s1?.resumeAtReset).toBeUndefined();
    settledSessions.delete('s1');
    expect(service.resumeAtReset('s1', true)).toEqual({ ok: true });
  });

  it('is offered only to a conversation stopped by its thread, with a reset ahead', async () => {
    // A terminal session's limit: no conversation to carry on.
    service.hookStopped('inst-1');
    await settle();
    expect(service.resumeAtReset('s1', true)).toEqual({
      ok: false,
      reason: 'Only a conversation can carry on by itself at the reset.',
    });
    service.hookCleared('inst-1');
    // No reset time from the CLI: nothing to wait for.
    answer = usedUp();
    await conversationStopped();
    expect(service.resumeAtReset('s1', true)).toEqual({
      ok: false,
      reason: 'No reset time is known for its usage limit.',
    });
    expect(service.resumeAtReset('nobody', true)).toEqual({
      ok: false,
      reason: 'It is not stopped on a usage limit.',
    });
  });

  it('is forgotten with its stop when a later turn runs', async () => {
    await conversationStopped();
    service.resumeAtReset('s1', true);
    service.threadCleared('inst-1');
    answer = below;
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(resumes).toEqual([]);
  });
});

describe('the session moving on', () => {
  it('forgets a limit whose conversation was replaced, or whose session was deleted', async () => {
    service.hookStopped('inst-1');
    await settle();
    workspace.sessions[0] = { ...workspace.sessions[0], claudeSessionId: 'conv-2' };
    service.sync();
    expect(service.state().sessions).toEqual({});
  });
});

describe('a whole harness at its limit', () => {
  it('is limited only by a window every model counts against', async () => {
    answer = {
      available: true,
      checkedAt: T0,
      windows: [
        { id: 'opus', kind: 'weekly', usedPercent: 100, resetsAt: T0 + HOUR, model: 'Opus' },
      ],
    };
    await service.refreshHarnesses([{ harnessId: 'h1', driver, config: { extraArgs: [] } }]);
    expect(service.limitedUntil('h1')).toBeUndefined();
    answer = usedUp(T0 + HOUR);
    vi.setSystemTime(T0 + 2 * 60_000);
    await service.refreshHarnesses([{ harnessId: 'h1', driver, config: { extraArgs: [] } }]);
    expect(service.limitedUntil('h1')).toBe(T0 + HOUR);
    expect(service.state().harnesses).toEqual({ h1: { resetsAt: T0 + HOUR } });
  });
});
