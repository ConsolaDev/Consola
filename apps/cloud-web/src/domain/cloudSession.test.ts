import { describe, expect, it } from 'vitest';
import {
  agentRunPhase,
  agentRunSummary,
  chatOnRead,
  hadConversation,
  dispatchedAgents,
  isAgentRun,
  isPassVia,
  keepsShownOn,
  pollIntervalMs,
  pullRequestLabel,
  requestFramingOf,
  repositoryTitle,
  repositoryWords,
  sessionPollIntervalMs,
  sessionScreen,
  shouldRenewPass,
  showsRepository,
} from './cloudSession';
import type {
  AgentRun,
  AgentRunReport,
  CellFailureCode,
  CloudSession,
  AutomationOrigin,
  CloudSessionStatus,
  DispatchedAgentStatus,
  Harness,
  SlackOrigin,
  WebOrigin,
} from './cloudSession';
import {
  DISPATCHED_STATUS_WORDS,
  dispatchedCount,
  noAgentsWords,
  noSummaryWords,
  HARNESS_NAMES,
  messageForPassAnswer,
  messageForSessionAnswer,
  messageForStopAnswer,
  failedWords,
  NO_REPOSITORY_WORDS,
  NO_RUNNER_WORDS,
  SESSION_STATUS_WORDS,
} from './cloudSessionMessages';

const session: CloudSession = {
  id: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',
  workspaceId: 'ws-acme',
  personId: 'p-ada',
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'running',
  title: 'Fix the flaky login test',
  hostUrl: 'https://7420-sandbox.e2b.test',
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 1_795_000_000,
  endedAt: null,
  origin: null,
  agentRun: null,
};

describe('the contract', () => {
  it('names every harness, failure code and status the API has', () => {
    // A harness, a code or a status the API gains fails the typecheck until the page words it.
    const harnesses: Record<Harness, string> = HARNESS_NAMES;
    const statuses: Record<CloudSessionStatus, string> = SESSION_STATUS_WORDS;
    expect(Object.keys(harnesses).sort()).toEqual(['claude', 'codex']);
    expect(Object.keys(statuses).sort()).toEqual(['failed', 'running', 'starting', 'stopped']);
  });
});

describe('a session’s repository', () => {
  const slackOrigin: SlackOrigin = {
    kind: 'slack',
    factoryId: 'f-2',
    factoryName: 'Weekly report',
    agent: 'orchestrator',
    via: 'mention',
    message: {
      teamId: 'T0SPROCKET',
      channelId: 'C0CATALOG',
      threadTs: '1795000000.000100',
      messageTs: '1795000000.000100',
      permalink: 'https://sprocket.slack.com/archives/C0CATALOG/p1795000000000100',
      title: 'Write up last week',
    },
  };

  it('is named as it is, or says plainly that there is none', () => {
    expect(repositoryWords('sprocket/catalog-portal')).toBe('sprocket/catalog-portal');
    expect(repositoryWords(null)).toBe('No repository');
    expect(NO_REPOSITORY_WORDS).toBe('No repository');
    expect(repositoryTitle('sprocket/catalog-portal')).toBe('Repository sprocket/catalog-portal');
    expect(repositoryTitle(null)).toBe(
      'No repository: it works in an empty folder, with no git credentials, so it pushes nowhere.',
    );
  });

  it('is shown beside a person’s session and a request from Slack, never twice beside a pull request', () => {
    expect(showsRepository(session)).toBe(true);
    expect(showsRepository({ origin: slackOrigin })).toBe(true);
    const automation: AutomationOrigin = {
      kind: 'automation',
      factoryId: 'f-1',
      factoryName: 'Code review',
      automation: 'review-pull-requests',
      agent: 'orchestrator',
      item: {
        kind: 'pull_request',
        repository: 'sprocket/catalog-portal',
        number: 12,
        url: 'https://github.com/sprocket/catalog-portal/pull/12',
        title: 'Fix the flaky login test',
        headSha: '0123456789abcdef0123456789abcdef01234567',
      },
    };
    // The pull request's label names its repository already.
    expect(showsRepository({ origin: automation })).toBe(false);
  });

  it('never words a missing repository as text when a failure names one', () => {
    const failed = {
      repository: null,
      harness: 'claude' as const,
      error: null,
      errorCode: 'repository_not_offered' as const,
    };
    expect(failedWords(failed)).toBe(
      'The connected runner doesn’t offer its repository, so this run never started.',
    );
    expect(failedWords(failed)).not.toContain('null');
  });
});

