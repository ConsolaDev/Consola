import {
  CODE_REVIEW_TEAM_FILES,
  parseAgentTeam,
  readPlugin,
  SLACK_NO_REPLY,
} from '@consola/factory-spec';
import { readFollowUp } from '@consola/runner-protocol';
import { describe, expect, it } from 'vitest';
import { installedSkillsOf } from './agentRun.js';
import type { CloudSession } from './cloudSession.js';
import { followUpBody } from './followUp.js';
import type { SlackMessage } from './slackEvents.js';
import {
  factoryPageUrl,
  isQuietTurn,
  readTaken,
  slackFollowUpAuthor,
  SLACK_REPLY_FOLLOW_UP_AUTHOR,
  takenEntry,
  opensTurn,
  reportsRunActive,
  runPageUrl,
  shouldPost,
  SLACK_FOLLOW_UP_AUTHOR,
  SLACK_TEXT_MAX,
  slackAnswerFor,
  SUMMARY_CUT,
  turnAnswered,
  slackFollowUpKey,
  slackRequestStart,
  slackRequestTitle,
  slackStateOf,
  withoutBroadcasts,
} from './slackRequests.js';

/** A workspace with no plugin installed. */
const NONE_INSTALLED = installedSkillsOf([]);

const request = {
  kind: 'mention' as const,
  text: 'price the catalog in euros',
  slackUserId: 'U0ALICE',
  channelId: 'C0CATALOG',
  permalink: 'https://sprocket.slack.com/archives/C0CATALOG/p1795000000000100',
  repository: 'sprocket/catalog-portal',
};

describe('slackRequestTitle', () => {
  it("is the factory and the message's first line, on one line", () => {
    expect(slackRequestTitle('Code review', '\n  price the catalog\tin euros\nSee #42.')).toBe(
      'Code review · Slack: price the catalog in euros',
    );
  });

  it('is cut to 200 characters, with an ellipsis', () => {
    const title = slackRequestTitle('Code review', 'x'.repeat(500));
    expect([...title]).toHaveLength(200);
    expect(title.endsWith('…')).toBe(true);
  });
});

describe('the links Consola sends', () => {
  it("lead to the web app's pages", () => {
    expect(runPageUrl('http://localhost:5175', 'run/1')).toBe(
      'http://localhost:5175/#/runs/run%2F1',
    );
    expect(factoryPageUrl('http://localhost:5175', 'f-1')).toBe(
      'http://localhost:5175/#/factories/f-1/definition',
    );
  });
});

describe('slackRequestStart', () => {
  const { team } = parseAgentTeam(CODE_REVIEW_TEAM_FILES);

  it("is the orchestrator's plan for the message, on the default branch", () => {
    const start = slackRequestStart(team, request, 'run-1', NONE_INSTALLED);
    expect(start).toMatchObject({ ok: true, value: { agent: 'orchestrator' } });
    if (!start.ok) throw new Error(start.reason);
    expect(start.value).not.toHaveProperty('checkout');
    expect(start.value.prompt).toContain('```text\nprice the catalog in euros\n```');
  });

  it('carries the skills of the plugins installed for the workspace, and says which', () => {
    const files = {
      texts: [
        { path: '.claude-plugin/plugin.json', content: '{"name":"review-kit"}' },
        { path: 'skills/check/SKILL.md', content: '---\ndescription: Checks.\n---\nCheck.\n' },
      ],
      binaries: [],
    };
    const read = readPlugin(files);
    if (!read.ok) throw new Error('the plugin does not read');
    const start = slackRequestStart(
      team,
      request,
      'run-1',
      installedSkillsOf([
        {
          installId: 'install-1',
          name: 'review-kit',
          repository: 'sprocket/claude-code-marketplace',
          plugin: read.plugin,
          entry: {
            name: 'review-kit',
            description: '',
            keywords: [],
            source: { kind: 'path', path: 'plugins/review-kit' },
            manifest: {},
          },
          files,
        },
      ]),
    );
    if (!start.ok) throw new Error(start.reason);
    expect(start.plugins).toEqual({ carried: ['install-1'], leftOut: [] });
    expect(start.value).not.toHaveProperty('plugins');
    expect(start.value.prompt).toContain('- review-kit:check — Checks.');
  });

  it('says why a team with no orchestrator cannot plan one', () => {
    const start = slackRequestStart(
      { ...team, orchestrator: undefined, agents: [] },
      request,
      'r',
      NONE_INSTALLED,
    );
    expect(start).toMatchObject({ ok: false });
    if (start.ok) throw new Error('planned');
    expect(start.reason).toMatch(/^the run could not be planned: This factory has no orchestrator/);
  });
});

