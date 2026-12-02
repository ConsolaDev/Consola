import { describe, expect, it } from 'vitest';
import {
  belongsToRunner,
  endReported,
  isSeenBy,
  nextStatus,
  readStartRequest,
  runnerFailure,
  transition,
} from './cloudSession.js';
import type { CloudSession, CloudSessionStatus } from './cloudSession.js';

const session = (status: CloudSessionStatus): CloudSession => ({
  id: 'session-1',
  workspaceId: 'acme',
  personId: 'person-1',
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status,
  title: null,
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 100,
  endedAt: null,
  origin: null,
  agentRun: null,
});

describe('nextStatus', () => {
  it.each([
    ['starting', 'running', 'running'],
    ['starting', 'failed', 'failed'],
    ['running', 'stopped', 'stopped'],
    ['running', 'failed', 'failed'],
    // Not a step the lifecycle has: the status stays.
    ['starting', 'stopped', 'starting'],
    ['running', 'running', 'running'],
    ['stopped', 'running', 'stopped'],
    ['stopped', 'failed', 'stopped'],
    ['failed', 'running', 'failed'],
    ['failed', 'stopped', 'failed'],
  ] as const)('%s with %s is %s', (current, update, expected) => {
    expect(nextStatus(current, update)).toBe(expected);
  });
});

describe('transition', () => {
  it('sets endedAt on reaching stopped or failed', () => {
    expect(transition(session('running'), 'stopped', 200)).toMatchObject({
      status: 'stopped',
      endedAt: 200,
    });
    expect(transition(session('starting'), 'failed', 300)).toMatchObject({
      status: 'failed',
      endedAt: 300,
    });
  });

  it('leaves endedAt null while the session lives', () => {
    expect(transition(session('starting'), 'running', 200)).toMatchObject({
      status: 'running',
      endedAt: null,
    });
  });

  it('never moves an ended session, nor changes its end', () => {
    const ended = { ...session('stopped'), endedAt: 150 };
    expect(transition(ended, 'failed', 999)).toEqual(ended);
    expect(transition(ended, 'running', 999)).toEqual(ended);
  });
});

describe('endReported', () => {
  it.each([
    // A live session takes the end a runner reported, `starting` included: its `running` may have
    // been lost while the runner's socket was down.
    ['starting', 'stopped', 'stopped'],
    ['starting', 'failed', 'failed'],
    ['running', 'stopped', 'stopped'],
    ['running', 'failed', 'failed'],
    // An ended session keeps its own end.
    ['stopped', 'failed', 'stopped'],
    ['failed', 'stopped', 'failed'],
  ] as const)('%s reported %s is %s', (current, reported, expected) => {
    expect(endReported(current, reported)).toBe(expected);
  });
});

describe('runnerFailure', () => {
  it("keeps the runner's message, with no code of the app's", () => {
    expect(runnerFailure('clone-failed')).toEqual({ error: 'clone-failed', errorCode: null });
  });

  it("gives a failure the runner left unexplained the app's code, so it is never neither", () => {
    expect(runnerFailure(undefined)).toEqual({ error: null, errorCode: 'runner_failed' });
  });
});

describe('belongsToRunner', () => {
  it('is true only for the runner the row names, in its workspace', () => {
    const row = session('running');
    expect(belongsToRunner(row, { workspaceId: 'acme', runnerId: 'runner-1' })).toBe(true);
    expect(belongsToRunner(row, { workspaceId: 'acme', runnerId: 'runner-2' })).toBe(false);
    // Runners name themselves, so one id can serve two workspaces: the workspace decides too.
    expect(belongsToRunner(row, { workspaceId: 'globex', runnerId: 'runner-1' })).toBe(false);
  });
});

describe('readStartRequest', () => {
  it('reads exactly a repository and a harness', () => {
    expect(readStartRequest({ repository: 'sprocket/catalog-portal', harness: 'codex' })).toEqual({
      ok: true,
      value: { repository: 'sprocket/catalog-portal', harness: 'codex' },
    });
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'sprocket/catalog-portal'],
    ['no harness', { repository: 'sprocket/catalog-portal' }],
    ['no repository', { harness: 'claude' }],
    [
      'an extra field',
      { repository: 'sprocket/catalog-portal', harness: 'claude', workspaceId: 'x' },
    ],
    ['a repository that is not owner/name', { repository: '../etc', harness: 'claude' }],
    ['a harness nobody runs', { repository: 'sprocket/catalog-portal', harness: 'vim' }],
    ['a number for a repository', { repository: 7, harness: 'claude' }],
  ])('refuses %s', (_name, body) => {
    expect(readStartRequest(body).ok).toBe(false);
  });
});

describe('isSeenBy', () => {
  const automation = {
    kind: 'automation' as const,
    factoryId: 'factory-1',
    factoryName: 'Code review',
    automation: 'review',
    agent: 'orchestrator',
    item: {
      kind: 'pull_request' as const,
      repository: 'sprocket/catalog-portal',
      number: 7,
      url: 'https://github.com/sprocket/catalog-portal/pull/7',
      title: 'Prices',
      headSha: 'a'.repeat(40),
    },
  };
  const web = {
    kind: 'web' as const,
    factoryId: 'factory-1',
    factoryName: 'Code review',
    agent: 'orchestrator',
    title: 'Price it',
  };
  const of = (personId: string | null, origin: CloudSession['origin']): CloudSession => ({
    ...session('running'),
    personId,
    origin,
  });
  const dana = { workspaceId: 'acme', personId: 'person-dana' };
  const fay = { workspaceId: 'acme', personId: 'person-fay' };

  // The store's `seenBy` reads the same rule in SQL: `cloudSessions.test.ts` holds it to this table.
  it.each([
    ["a person's session on a repository, by them", of('person-dana', null), dana, true],
    ["a person's session on a repository, by another", of('person-dana', null), fay, false],
    ["an automation's run, by anyone of the workspace", of(null, automation), fay, true],
    ["a person's session with a factory, by them", of('person-dana', web), dana, true],
    ["a person's session with a factory, by another", of('person-dana', web), fay, false],
    [
      'anything, from another workspace',
      of(null, automation),
      { workspaceId: 'globex', personId: 'person-dana' },
      false,
    ],
  ] as const)('%s: %s', (_what, held, viewer, seen) => {
    expect(isSeenBy(held, viewer)).toBe(seen);
  });
});
