import { OFFER_HOLD_SECONDS, TAKEOVER_WITHIN_SECONDS } from '@consola/runner-protocol';
import { describe, expect, it } from 'vitest';
import type { CloudSession } from './cloudSession.js';
import type { PoolSettings, RunnerLease, StartFacts } from './runnerLease.js';
import {
  coveredSpelling,
  REFUSAL_CODES,
  SHARED_POOL,
  startRefusal,
  sweepStep,
  takesSlot,
  unleasedEnd,
  waitingOf,
} from './runnerLease.js';

const settings: PoolSettings = {
  leaseSeconds: 90,
  maxSessionsPerWorkspace: 5,
  startWaitSeconds: 900,
  sweepFrom: 1000,
};

const lease = (over: Partial<RunnerLease> = {}): RunnerLease => ({
  workspaceId: 'ws-sprocket',
  sessionId: 'session-1',
  pool: SHARED_POOL,
  harness: 'claude',
  number: 1,
  runnerId: 'runner-1',
  expiresAt: 2000,
  renewedAt: 1910,
  takeover: false,
  queuedAt: 1000,
  offeredAt: null,
  stopAsked: false,
  stopToldAt: null,
  sandboxId: 'sandbox-1',
  gitPin: null,
  gitTokenExpiresAt: null,
  ...over,
});
const live = { status: 'running' } as const;
const ended = { status: 'stopped' } as const;

describe('sweepStep', () => {
  const unheldStart = { runnerId: null, expiresAt: null, renewedAt: null, sandboxId: null };
  const unheldTakeover = {
    ...unheldStart,
    takeover: true,
    renewedAt: 5000,
    sandboxId: 'sandbox-1',
  };
  const cases: Array<[string, RunnerLease, Pick<CloudSession, 'status'>, number, unknown]> = [
    [
      'before sweepFrom a run-out lease is none',
      lease({ expiresAt: 900 }),
      live,
      999,
      { kind: 'none' },
    ],
    [
      'at sweepFrom a run-out lease is acted on',
      lease({ expiresAt: 950, renewedAt: 860 }),
      live,
      1000,
      { kind: 'offer-takeover' },
    ],
    [
      'a held lease that runs out now has run out',
      lease({ expiresAt: 1200, renewedAt: 1110 }),
      live,
      1200,
      { kind: 'offer-takeover' },
    ],
    [
      'before sweepFrom an unheld takeover past the window is none',
      lease({ ...unheldTakeover, renewedAt: 100 }),
      live,
      999,
      { kind: 'none' },
    ],
    ['a held lease still ahead is none', lease({ expiresAt: 2000 }), live, 1500, { kind: 'none' }],
    [
      'a run-out lease of an ended session is released',
      lease({ expiresAt: 1100 }),
      ended,
      1200,
      { kind: 'release-ended' },
    ],
    [
      'a run-out lease with no sandbox ends runner_lost',
      lease({ expiresAt: 1100, sandboxId: null }),
      live,
      1200,
      { kind: 'end', code: 'runner_lost' },
    ],
    [
      'a run-out lease past the takeover window ends runner_lost',
      lease({ expiresAt: 1100, renewedAt: 1010 }),
      live,
      1010 + TAKEOVER_WITHIN_SECONDS,
      { kind: 'end', code: 'runner_lost' },
    ],
    [
      'a run-out lease within the window is offered for takeover',
      lease({ expiresAt: 1100, renewedAt: 1010 }),
      live,
      1010 + TAKEOVER_WITHIN_SECONDS - 1,
      { kind: 'offer-takeover' },
    ],
    [
      'an unheld takeover of an ended session is released',
      lease({ ...unheldTakeover, renewedAt: 1000 }),
      ended,
      1100,
      { kind: 'release-ended' },
    ],
    [
      'an unheld takeover past the window ends runner_lost',
      lease({ ...unheldTakeover, renewedAt: 1000 }),
      live,
      1000 + TAKEOVER_WITHIN_SECONDS,
      { kind: 'end', code: 'runner_lost' },
    ],
    [
      'an unheld takeover within the window is none',
      lease({ ...unheldTakeover, renewedAt: 1000 }),
      live,
      1000 + TAKEOVER_WITHIN_SECONDS - 1,
      { kind: 'none' },
    ],
    [
      'an unheld start of an ended session is released',
      lease({ ...unheldStart, queuedAt: 1000 }),
      ended,
      1100,
      { kind: 'release-ended' },
    ],
    [
      'an unheld start that waited too long ends',
      lease({ ...unheldStart, queuedAt: 1000 }),
      live,
      1900,
      { kind: 'end', code: 'start_waited_too_long' },
    ],
    [
      'an unheld start still waiting is none',
      lease({ ...unheldStart, queuedAt: 1000 }),
      live,
      1899,
      { kind: 'none' },
    ],
    [
      'an unheld start of an ended session before sweepFrom is none',
      lease({ ...unheldStart, queuedAt: 100 }),
      ended,
      999,
      { kind: 'none' },
    ],
  ];
  it.each(cases)('%s', (_name, l, session, now, expected) => {
    expect(sweepStep(l, session, now, settings)).toEqual(expected);
  });
});

