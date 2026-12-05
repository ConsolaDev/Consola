import { describe, expect, it } from 'vitest';
import type { RunStatus, RunSummary } from './runs';
import {
  agoInWords,
  costInWords,
  durationInWords,
  itemKindOf,
  itemLabel,
  itemLinkWords,
  itemNoun,
  lookOf,
  PHASE_HINTS,
  PHASE_LABELS,
  runnerWords,
  slackSourceOf,
  isWebRequest,
  WEB_SOURCE_WORDS,
  statusWords,
  triggerWords,
  versionWords,
  workedFor,
} from './runWords';

/** A run as the API answers one, with what a test changes. */
function aRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: 'run-1',
    kind: 'request',
    title: 'Review the pull request',
    status: 'running',
    phase: 'active',
    waitingOn: null,
    factory: { id: 'f-1', name: 'Reviews', version: 2 },
    teamId: 't-1',
    automation: null,
    parentId: null,
    trigger: 'manual',
    triggerDetail: null,
    startedBy: 'p-ada',
    item: null,
    runner: 'cloud',
    progress: null,
    children: null,
    summary: null,
    error: null,
    costUsd: null,
    createdAt: '2026-11-23T10:00:00.000Z',
    startedAt: '2026-11-23T10:00:05.000Z',
    finishedAt: null,
    updatedAt: '2026-11-23T10:01:00.000Z',
    ...overrides,
  };
}

const NOW = Date.parse('2026-11-23T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe('PHASE_LABELS', () => {
  it('says each phase as the chips name it', () => {
    expect(PHASE_LABELS).toEqual({
      active: 'Running',
      completed: 'Complete',
      failed: 'Failed',
      'needs-you': 'Blocked',
      stopped: 'Cancelled',
    });
    expect(Object.keys(PHASE_HINTS).sort()).toEqual(Object.keys(PHASE_LABELS).sort());
  });
});

describe('statusWords', () => {
  it('says a status', () => {
    expect(statusWords(aRun({ status: 'needs-approval', phase: 'needs-you' }))).toBe(
      'Needs approval',
    );
    expect(statusWords(aRun({ status: 'expired', phase: 'failed' }))).toBe('Expired');
  });

  it('says a run that waits on a person waits for an answer', () => {
    expect(statusWords(aRun({ status: 'waiting', waitingOn: 'person', phase: 'needs-you' }))).toBe(
      'Waiting for an answer',
    );
  });

  it('says only the status of a run that waits on anything else', () => {
    expect(statusWords(aRun({ status: 'waiting', waitingOn: 'run', phase: 'active' }))).toBe(
      'Waiting',
    );
    expect(statusWords(aRun({ status: 'running', phase: 'needs-you' }))).toBe('Running');
  });

  it('still says a status a newer API sends', () => {
    expect(statusWords(aRun({ status: 'paused-for-lunch' as RunStatus }))).toBe('Paused for lunch');
  });
});

describe('lookOf', () => {
  const look = (run: Partial<RunSummary>) => lookOf(aRun(run));

  it('draws each status', () => {
    expect(look({ status: 'queued', phase: 'active' })).toBe('queued');
    expect(look({ status: 'running', phase: 'active' })).toBe('running');
    expect(look({ status: 'waiting', waitingOn: 'run', phase: 'active' })).toBe('running');
    expect(look({ status: 'needs-approval', phase: 'needs-you' })).toBe('needs-you');
    expect(look({ status: 'waiting', waitingOn: 'person', phase: 'needs-you' })).toBe('question');
    expect(look({ status: 'completed', phase: 'completed' })).toBe('completed');
    expect(look({ status: 'expired', phase: 'failed' })).toBe('failed');
    expect(look({ status: 'rejected', phase: 'stopped' })).toBe('stopped');
  });

  it('draws a run the API says waits on someone as waiting on someone', () => {
    expect(look({ status: 'running', phase: 'needs-you' })).toBe('needs-you');
    expect(look({ status: 'waiting', waitingOn: 'run', phase: 'needs-you' })).toBe('needs-you');
  });

  it('draws a status a newer API sends by its phase', () => {
    expect(look({ status: 'thinking' as RunStatus, phase: 'active' })).toBe('running');
    expect(look({ status: 'thinking' as RunStatus, phase: 'odd' as RunSummary['phase'] })).toBe(
      'stopped',
    );
  });
});

describe('triggerWords', () => {
  it('names an event and a person, and says any other way started the run automatically', () => {
    expect(triggerWords('event')).toBe('Event');
    expect(triggerWords('manual')).toBe('By a person');
    expect(triggerWords('cron')).toBe('Started automatically');
    expect(triggerWords('poll')).toBe('Started automatically');
  });
});

describe('itemLabel', () => {
  const item = {
    url: 'https://github.com/acme/app/pull/12',
    title: 'Fix login',
    kind: 'pr' as const,
    repo: 'acme/app',
    number: 12,
  };

  it('is the repository’s name and the number', () => {
    expect(itemLabel(item)).toBe('app #12');
    expect(itemLabel({ ...item, repo: null })).toBe('#12');
  });

  it('is the title for an item with no number', () => {
    expect(itemLabel({ ...item, number: null, kind: null })).toBe('Fix login');
  });

  it('is Slack for a Slack message, whose title is the request’s own', () => {
    expect(itemLabel(slackItem)).toBe('Slack');
  });
});

/** A request's Slack message, as the API's item names it (CON-144). */
const slackItem = {
  url: 'https://sprocket.slack.com/archives/C024BE91L/p1732700000000100',
  title: 'Can you look at the flaky checkout test in catalog-portal?',
  kind: 'slack' as const,
  repo: null,
  number: null,
};