describe('pollIntervalMs', () => {
  it('reads a starting session every 2 s, a running one every 10 s, and an ended one never', () => {
    expect(pollIntervalMs('starting')).toBe(2000);
    expect(pollIntervalMs('running')).toBe(10_000);
    expect(pollIntervalMs('stopped')).toBeNull();
    expect(pollIntervalMs('failed')).toBeNull();
  });
});

describe('keepsShownOn', () => {
  it('keeps what was shown through a read that failed for a while: the next may work', () => {
    expect(keepsShownOn({ kind: 'unavailable' })).toBe(true);
  });

  it('ends what was shown, a running chat included, once signed out or switched', () => {
    expect(keepsShownOn({ kind: 'signed-out' })).toBe(false);
    expect(keepsShownOn({ kind: 'switched' })).toBe(false);
  });

  it('ends a session the API no longer has', () => {
    expect(keepsShownOn({ kind: 'not-found' })).toBe(false);
  });
});

describe('the chat and its pass', () => {
  it('renews its pass only while the session runs', () => {
    expect(shouldRenewPass('running')).toBe(true);
    for (const status of ['starting', 'stopped', 'failed'] as const) {
      expect(shouldRenewPass(status)).toBe(false);
    }
  });

  /** The session in `status`; a session that ended keeps the address its host had. */
  const at = (status: CloudSessionStatus, hostUrl: string | null = session.hostUrl) => ({
    ...session,
    status,
    hostUrl,
  });

  it('has no chat while the session starts, and asks a pass for one once it runs', () => {
    for (const held of ['none', 'live', 'stored', 'refused'] as const) {
      expect(chatOnRead(at('starting', null), held)).toBe('none');
    }
    expect(chatOnRead(at('running'), 'none')).toBe('ask-pass');
    expect(chatOnRead(at('running'), 'refused')).toBe('ask-pass');
    expect(chatOnRead(at('running'), 'live')).toBe('keep');
  });

  it('keeps the chat it holds once the session ends, and asks no new pass for it', () => {
    const seen = (['running', 'stopped'] as const).map((status) => ({
      chat: chatOnRead(at(status), 'live'),
      renew: shouldRenewPass(status),
      poll: pollIntervalMs(status),
    }));
    expect(seen).toEqual([
      { chat: 'keep', renew: true, poll: 10_000 },
      { chat: 'keep', renew: false, poll: null },
    ]);
    expect(chatOnRead(at('failed'), 'live')).toBe('keep');
    expect(chatOnRead(at('stopped'), 'stored')).toBe('keep');
  });

  it('reads an ended session that ran, and holds no chat, from its record alone, with no pass', () => {
    for (const status of ['stopped', 'failed'] as const) {
      expect(hadConversation(at(status))).toBe(true);
      expect(chatOnRead(at(status), 'none')).toBe('stored');
      expect(chatOnRead(at(status), 'refused')).toBe('stored');
    }
  });

  it.each([
    // An agent run no runner took, or whose start Consola could not make or the runner refused.
    ['runner_unavailable', null],
    ['repository_not_offered', null],
    ['harness_not_offered', null],
    ['agent_run_invalid', null],
    ['connections_unresolved', null],
    // A runner that restarted, could not be reached or failed while the sandbox came up.
    ['runner_restarted', null],
    ['runner_unreachable', null],
    ['runner_failed', null],
    // The sandbox, or the clone, failed before the host was up: the runner's own message.
    [null, 'The sandbox was not made within 60 s.'],
  ] as const)(
    'has no conversation for a session whose start failed (%s %s): its words alone',
    (errorCode, error) => {
      const failed = { ...at('failed', null), errorCode, error };
      expect(hadConversation(failed)).toBe(false);
      for (const held of ['none', 'refused'] as const) {
        expect(chatOnRead(failed, held)).toBe('none');
      }
      expect(sessionScreen(failed).kind).toBe('failed');
    },
  );

  it('has no conversation for a session stopped before it ran', () => {
    expect(chatOnRead(at('stopped', null), 'none')).toBe('none');
  });

  it('reads where a pass leads only as the API names it', () => {
    expect(isPassVia('gateway')).toBe(true);
    expect(isPassVia('host')).toBe(true);
    for (const via of ['Gateway', 'sandbox', '', undefined, null, 1, '__proto__', 'toString']) {
      expect(isPassVia(via)).toBe(false);
    }
  });
});