describe('startRefusal', () => {
  const repo = 'sprocket/catalog-portal';
  const facts = (over: Partial<StartFacts> = {}): StartFacts => ({
    runners: 'online',
    harnessesRun: ['claude'],
    harnessesWithKeys: ['claude'],
    repositories: [repo],
    ...over,
  });
  const start = { repository: repo, harness: 'claude' } as const;

  it('accepts a start that is covered', () => {
    expect(startRefusal(facts(), start)).toBeNull();
  });
  it('refuses offline runners before anything else', () => {
    const f = facts({
      runners: 'offline',
      repositories: 'unavailable',
      harnessesWithKeys: [],
      harnessesRun: [],
    });
    expect(startRefusal(f, start)).toBe('runners_offline');
  });
  it('says github_unavailable only for a start with a repository', () => {
    expect(startRefusal(facts({ repositories: 'unavailable' }), start)).toBe('github_unavailable');
    expect(
      startRefusal(facts({ repositories: 'unavailable' }), { repository: null, harness: 'claude' }),
    ).toBeNull();
  });
  it('refuses a repository the list does not cover, in any case', () => {
    expect(startRefusal(facts({ repositories: [] }), start)).toBe('repository_not_covered');
    expect(
      startRefusal(facts(), { repository: 'Sprocket/Catalog-Portal', harness: 'claude' }),
    ).toBeNull();
  });
  it('needs no repository list for a start with none', () => {
    expect(
      startRefusal(facts({ repositories: [] }), { repository: null, harness: 'claude' }),
    ).toBeNull();
  });
  it('checks GitHub and the repository before the model key', () => {
    const noKeys = { harnessesWithKeys: [], harnessesRun: [] };
    expect(startRefusal(facts({ ...noKeys, repositories: 'unavailable' }), start)).toBe(
      'github_unavailable',
    );
    expect(startRefusal(facts({ ...noKeys, repositories: [] }), start)).toBe(
      'repository_not_covered',
    );
  });
  it('checks the model key before the harness being run', () => {
    expect(startRefusal(facts({ harnessesWithKeys: [], harnessesRun: [] }), start)).toBe(
      'no_model_key',
    );
    expect(startRefusal(facts({ harnessesRun: [] }), start)).toBe('harness_not_run');
  });
});

