import { describe, expect, it } from 'vitest';
import { CODE_REVIEW_TEAM_FILES, parseAgentTeam } from '@consola/factory-spec';
import {
  AGENT_RUN_TITLE_MAX,
  agentRunError,
  agentRunRecord,
  webOrigin,
  webRequestStart,
  webSessionTitle,
} from './agentRun.js';
import type { CloudSession } from './cloudSession.js';
import { checkRun, isPrivateRun } from './run.js';

const PERMALINK = 'https://sprocket.slack.com/archives/C0CATALOG/p1795000000000100';

/** A request from Slack, as its session holds it. */
const slackSession = (over: Partial<CloudSession> = {}): CloudSession => ({
  id: 'session-1',
  workspaceId: 'sprocket',
  personId: null,
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'running',
  title: 'Code review · Slack: Price the catalog in euros',
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 1_795_000_000,
  endedAt: null,
  origin: {
    kind: 'slack',
    factoryId: 'factory-1',
    factoryName: 'Code review',
    agent: 'orchestrator',
    via: 'mention',
    message: {
      teamId: 'T0SPROCKET',
      channelId: 'C0CATALOG',
      threadTs: '1795000000.000100',
      messageTs: '1795000000.000100',
      permalink: PERMALINK,
      title: 'Price the catalog in euros',
    },
  },
  agentRun: null,
  ...over,
});

const facts = {
  factoryVersion: 2,
  text: 'The orchestrator is asked to price the catalog in euros.',
  createdAt: '2026-11-27T10:00:00.000Z',
  startedBy: 'person-alice',
};

describe('agentRunRecord, for a request from Slack', () => {
  it('is a request on the Slack message, started by the person who asked', () => {
    const record = agentRunRecord(slackSession(), facts, '2026-11-27T10:00:01.000Z');
    expect(record).toMatchObject({
      id: 'session-1',
      factoryId: 'factory-1',
      factoryVersion: 2,
      automation: null,
      status: 'running',
      trigger: 'event',
      triggerDetail: 'slack_mention',
      startedBy: 'person-alice',
      item: {
        url: PERMALINK,
        title: 'Price the catalog in euros',
        kind: 'slack',
        repo: null,
        number: null,
      },
      conversation: 'session-1',
      request: { text: facts.text },
    });
    if (record === null) throw new Error('no record');
    const checked = checkRun(record);
    expect(checked).toMatchObject({
      ok: true,
      run: { kind: 'request', title: 'Price the catalog in euros' },
    });
  });

  it('names a direct message as one', () => {
    const session = slackSession();
    if (session.origin?.kind !== 'slack') throw new Error('not from Slack');
    const dm = { ...session, origin: { ...session.origin, via: 'dm' as const } };
    expect(agentRunRecord(dm, facts, '2026-11-27T10:00:01.000Z')?.triggerDetail).toBe('slack_dm');
  });

  it('is started by nobody when the facts name no one, as an automation’s is', () => {
    const { startedBy: _, ...none } = facts;
    expect(agentRunRecord(slackSession(), none, '2026-11-27T10:00:01.000Z')?.startedBy).toBeNull();
  });
});

/** A person's session with a factory, started from the web app, as its session holds it. */
const webSession = (over: Partial<CloudSession> = {}): CloudSession => ({
  ...slackSession(),
  personId: 'person-alice',
  title: 'Price the catalog in euros',
  origin: webOrigin(
    { id: 'factory-1', name: 'Code review' },
    'orchestrator',
    '\n  Price the catalog in euros\nand round to cents.',
  ),
  ...over,
});

