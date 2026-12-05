import { describe, expect, it } from 'vitest';
import {
  checkRun,
  decodeCursor,
  encodeCursor,
  isPrivateRun,
  mayViewRun,
  phaseOf,
  RUN_STATUSES,
  TITLE_MAX,
  titleOf,
} from './run.js';
import type { RunWrite } from './run.js';

const T = '2026-11-20T10:00:00.000Z';

const run = (overrides: Partial<RunWrite> = {}): RunWrite => ({
  id: 'run-1',
  factoryId: 'factory-1',
  factoryVersion: 2,
  agent: 'orchestrator',
  status: 'running',
  trigger: 'event',
  triggerDetail: 'pull_request',
  startedBy: null,
  item: null,
  runner: 'cloud',
  request: { text: 'Ship the billing page.\nIt is late.' },
  conversation: 'run-1',
  summary: null,
  error: null,
  costUsd: null,
  createdAt: T,
  startedAt: T,
  finishedAt: null,
  updatedAt: T,
  ...overrides,
});

const problemsOf = (write: RunWrite) => {
  const checked = checkRun(write);
  return checked.ok ? [] : checked.problems.map((problem) => problem.field);
};

describe('phaseOf', () => {
  it('files every status under one phase', () => {
    expect(RUN_STATUSES.map((status) => [status, phaseOf(status)])).toEqual([
      ['queued', 'active'],
      ['running', 'active'],
      ['waiting', 'needs-you'],
      ['completed', 'completed'],
      ['failed', 'failed'],
      ['cancelled', 'stopped'],
    ]);
  });
});

describe('titleOf', () => {
  it("is an item's title first", () => {
    const item = {
      url: 'https://github.com/a/b/pull/1',
      title: 'Fix login',
      kind: 'pr' as const,
      repo: 'a/b',
      number: 1,
    };
    expect(titleOf({ ...run(), item })).toBe('Fix login');
  });

  it("is the request's first line that holds anything, else Request", () => {
    expect(titleOf(run())).toBe('Ship the billing page.');
    expect(titleOf(run({ request: { text: '\n  \n\tHello\n' } }))).toBe('Hello');
    expect(titleOf(run({ request: { text: ' \n ' } }))).toBe('Request');
  });

  it(`is one line of at most ${TITLE_MAX} characters`, () => {
    const title = titleOf(run({ request: { text: 'é'.repeat(300) } }));
    expect([...title]).toHaveLength(TITLE_MAX);
    expect(title.endsWith('…')).toBe(true);
    const item = {
      url: 'https://x.test/1',
      title: 'a\u0007b\tc',
      kind: null,
      repo: null,
      number: null,
    };
    expect(titleOf({ ...run(), item })).toBe('a b c');
  });
});