/** A session of a request from Slack, as `over` has it. */
const session = (over: Partial<CloudSession>): CloudSession => ({
  id: 'run-1',
  workspaceId: 'sprocket',
  personId: null,
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'running',
  title: null,
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 1,
  endedAt: null,
  origin: null,
  agentRun: null,
  ...over,
});

describe('a quiet turn', () => {
  const done = (summary: string) => session({ agentRun: { state: 'done', summary } });

  it("keeps which messages a plain reply took, beside each one's timestamp", () => {
    expect(takenEntry('1795000050.000100', 'reply')).toBe('1795000050.000100:reply');
    expect(takenEntry('1795000050.000100', 'mention')).toBe('1795000050.000100');
    expect(readTaken('1795000050.000100:reply')).toEqual({ ts: '1795000050.000100', reply: true });
    expect(readTaken('1795000050.000100')).toEqual({ ts: '1795000050.000100', reply: false });
  });

  it('is one whose answer is the marker and whose every message was a plain reply', () => {
    const reply = takenEntry('1.1', 'reply');
    expect(isQuietTurn(done(SLACK_NO_REPLY), [reply])).toBe(true);
    expect(isQuietTurn(done(`  ${SLACK_NO_REPLY}\n`), [reply, takenEntry('2.2', 'reply')])).toBe(
      true,
    );
    // A mention or a direct message always gets an answer, the marker as it came.
    expect(isQuietTurn(done(SLACK_NO_REPLY), [reply, takenEntry('2.2', 'mention')])).toBe(false);
    expect(isQuietTurn(done(SLACK_NO_REPLY), [takenEntry('2.2', 'dm')])).toBe(false);
    expect(isQuietTurn(done(SLACK_NO_REPLY), [])).toBe(false);
    expect(isQuietTurn(done(`${SLACK_NO_REPLY} Thanks!`), [reply])).toBe(false);
  });

  it("tells a live run of a plain reply in its author's label, which the host reads", () => {
    expect(slackFollowUpAuthor('mention')).toBe(SLACK_FOLLOW_UP_AUTHOR);
    expect(slackFollowUpAuthor('dm')).toBe(SLACK_FOLLOW_UP_AUTHOR);
    expect(slackFollowUpAuthor('reply')).toBe(
      'a teammate in Slack, in a plain reply: if not for you, end with exactly [no reply]',
    );
    expect(
      followUpBody({
        key: 'slack:C0CATALOG:1.1',
        text: 'lunch?',
        author: { personId: 'person-fay', label: SLACK_REPLY_FOLLOW_UP_AUTHOR },
      }).ok,
    ).toBe(true);
  });
});