describe('coveredSpelling', () => {
  const facts = (repositories: StartFacts['repositories']): StartFacts => ({
    runners: 'online',
    harnessesRun: ['claude'],
    harnessesWithKeys: ['claude'],
    repositories,
  });

  it('is the repository as the facts spell it, compared in any case', () => {
    const listed = facts(['Sprocket/Catalog-Portal']);
    expect(coveredSpelling(listed, 'sprocket/catalog-portal')).toBe('Sprocket/Catalog-Portal');
    expect(coveredSpelling(listed, 'Sprocket/Catalog-Portal')).toBe('Sprocket/Catalog-Portal');
  });
  it('is null for a repository the facts do not list, or could not read', () => {
    expect(coveredSpelling(facts(['sprocket/billing']), 'sprocket/catalog-portal')).toBeNull();
    expect(coveredSpelling(facts('unavailable'), 'sprocket/catalog-portal')).toBeNull();
  });
});

describe('REFUSAL_CODES', () => {
  it("records each refusal as an agent run's code", () => {
    expect(REFUSAL_CODES).toEqual({
      runners_offline: 'runner_unavailable',
      github_unavailable: 'github_unavailable',
      repository_not_covered: 'repository_not_offered',
      no_model_key: 'no_model_key',
      harness_not_run: 'harness_not_offered',
    });
  });
});

describe('takesSlot', () => {
  it('is true for a held lease of a live session', () => {
    expect(takesSlot(lease(), live)).toBe(true);
  });
  it('is true for an unheld takeover of a live session', () => {
    expect(takesSlot(lease({ runnerId: null, takeover: true }), live)).toBe(true);
  });
  it('is false for an ended session', () => {
    expect(takesSlot(lease(), ended)).toBe(false);
  });
  it('is false for an unheld start', () => {
    expect(takesSlot(lease({ runnerId: null, takeover: false }), live)).toBe(false);
  });
});

describe('waitingOf', () => {
  const start = (queuedAt: number) => lease({ runnerId: null, takeover: false, queuedAt });
  it('is workspace_cap at the cap', () => {
    expect(waitingOf(start(1000), 5, 1001, settings)).toBe('workspace_cap');
    expect(waitingOf(start(1000), 6, 1001, settings)).toBe('workspace_cap');
  });
  it('is workspace_cap for a start queued long ago at the cap, never runner_room', () => {
    expect(waitingOf(start(1000), 5, 1000 + OFFER_HOLD_SECONDS + 1, settings)).toBe(
      'workspace_cap',
    );
  });
  it('is runner_room once queued past the offer hold', () => {
    expect(waitingOf(start(1000), 4, 1000 + OFFER_HOLD_SECONDS + 1, settings)).toBe('runner_room');
  });
  it('is null while young and under the cap', () => {
    expect(waitingOf(start(1000), 4, 1000 + OFFER_HOLD_SECONDS, settings)).toBeNull();
  });
  it('is null for anything but an unheld start', () => {
    expect(waitingOf(lease(), 9, 5000, settings)).toBeNull();
    expect(waitingOf(lease({ runnerId: null, takeover: true }), 9, 5000, settings)).toBeNull();
  });
});

describe('unleasedEnd', () => {
  const unleased = (status: CloudSession['status'], createdAt: number) => ({ status, createdAt });
  it('ends a running session runner_lost at once', () => {
    expect(unleasedEnd(unleased('running', 1999), 2000, settings)).toBe('runner_lost');
  });
  it('leaves a starting session younger than the longest wait', () => {
    expect(unleasedEnd(unleased('starting', 1101), 2000, settings)).toBeNull();
  });
  it('ends a starting session runner_unreachable once it was made the longest wait ago', () => {
    expect(unleasedEnd(unleased('starting', 1100), 2000, settings)).toBe('runner_unreachable');
    expect(unleasedEnd(unleased('starting', 100), 2000, settings)).toBe('runner_unreachable');
  });
  it('ends nothing before sweepFrom, nor a session that ended', () => {
    expect(unleasedEnd(unleased('running', 100), 999, settings)).toBeNull();
    expect(unleasedEnd(unleased('starting', 0), 999, settings)).toBeNull();
    expect(unleasedEnd(unleased('stopped', 100), 2000, settings)).toBeNull();
    expect(unleasedEnd(unleased('failed', 100), 2000, settings)).toBeNull();
  });
});