describe('an item’s kind', () => {
  it('is the API’s kind, Slack’s included', () => {
    expect(itemKindOf({ kind: 'pr' })).toBe('pr');
    expect(itemKindOf({ kind: 'issue' })).toBe('issue');
    expect(itemKindOf({ kind: 'slack' })).toBe('slack');
  });

  it('is other for none, and for a kind a newer API sends', () => {
    expect(itemKindOf({ kind: null })).toBe('other');
    expect(itemKindOf({ kind: 'ticket' })).toBe('other');
  });

  it('is said in a sentence, and on its link', () => {
    expect(itemNoun(slackItem)).toBe('Slack message');
    expect(itemNoun({ kind: 'pr' })).toBe('pull request');
    expect(itemNoun({ kind: null })).toBe('item');
    expect(itemLinkWords(slackItem)).toBe('Open in Slack');
    expect(
      itemLinkWords({
        url: 'https://github.com/sprocket/catalog-portal/pull/12',
        title: 'Fix login',
        kind: 'pr',
        repo: 'sprocket/catalog-portal',
        number: 12,
      }),
    ).toBe('Open the pull request catalog-portal #12');
  });
});

describe('Slack as a run’s source', () => {
  it('says a mention and a direct message, with the message’s permalink', () => {
    expect(slackSourceOf({ triggerDetail: 'slack_mention', item: slackItem })).toEqual({
      words: 'Mentioned in Slack',
      url: slackItem.url,
    });
    expect(slackSourceOf({ triggerDetail: 'slack_reply', item: slackItem })).toEqual({
      words: 'Reply in a Slack thread',
      url: slackItem.url,
    });
    expect(slackSourceOf({ triggerDetail: 'slack_dm', item: slackItem })).toEqual({
      words: 'Direct message in Slack',
      url: slackItem.url,
    });
  });

  it('is Slack for either sign alone', () => {
    expect(slackSourceOf({ triggerDetail: 'slack_dm', item: null })).toEqual({
      words: 'Direct message in Slack',
      url: null,
    });
    expect(slackSourceOf({ triggerDetail: null, item: slackItem })).toEqual({
      words: 'From Slack',
      url: slackItem.url,
    });
  });

  it('links a permalink only on https', () => {
    const plain = { ...slackItem, url: 'http://sprocket.slack.com/archives/C1/p1' };
    expect(slackSourceOf({ triggerDetail: 'slack_mention', item: plain })?.url).toBeNull();
  });

  it('is none for a run that did not come from Slack', () => {
    expect(slackSourceOf({ triggerDetail: 'pull_request.opened', item: null })).toBeNull();
    expect(slackSourceOf({ triggerDetail: null, item: { ...slackItem, kind: 'pr' } })).toBeNull();
    // A property of every object is no trigger.
    expect(slackSourceOf({ triggerDetail: 'toString', item: null })).toBeNull();
  });
});

describe('a request from the web app', () => {
  it('is a request whose trigger detail is `web`', () => {
    expect(isWebRequest({ kind: 'request', triggerDetail: 'web' })).toBe(true);
    expect(WEB_SOURCE_WORDS).toBe('Started in Consola');
  });

  it('is none for any other detail, or an automation run', () => {
    for (const triggerDetail of [null, 'slack_mention', 'Web', 'web_hook', 'pull_request']) {
      expect(isWebRequest({ kind: 'request', triggerDetail }), String(triggerDetail)).toBe(false);
    }
    expect(isWebRequest({ kind: 'automation', triggerDetail: 'web' })).toBe(false);
  });

  it('is never Slack', () => {
    expect(slackSourceOf({ triggerDetail: 'web', item: null })).toBeNull();
  });
});

describe('words for the facts', () => {
  it('says where it ran and which version', () => {
    expect(runnerWords('cloud')).toBe('Consola Cloud');
    expect(versionWords(3, 3)).toBe('v3');
    expect(versionWords(2, 5)).toBe('v2, v5 is the latest');
    expect(versionWords(2, null)).toBe('v2');
  });

  it('says a cost', () => {
    expect(costInWords(null)).toBeNull();
    expect(costInWords(0)).toBe('$0.00');
    expect(costInWords(0.004)).toBe('<$0.01');
    expect(costInWords(1234.5)).toBe('$1,234.50');
  });
});

describe('times', () => {
  it('says a duration as the desktop does', () => {
    expect(durationInWords(400)).toBe('<1s');
    expect(durationInWords(42_000)).toBe('42s');
    expect(durationInWords(185_000)).toBe('3m 5s');
    expect(durationInWords(3_840_000)).toBe('1h 04m');
  });

  it('measures how long a run worked, to now while it works', () => {
    expect(workedFor({ startedAt: null, finishedAt: null }, NOW)).toBeNull();
    expect(workedFor({ startedAt: ago(90_000), finishedAt: null }, NOW)).toBe(90_000);
    expect(workedFor({ startedAt: ago(90_000), finishedAt: ago(30_000) }, NOW)).toBe(60_000);
  });

  it('says how long ago', () => {
    expect(agoInWords(ago(20_000), NOW)).toBe('just now');
    expect(agoInWords(ago(5 * 60_000), NOW)).toBe('5m ago');
    expect(agoInWords(ago(3 * 3_600_000), NOW)).toBe('3h ago');
    expect(agoInWords(ago(2 * 86_400_000), NOW)).toBe('2d ago');
    expect(agoInWords(ago(30 * 86_400_000), NOW)).not.toMatch(/ago/);
    expect(agoInWords('not a time', NOW)).toBe('');
  });
});