describe('sessionScreen', () => {
  it('says the sandbox is starting', () => {
    expect(sessionScreen({ ...session, status: 'starting' })).toEqual({
      kind: 'starting',
      words: 'Starting the sandbox…',
    });
  });

  it('shows the chat with the warning above it, and Stop, while running', () => {
    expect(sessionScreen(session)).toEqual({
      kind: 'running',
      warning: 'Changes not pushed to a branch are lost when this session stops.',
    });
  });

  it('says the session stopped, with no composer', () => {
    expect(sessionScreen({ ...session, status: 'stopped' })).toEqual({
      kind: 'stopped',
      words: 'This session has stopped.',
    });
  });

  it('says a failure with the runner’s message as it came', () => {
    expect(
      sessionScreen({
        ...session,
        status: 'failed',
        error: 'clone-failed: repository not found',
      }),
    ).toEqual({
      kind: 'failed',
      words: 'This session failed: clone-failed: repository not found',
    });
  });

  it.each([
    ['runner_restarted', 'The runner restarted.'],
    ['runner_unreachable', 'The runner couldn’t be reached to start this session.'],
    ['runner_failed', 'The runner stopped this session without saying why.'],
  ] satisfies Array<[CellFailureCode, string]>)(
    'words the API’s code %s, never the code itself',
    (errorCode, words) => {
      expect(sessionScreen({ ...session, status: 'failed', errorCode })).toEqual({
        kind: 'failed',
        words,
      });
    },
  );

  it('says the session failed when the API gave neither a message nor a code it knows', () => {
    expect(sessionScreen({ ...session, status: 'failed' })).toEqual({
      kind: 'failed',
      words: 'This session failed.',
    });
    expect(
      sessionScreen({
        ...session,
        status: 'failed',
        errorCode: 'runner_exploded' as CellFailureCode,
      }),
    ).toEqual({ kind: 'failed', words: 'This session failed.' });
  });
});