describe('a session with a factory, from the web app', () => {
  it('is titled by the first line of the message that says anything, on one line', () => {
    expect(webSessionTitle('\n \t\n  Price the\tcatalog  \r\nin euros')).toBe('Price the catalog');
    expect(webSessionTitle('One\u2028Two')).toBe('One');
    expect(webSessionTitle('   \n\n')).toBe('New session');
    const long = 'a'.repeat(AGENT_RUN_TITLE_MAX + 20);
    const title = webSessionTitle(long);
    expect([...title]).toHaveLength(AGENT_RUN_TITLE_MAX);
    expect(title.endsWith('…')).toBe(true);
  });

  it('comes from the factory, for its orchestrator, with that title', () => {
    expect(webSession().origin).toEqual({
      kind: 'web',
      factoryId: 'factory-1',
      factoryName: 'Code review',
      agent: 'orchestrator',
      title: 'Price the catalog in euros',
    });
  });

  it('is a private request on no item, started by the person, named by its title', () => {
    const record = agentRunRecord(webSession(), facts, '2026-11-27T10:00:01.000Z');
    expect(record).toMatchObject({
      id: 'session-1',
      automation: null,
      trigger: 'manual',
      triggerDetail: 'web',
      startedBy: 'person-alice',
      item: null,
      title: 'Price the catalog in euros',
      conversation: 'session-1',
      request: { text: facts.text },
    });
    if (record === null) throw new Error('no record');
    expect(isPrivateRun(record)).toBe(true);
    // Its text is the prompt Consola composed: the title is the person's line, not the prompt's.
    expect(checkRun(record)).toMatchObject({
      ok: true,
      run: { kind: 'request', title: 'Price the catalog in euros' },
    });
  });

  it("plans the orchestrator's start for the message, on the default branch", () => {
    const { team } = parseAgentTeam(CODE_REVIEW_TEAM_FILES);
    const start = webRequestStart(team, { text: 'Price it.', repository: null }, 'session-1');
    if (!start.ok) throw new Error(start.reason);
    expect(start.value.agent).toBe('orchestrator');
    expect(start.value.prompt).toContain('# Request from Consola');
    expect(start.value.checkout).toBeUndefined();
    const none = parseAgentTeam([]).team;
    expect(webRequestStart(none, { text: 'Price it.', repository: null }, 'session-1')).toEqual({
      ok: false,
      reason: expect.stringContaining('no orchestrator'),
    });
  });
});

describe('agentRunError', () => {
  it('is null until the run fails, then says why in words', () => {
    expect(agentRunError(slackSession())).toBeNull();
    expect(agentRunError(slackSession({ status: 'stopped', endedAt: 1_795_000_100 }))).toBeNull();
    expect(
      agentRunError(
        slackSession({ status: 'failed', errorCode: 'runner_restarted', endedAt: 1_795_000_100 }),
      ),
    ).toBe('The runner restarted, and the sandbox this run worked in is gone.');
    expect(
      agentRunError(
        slackSession({ status: 'failed', error: 'The sandbox ran out of disk.', endedAt: 1 }),
      ),
    ).toBe('The sandbox ran out of disk.');
    expect(agentRunError(slackSession({ agentRun: { state: 'failed' } }))).toBe(
      'The agent says its run failed.',
    );
    // Its last words are no reason, unless the host says they are.
    expect(
      agentRunError(slackSession({ agentRun: { state: 'failed', summary: 'Reading the diff.' } })),
    ).toBe('The agent says its run failed.');
  });

  it('is the reason the host gives a failed run, its first line alone', () => {
    const summary =
      'The run failed: This agent could not connect to its MCP server `tracker`, so this turn did not run.\n\nReading the diff.';
    const why =
      'This agent could not connect to its MCP server `tracker`, so this turn did not run.';
    const failed = slackSession({ agentRun: { state: 'failed', summary } });
    expect(agentRunError(failed)).toBe(why);
    // What ended the session itself comes first, and a run that has not failed has no error.
    expect(
      agentRunError({ ...failed, status: 'failed', error: 'The sandbox ran out of disk.' }),
    ).toBe('The sandbox ran out of disk.');
    expect(agentRunError(slackSession({ agentRun: { state: 'done', summary } }))).toBeNull();
  });
});