describe("a request's turns", () => {
  it('are answered once done or stopped, never by a question', () => {
    expect(turnAnswered(null)).toBe(false);
    expect(turnAnswered('waiting')).toBe(false);
    expect(turnAnswered('done')).toBe(true);
    expect(turnAnswered('stopped')).toBe(true);
  });

  it('open the next when the run works again after the turn was answered', () => {
    const working = session({ agentRun: { state: 'working' } });
    expect(opensTurn(working, 'done')).toBe(true);
    expect(opensTurn(working, 'stopped')).toBe(true);
    // Working again after a question is the same turn, and so is working before any answer.
    expect(opensTurn(working, 'waiting')).toBe(false);
    expect(opensTurn(working, null)).toBe(false);
    // A new turn that waits on a person at once is one too.
    expect(opensTurn(session({ agentRun: { state: 'waiting' } }), 'done')).toBe(true);
    // Queued, done or ended is no new turn: the session still holds what was answered.
    expect(opensTurn(session({ status: 'starting' }), 'done')).toBe(false);
    const answered = session({ agentRun: { state: 'done' } });
    expect(opensTurn(answered, 'done')).toBe(false);
    expect(opensTurn(session({ status: 'stopped', endedAt: 2 }), 'done')).toBe(false);
    // Unless the change that called for this saw the run active: it worked and ended since.
    expect(opensTurn(answered, 'done', true)).toBe(true);
    expect(opensTurn(session({ status: 'stopped', endedAt: 2 }), 'done', true)).toBe(false);
  });

  it('read whether a change reports the run active from the change itself', () => {
    expect(reportsRunActive('running', { agentRun: { state: 'working' } })).toBe(true);
    expect(reportsRunActive('running', { agentRun: { state: 'waiting' } })).toBe(true);
    expect(
      reportsRunActive('starting', { status: 'running', agentRun: { state: 'working' } }),
    ).toBe(true);
    expect(reportsRunActive('running', { agentRun: { state: 'done' } })).toBe(false);
    expect(reportsRunActive('running', { status: 'running' })).toBe(false);
    expect(reportsRunActive('running', { status: 'stopped', agentRun: { state: 'working' } })).toBe(
      false,
    );
  });
});

describe('what Consola says in the thread', () => {
  const url = 'http://localhost:5175/#/runs/run-1';

  it('is something only once the run waits, ends or stops', () => {
    expect(slackStateOf(session({ status: 'starting' }))).toBeNull();
    expect(slackStateOf(session({}))).toBeNull();
    expect(slackStateOf(session({ agentRun: { state: 'waiting' } }))).toBe('waiting');
    expect(slackStateOf(session({ agentRun: { state: 'done' } }))).toBe('done');
    expect(slackStateOf(session({ agentRun: { state: 'failed' } }))).toBe('stopped');
    expect(slackStateOf(session({ status: 'stopped', endedAt: 2 }))).toBe('stopped');
    expect(slackStateOf(session({ status: 'failed', endedAt: 2 }))).toBe('stopped');
  });

  it('is posted once per state: a question only before the end, nothing after it', () => {
    expect(shouldPost(null, null)).toBe(false);
    expect(shouldPost(null, 'waiting')).toBe(true);
    expect(shouldPost('waiting', 'waiting')).toBe(false);
    expect(shouldPost('waiting', 'done')).toBe(true);
    expect(shouldPost(null, 'stopped')).toBe(true);
    expect(shouldPost('done', 'stopped')).toBe(false);
    expect(shouldPost('stopped', 'waiting')).toBe(false);
  });

  it('says why a run stopped in words, on one line, after a colon', () => {
    const failed = session({ status: 'failed', endedAt: 2, error: 'Sandbox\nlost.  <!here>' });
    expect(slackAnswerFor('stopped', failed, url)).toEqual({
      text: `The run stopped: sandbox lost. @here. ${url}`,
    });
    const coded = session({ status: 'failed', endedAt: 2, errorCode: 'runner_unavailable' });
    expect(slackAnswerFor('stopped', coded, url).text).toBe(
      `The run stopped: no runner was connected for this workspace, so nothing ran. ${url}`,
    );
    const named = session({ status: 'failed', endedAt: 2, error: 'E2B refused the sandbox.' });
    expect(slackAnswerFor('stopped', named, url).text).toBe(
      `The run stopped: E2B refused the sandbox. ${url}`,
    );
    const unreached = session({
      agentRun: {
        state: 'failed',
        summary:
          'The run failed: This agent could not connect to its MCP server `tracker`, so this turn did not run.',
      },
    });
    expect(slackAnswerFor('stopped', unreached, url).text).toBe(
      `The run stopped: this agent could not connect to its MCP server \`tracker\`, so this turn did not run. ${url}`,
    );
  });

  it('says a finished run left no summary when it left none', () => {
    expect(
      slackAnswerFor('done', session({ agentRun: { state: 'done', summary: '  ' } }), url),
    ).toEqual({
      text: `Done. The run left no summary: ${url}`,
    });
  });

  it('gives a summary that fits with no link, and links the run where one is cut', () => {
    const summary = 'Priced the catalog in euros.';
    expect(slackAnswerFor('done', session({ agentRun: { state: 'done', summary } }), url)).toEqual({
      text: summary,
      blocks: [{ type: 'markdown', text: summary }],
    });
    const long = 'a'.repeat(SLACK_TEXT_MAX + 1);
    const cut = slackAnswerFor(
      'done',
      session({ agentRun: { state: 'done', summary: long } }),
      url,
    );
    expect(cut.text).toHaveLength(SLACK_TEXT_MAX);
    expect(cut.text.endsWith(`${SUMMARY_CUT}: ${url}`)).toBe(true);
    // The markdown block holds more: this one fits it whole.
    expect(cut.blocks).toEqual([{ type: 'markdown', text: long }]);
  });

  it('keeps the link where a question is answered, and on a stop', () => {
    expect(slackAnswerFor('waiting', session({}), url).text).toBe(
      `I need an answer to carry on: ${url}`,
    );
    expect(slackAnswerFor('stopped', session({ status: 'stopped', endedAt: 2 }), url).text).toBe(
      `The run stopped: it was stopped before it finished. ${url}`,
    );
  });

  it("makes Slack's broadcasts plain words, and keeps a mention of one person", () => {
    expect(
      withoutBroadcasts('<!channel> <!here> <!everyone|everyone> <!subteam^S0X|@sales> <@U0FAY>'),
    ).toBe('@channel @here @everyone @group <@U0FAY>');
  });
});