describe('an agent run', () => {
  const origin: AutomationOrigin = {
    kind: 'automation',
    factoryId: 'f-1',
    factoryName: 'Code review',
    automation: 'review-pull-requests',
    agent: 'foreman',
    item: {
      kind: 'pull_request',
      repository: 'sprocket/catalog-portal',
      number: 12,
      url: 'https://github.com/sprocket/catalog-portal/pull/12',
      title: 'Fix the flaky login test',
      headSha: '0123456789abcdef0123456789abcdef01234567',
    },
  };
  const run: AgentRun = {
    ...session,
    personId: null,
    title: 'review-pull-requests · sprocket/catalog-portal#12 Fix the flaky login test',
    origin,
    agentRun: null,
  };
  const reported = (agentRun: AgentRunReport, status = run.status) => ({
    ...run,
    status,
    agentRun,
  });

  it('is told apart from a person’s session by what started it', () => {
    expect(isAgentRun(run)).toBe(true);
    expect(isAgentRun(session)).toBe(false);
  });

  it('names its pull request as a person does', () => {
    expect(pullRequestLabel(origin.item)).toBe(
      'sprocket/catalog-portal#12 Fix the flaky login test',
    );
    expect(pullRequestLabel({ ...origin.item, title: '  ' })).toBe('sprocket/catalog-portal#12');
  });

  const slack: SlackOrigin = {
    kind: 'slack',
    factoryId: 'f-1',
    factoryName: 'Code review',
    agent: 'orchestrator',
    via: 'mention',
    message: {
      teamId: 'T024BE7LD',
      channelId: 'C024BE91L',
      threadTs: '1732700000.000100',
      messageTs: '1732700000.000100',
      permalink: 'https://sprocket.slack.com/archives/C024BE91L/p1732700000000100',
      title: 'Can you look at the flaky checkout test in catalog-portal?',
    },
  };

  it('is an agent run when a request from Slack started it, too', () => {
    expect(isAgentRun({ ...run, origin: slack })).toBe(true);
  });

  const web: WebOrigin = {
    kind: 'web',
    factoryId: 'f-1',
    factoryName: 'Code review',
    agent: 'orchestrator',
    title: 'Why does the checkout test flake?',
  };

  it('says what a session with a factory is: the person’s own, with its first line', () => {
    expect(isAgentRun({ ...run, origin: web })).toBe(true);
    expect(requestFramingOf(web)).toEqual({
      sender: 'From you, privately',
      lead: 'Why does the checkout test flake?',
      fold: 'What the orchestrator was told',
    });
    expect(requestFramingOf({ ...web, title: ' ' }).lead).toBeNull();
    expect(showsRepository({ origin: web })).toBe(true);
  });

  it('introduces its first message by what started it, never by the prompt’s words', () => {
    expect(requestFramingOf({ ...slack, via: 'dm' })).toEqual({
      sender: 'Direct message in Slack',
      lead: slack.message.title,
      fold: 'What the orchestrator was told',
    });
    // A message with no first line to show leads with nothing; the prompt is still folded there.
    expect(requestFramingOf({ ...slack, message: { ...slack.message, title: '  ' } })).toEqual({
      sender: 'Mentioned in Slack',
      lead: null,
      fold: 'What the orchestrator was told',
    });
    expect(requestFramingOf(slack).sender).toBe('Mentioned in Slack');
    expect(requestFramingOf({ ...slack, via: 'reply' }).sender).toBe('Reply in a Slack thread');
    // A way of asking a newer API names is still from Slack.
    const newer = { ...slack, via: 'reaction' } as unknown as SlackOrigin;
    expect(requestFramingOf(newer).sender).toBe('From Slack');
    expect(requestFramingOf(origin)).toEqual({
      sender: 'The review-pull-requests automation, on a pull request',
      lead: 'sprocket/catalog-portal#12 Fix the flaky login test',
      fold: 'What the orchestrator was told',
    });
  });

  it('stands where the runner last reported, while the sandbox runs', () => {
    expect(agentRunPhase(run)).toBe('working');
    expect(agentRunPhase(reported({ state: 'working' }))).toBe('working');
    expect(agentRunPhase(reported({ state: 'waiting' }))).toBe('waiting');
    expect(agentRunPhase({ ...run, status: 'starting' })).toBe('starting');
  });

  it('keeps a finished or failed report as its end, whatever came of the sandbox after', () => {
    expect(agentRunPhase(reported({ state: 'done' }, 'stopped'))).toBe('done');
    expect(agentRunPhase(reported({ state: 'done' }, 'failed'))).toBe('done');
    expect(agentRunPhase(reported({ state: 'failed' }, 'running'))).toBe('failed');
  });

  it('failed, or was stopped before it finished, when the sandbox ended first', () => {
    const failed: AgentRun = { ...run, status: 'failed', errorCode: 'runner_unavailable' };
    expect(agentRunPhase(failed)).toBe('failed');
    expect(agentRunPhase(reported({ state: 'working' }, 'stopped'))).toBe('stopped');
    expect(agentRunPhase({ ...run, status: 'stopped' })).toBe('stopped');
  });

  it('reads the foreman’s result and the agents it dispatched from the report', () => {
    expect(agentRunSummary(run)).toBeNull();
    expect(dispatchedAgents(run)).toEqual([]);
    expect(agentRunSummary(reported({ state: 'working', summary: ' \n ' }))).toBeNull();
    const review = { id: 'c-2', agent: 'review', status: 'done' as const, summary: 'LGTM.' };
    const done = reported({
      state: 'done',
      summary: 'Posted the review.\n\n- one',
      agents: [review],
    });
    expect(agentRunSummary(done)).toBe('Posted the review.\n\n- one');
    expect(dispatchedAgents(done)).toEqual([review]);
    const statuses: Record<DispatchedAgentStatus, string> = DISPATCHED_STATUS_WORDS;
    expect(statuses).toEqual({ working: 'Working', done: 'Done', failed: 'Failed' });
  });

  it('says what it has not reported yet, by where it stands', () => {
    expect(noSummaryWords('starting', 'foreman')).toBe('foreman starts once the sandbox is ready.');
    expect(noSummaryWords('working', 'foreman')).toBe('foreman hasn’t reported a result yet.');
    expect(noSummaryWords('failed', 'foreman')).toBe('foreman reported no result.');
    expect(noAgentsWords('waiting', 'foreman')).toBe('foreman hasn’t dispatched an agent yet.');
    expect(noAgentsWords('done', 'foreman')).toBe('foreman dispatched no agent.');
    expect(dispatchedCount(1)).toBe('1 agent');
    expect(dispatchedCount(3)).toBe('3 agents');
  });

  it('is read every 5 s while it runs, since its report moves, and never once it ended', () => {
    expect(sessionPollIntervalMs(run)).toBe(5000);
    expect(sessionPollIntervalMs({ ...run, status: 'starting' })).toBe(2000);
    expect(sessionPollIntervalMs({ ...run, status: 'stopped' })).toBeNull();
    expect(sessionPollIntervalMs(session)).toBe(10_000);
  });

  it.each([
    [
      'runner_unavailable',
      'No runner was connected when the pull request’s event arrived, so this run never started.',
    ],
    [
      'repository_not_offered',
      'The connected runner doesn’t offer sprocket/catalog-portal, so this run never started.',
    ],
    [
      'harness_not_offered',
      'The connected runner has no API key for Claude Code, so this run never started.',
    ],
    [
      'agent_run_invalid',
      'Consola Cloud couldn’t put this run together from the factory’s files, so it never started.',
    ],
    [
      'connections_unresolved',
      'An agent of this run names an MCP server that doesn’t resolve, so it never started.',
    ],
  ] satisfies Array<[CellFailureCode, string]>)(
    'words the API’s code %s for a run it could not hand to a runner',
    (errorCode, words) => {
      expect(sessionScreen({ ...run, status: 'failed', errorCode })).toEqual({
        kind: 'failed',
        words,
      });
    },
  );
});

describe('the sentences', () => {
  it('says no runner is connected', () => {
    expect(NO_RUNNER_WORDS).toBe('No runner is connected for this workspace.');
    expect(messageForPassAnswer({ kind: 'no-runner' })).toBe(
      'No runner is connected for this workspace.',
    );
  });

  it('says a refusal of the API’s the way every page of the API does', () => {
    expect(messageForStopAnswer({ kind: 'unavailable' })).toBe(
      'Consola Cloud isn’t answering. Start it with pnpm dev:cloud and try again.',
    );
    expect(messageForSessionAnswer({ kind: 'signed-out' })).toBe(
      'You’ve been signed out. Reload to sign in again.',
    );
  });

  it('says a session that is not the person’s, or not there', () => {
    const gone = 'This session isn’t here. It may be someone else’s, or the link may be wrong.';
    expect(messageForSessionAnswer({ kind: 'not-found' })).toBe(gone);
    expect(messageForStopAnswer({ kind: 'not-found' })).toBe(gone);
  });
});