describe('checkRun', () => {
  it('takes a good run, deriving its title and phase', () => {
    expect(checkRun(run())).toEqual({
      ok: true,
      run: { ...run(), title: 'Ship the billing page.', phase: 'active' },
    });
    const checked = checkRun(run({ status: 'waiting' }));
    expect(checked.ok && checked.run.phase).toBe('needs-you');
  });

  it('takes a conversation that names a cloud session', () => {
    expect(problemsOf(run({ conversation: 'b1c2d3e4-0000-4000-8000-000000000001' }))).toEqual([]);
    expect(problemsOf(run({ conversation: 'not a session' }))).toEqual(['conversation']);
    expect(problemsOf(run({ conversation: '' }))).toEqual(['conversation']);
  });

  it('names its first agent on one line', () => {
    expect(problemsOf(run({ agent: 'lead' }))).toEqual([]);
    expect(problemsOf(run({ agent: '' }))).toEqual(['agent']);
    expect(problemsOf(run({ agent: 'lead\nreview' }))).toEqual(['agent']);
    expect(problemsOf(run({ agent: 'a'.repeat(129) }))).toEqual(['agent']);
  });

  it('refuses a status or trigger it does not know, the steps engine’s among them', () => {
    for (const status of ['paused', 'needs-approval', 'rejected', 'expired']) {
      expect(problemsOf(run({ status: status as never }))).toEqual(['status']);
    }
    for (const trigger of ['webhook', 'cron', 'poll']) {
      expect(problemsOf(run({ trigger: trigger as never }))).toEqual(['trigger']);
    }
  });

  it('takes an item only at an https address, of a kind it knows', () => {
    const item = {
      url: 'http://github.com/a/b/pull/1',
      title: 'Fix',
      kind: 'pr' as const,
      repo: 'a/b',
      number: 1,
    };
    expect(problemsOf(run({ item }))).toEqual(['item.url']);
    expect(problemsOf(run({ item: { ...item, url: 'javascript:alert(1)' } }))).toEqual([
      'item.url',
    ]);
    expect(problemsOf(run({ item: { ...item, url: 'https://github.com/a/b/pull/1' } }))).toEqual(
      [],
    );
    expect(problemsOf(run({ item: { ...item, url: 'https://x.test', number: 0 } }))).toEqual([
      'item.number',
    ]);
    expect(
      problemsOf(run({ item: { ...item, url: 'https://x.test', kind: 'issue' as never } })),
    ).toEqual(['item.kind']);
  });

  it('refuses text a database cannot hold, wherever it is', () => {
    expect(problemsOf(run({ summary: 'a\u0000b' }))).toEqual(['summary']);
    expect(problemsOf(run({ error: '\uD800' }))).toEqual(['error']);
    expect(problemsOf(run({ request: { text: 'ok\u0000' } }))).toEqual(['request.text']);
  });

  it('refuses times it cannot store, ids it does not take, and costs below zero', () => {
    expect(problemsOf(run({ createdAt: 'yesterday' }))).toEqual(['createdAt']);
    expect(problemsOf(run({ updatedAt: '2026-11-20T10:00:00.123456Z' }))).toEqual(['updatedAt']);
    expect(problemsOf(run({ id: 'has space' }))).toEqual(['id']);
    expect(problemsOf(run({ costUsd: -1 }))).toEqual(['costUsd']);
    expect(problemsOf(run({ factoryVersion: 0 }))).toEqual(['factoryVersion']);
  });

  it("refuses a request's text over 64 KB", () => {
    expect(problemsOf(run({ request: { text: 'a'.repeat(64 * 1024 + 1) } }))).toEqual([
      'request.text',
    ]);
  });
});

describe('the cursor', () => {
  it('reads back what it was made from', () => {
    const cursor = { createdAt: T, id: 'run-1' };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(encodeCursor(cursor)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('is null for anything the list did not hand out', () => {
    for (const text of [
      '',
      'not a cursor!',
      btoa('[1,2]'),
      btoa('["yesterday","run-1"]'),
      btoa('{}'),
    ]) {
      expect(decodeCursor(text.replace(/=+$/, ''))).toBeNull();
    }
  });
});

describe('a private run', () => {
  it('is a request a person made from the web app, which only its starter sees', () => {
    const web = run({ trigger: 'manual', triggerDetail: 'web', startedBy: 'person-dana' });
    expect(isPrivateRun(web)).toBe(true);
    expect(mayViewRun(web, 'person-dana')).toBe(true);
    expect(mayViewRun(web, 'person-fay')).toBe(false);
    for (const triggerDetail of [null, 'slack_mention', 'pull_request', 'webhook']) {
      const other = run({ triggerDetail, startedBy: 'person-dana' });
      expect(isPrivateRun(other)).toBe(false);
      expect(mayViewRun(other, 'person-fay')).toBe(true);
    }
  });
});

describe('a title of its own', () => {
  it("names a run in place of its request's first line, on one line", () => {
    const checked = checkRun(run({ title: '  Price the\ncatalog  ' }));
    expect(checked).toMatchObject({ ok: true, run: { title: 'Price the catalog' } });
    // An empty one says nothing: the request names it, as it would without one.
    const blank = checkRun(run({ title: ' \n ' }));
    expect(blank).toMatchObject({ ok: true, run: { title: titleOf(run()) } });
  });
});