describe('a follow-up from Slack', () => {
  /** A reply in a thread, as `readSlackEvent` takes one. */
  const reply = (over: Partial<SlackMessage> = {}): SlackMessage => ({
    via: 'mention',
    userId: 'U0FAY',
    teams: [],
    channelId: 'C0CATALOG',
    ts: '1795000050.000100',
    threadTs: '1795000000.000100',
    text: 'also check the cart page',
    ...over,
  });

  it("is keyed by the message's channel and timestamp, so the same message is the same key", () => {
    expect(slackFollowUpKey(reply())).toBe('slack:C0CATALOG:1795000050.000100');
    // Whatever it says, and whoever wrote it: the key names the message.
    expect(slackFollowUpKey(reply({ text: 'something else', userId: 'U0DANA' }))).toBe(
      'slack:C0CATALOG:1795000050.000100',
    );
    expect(slackFollowUpKey(reply({ ts: '1795000060.000100' }))).not.toBe(
      slackFollowUpKey(reply()),
    );
    expect(slackFollowUpKey(reply({ channelId: 'D0DANA' }))).not.toBe(slackFollowUpKey(reply()));
  });

  it('makes a key the host reads, for the longest channel and timestamp Consola takes', () => {
    const longest = reply({ channelId: 'C'.repeat(64), ts: `${'9'.repeat(12)}.${'9'.repeat(12)}` });
    const followUp = {
      key: slackFollowUpKey(longest),
      text: longest.text,
      authorLabel: SLACK_FOLLOW_UP_AUTHOR,
    };
    expect(readFollowUp(followUp)).toEqual({ ok: true, value: followUp });
  });

  it('says who wrote it with a label, never a name', () => {
    expect(SLACK_FOLLOW_UP_AUTHOR).toBe('a teammate in Slack');
    expect(
      followUpBody({
        key: slackFollowUpKey(reply()),
        text: 'also check the cart page',
        author: { personId: 'person-fay', label: SLACK_FOLLOW_UP_AUTHOR },
      }),
    ).toMatchObject({ ok: true, value: { authorLabel: 'a teammate in Slack' } });
  });
});
