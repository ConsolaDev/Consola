import { describe, expect, it } from 'vitest';
import type { CloudSession } from './cloudSession';
import {
  askedModelWords,
  CONVERSATION_AWAY_WORDS,
  CONVERSATION_LOST_WORDS,
  firstAgentOf,
  gitHubUrl,
  harnessFacts,
  mergeChatFacts,
  modelName,
  momentsOf,
  NO_CHAT_FACTS,
  placesOf,
  sameModel,
  stepsFacts,
  tokensInWords,
  usageFacts,
} from './runFacts';
import type { ChatFacts, Facts, HostModel, RunFactsInput, ThreadFacts } from './runFacts';
import type { RunAgent, RunSummary, StepSummary } from './runs';

const NOW = Date.parse('2026-12-02T10:05:00.000Z');
const SHA = '0123456789abcdef0123456789abcdef01234567';

const session: CloudSession = {
  id: 's-1',
  workspaceId: 'ws-acme',
  personId: 'p-ada',
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'running',
  title: null,
  hostUrl: 'https://s.test',
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 1_796_000_000,
  endedAt: null,
  origin: {
    kind: 'web',
    factoryId: 'f-1',
    factoryName: 'Reviews',
    agent: 'orchestrator',
    title: 'Why does it flake?',
  },
  agentRun: null,
  waiting: null,
};
const starting: CloudSession = { ...session, status: 'starting', hostUrl: null };
const ended: CloudSession = { ...session, status: 'stopped', endedAt: 1_796_000_600 };
const never: CloudSession = { ...session, status: 'failed', hostUrl: null };

const run: RunSummary = {
  id: 's-1',
  kind: 'request',
  title: 'Why does it flake?',
  status: 'running',
  phase: 'active',
  waitingOn: null,
  factory: { id: 'f-1', name: 'Reviews', version: 2 },
  teamId: 't-1',
  automation: null,
  parentId: null,
  trigger: 'manual',
  triggerDetail: 'web',
  startedBy: 'p-ada',
  item: null,
  runner: 'cloud',
  progress: null,
  children: { total: 0, active: 0, needsYou: 0, failed: 0 },
  summary: null,
  error: null,
  costUsd: null,
  createdAt: '2026-12-02T10:00:00.000Z',
  startedAt: '2026-12-02T10:00:00.000Z',
  finishedAt: null,
  updatedAt: '2026-12-02T10:00:00.000Z',
};

const step: StepSummary = {
  id: 'build',
  kind: 'agent',
  status: 'completed',
  attempt: 1,
  agent: 'builder',
  model: 'claude-opus-5-5',
  startedAt: '2026-12-02T10:00:00.000Z',
  finishedAt: '2026-12-02T10:01:00.000Z',
  costUsd: null,
  error: null,
  skipped: null,
  outputs: null,
  artifacts: [],
  turn: { turns: 4, maxTurns: null, deniedTools: [] },
  command: null,
  previous: [],
  reminded: false,
  output: null,
  definition: null,
};

const orchestrator = (model: string | null): RunAgent => ({
  name: 'orchestrator',
  file: 'agents/orchestrator/agent.md',
  model,
});

const thread: ThreadFacts = {
  setTo: { model: 'claude-sonnet-5-5', options: [] },
  ranOn: ['claude-sonnet-5-5'],
  turns: 2,
  worked: { endedMs: 8000, runningSince: null },
  tokens: { input: 41_240, cached: 20_532, output: 244, atLeast: false },
  context: { used: 20_876, max: 1_000_000 },
  subagents: 0,
};

const sonnet: HostModel = {
  slug: 'claude-sonnet-5-5',
  name: 'Claude Sonnet 5.5',
  effort: { label: 'High', chosen: false },
  speed: null,
  ultracode: false,
};

/** A chat that loaded its conversation from a running session's host. */
const live: ChatFacts = {
  thread,
  version: '2.4.1',
  model: sonnet,
  access: { label: 'Full access', description: 'Allow commands and edits without prompts.' },
  lost: false,
};
/** One that read an ended session's record, which holds nothing only a host says. */
const stored: ChatFacts = { ...live, version: null, model: null };

const input = (over: {
  session?: CloudSession | null;
  chat?: ChatFacts;
  agents?: RunAgent[];
  run?: Partial<RunSummary>;
  budget?: { usd: number; runs: number } | null;
  chatOpen?: boolean;
}): RunFactsInput => ({
  detail: {
    run: { ...run, ...over.run },
    request: {
      text: 'x',
      budget: over.budget ?? null,
      spent: { usd: 0, runs: 0 },
      question: null,
    },
    steps: [{ ...step, id: 'orchestrator', kind: 'orchestrator', agent: 'orchestrator' }],
    agents: over.agents ?? [orchestrator('claude-sonnet-5-5')],
  },
  session: over.session === undefined ? session : over.session,
  chat: over.chat ?? live,
  chatOpen: over.chatOpen ?? true,
  now: NOW,
});

/** Each row as its name and what it says, a row still to come as null. */
const said = ({ facts }: Facts) =>
  Object.fromEntries(facts.map(({ label, value }) => [label, value]));

describe('modelName', () => {
  it('names a model as people know it, and leaves any other id as it is written', () => {
    expect(
      [
        'claude-opus-5-5',
        'claude-sonnet-4-5-20250929',
        'claude-opus-5-5[1m]',
        'claude-haiku-5',
        'gpt-5.5-codex',
        'gpt-5.5',
        'opus',
        'my-own-model',
        '',
      ].map(modelName),
    ).toEqual([
      'Claude Opus 5.5',
      'Claude Sonnet 4.5',
      'Claude Opus 5.5 (1M context)',
      'Claude Haiku 5',
      'GPT-5.5-Codex',
      'GPT-5.5',
      'opus',
      'my-own-model',
      '',
    ]);
  });
});

describe('sameModel', () => {
  it('takes a date, a context or a family’s alias as the same model', () => {
    expect(sameModel('claude-opus-5-5', 'claude-opus-5-5-20261101')).toBe(true);
    expect(sameModel('claude-opus-5-5[1m]', 'claude-opus-5-5')).toBe(true);
    expect(sameModel('opus', 'claude-opus-5-5')).toBe(true);
    expect(sameModel('sonnet', 'claude-opus-5-5')).toBe(false);
    expect(sameModel('claude-sonnet-5-5', 'claude-opus-5-5')).toBe(false);
  });
});

describe('harnessFacts', () => {
  it('says what a running session’s host and thread say', () => {
    const facts = harnessFacts(input({}));
    expect(said(facts)).toEqual({
      Harness: 'Claude Code 2.4.1',
      Model: 'Claude Sonnet 5.5',
      // Nothing set a level: what the harness lists as the default is said beside it, never as it.
      Effort: 'Default',
      Speed: 'Standard',
      Access: 'Full access',
    });
    expect(facts.notes).toEqual([]);
    expect(facts.facts.find(({ id }) => id === 'effort')?.title).toBe(
      'Nothing set a level, so it ran at the model’s default. Its harness lists High as this model’s default.',
    );
    // A harness whose list names no level as the default ("Default" is its own choice) says less.
    const unnamed: ChatFacts = {
      ...live,
      model: { ...sonnet, effort: { label: 'Default', chosen: false } },
    };
    expect(harnessFacts(input({ chat: unnamed })).facts.find(({ id }) => id === 'effort')).toEqual({
      id: 'effort',
      label: 'Effort',
      value: 'Default',
      title: 'Nothing set a level, so it ran at the model’s default.',
    });
  });

  it('holds every row while the session starts, and the model only as asked for', () => {
    expect(said(harnessFacts(input({ session: starting, chat: NO_CHAT_FACTS })))).toEqual({
      Harness: 'Claude Code',
      Model: 'Claude Sonnet 5.5 · requested',
      Effort: null,
      Speed: null,
      Access: null,
    });
    // Before the session is read, its harness waits too.
    expect(said(harnessFacts(input({ session: null, chat: NO_CHAT_FACTS })))).toMatchObject({
      Harness: null,
      Model: 'Claude Sonnet 5.5 · requested',
    });
  });

  it('keeps the model asked for until a turn reports the one that answered', () => {
    const before: ChatFacts = { ...live, thread: { ...thread, ranOn: [] } };
    expect(said(harnessFacts(input({ chat: before }))).Model).toBe('Claude Sonnet 5.5 · requested');
  });

  it('says where the rest comes from while the chat is behind another tab, until it said it', () => {
    const away = harnessFacts(input({ session: ended, chat: NO_CHAT_FACTS, chatOpen: false }));
    expect(away.notes).toEqual([CONVERSATION_AWAY_WORDS]);
    // Its rows keep their places, so nothing moves once the tab is opened.
    expect(said(away)).toEqual({
      Harness: 'Claude Code',
      Model: 'Claude Sonnet 5.5 · requested',
      Effort: null,
      Access: null,
    });
    expect(harnessFacts(input({ session: ended, chat: NO_CHAT_FACTS })).notes).toEqual([]);
    // What the chat said before the tab was left stays said.
    expect(harnessFacts(input({ session: ended, chat: stored, chatOpen: false })).notes).toEqual(
      [],
    );
    // A run that never ran, or whose conversation is lost, has nothing more to read.
    for (const [held, chat] of [
      [never, NO_CHAT_FACTS],
      [ended, { ...NO_CHAT_FACTS, lost: true }],
    ] as const) {
      expect(harnessFacts(input({ session: held, chat, chatOpen: false })).notes).toEqual([]);
    }
  });

  it('says the harness’s default only for a file that names no model, and nothing of no file', () => {
    const of = (agents: RunAgent[], chat = NO_CHAT_FACTS, held = starting) =>
      said(harnessFacts(input({ session: held, chat, agents })));
    expect(of([orchestrator(null)]).Model).toBe('Claude Code’s default');
    expect(of([]).Model).toBeNull();
    expect(of([], NO_CHAT_FACTS, never)).toEqual({ Harness: 'Claude Code' });
    const codex: CloudSession = { ...starting, harness: 'codex' };
    expect(of([orchestrator(null)], NO_CHAT_FACTS, codex)).toMatchObject({
      Harness: 'Codex',
      Model: 'Codex’s default',
    });
  });

  it('says the model that ran, and beside it what the file asked for when that differs', () => {
    const facts = harnessFacts(input({ agents: [orchestrator('claude-opus-5-5')] }));
    expect(said(facts).Model).toBe('Claude Sonnet 5.5');
    expect(facts.notes).toEqual(['agents/orchestrator/agent.md asks for Claude Opus 5.5.']);
    // The turn was set to one model and another answered.
    const rerouted: ChatFacts = { ...live, thread: { ...thread, ranOn: ['claude-opus-5-5'] } };
    expect(harnessFacts(input({ chat: rerouted, agents: [orchestrator(null)] })).notes).toEqual([
      'Its last turn was set to Claude Sonnet 5.5.',
    ]);
    // The file asked for what the turn was set to: said once.
    expect(harnessFacts(input({ chat: rerouted })).notes).toEqual([
      'agents/orchestrator/agent.md asks for Claude Sonnet 5.5.',
    ]);
  });

  it('says the models earlier turns ran on', () => {
    const chat: ChatFacts = {
      ...live,
      thread: { ...thread, ranOn: ['claude-sonnet-5-5', 'claude-opus-5-5'] },
    };
    expect(harnessFacts(input({ chat })).notes).toEqual(['Earlier turns ran on Claude Opus 5.5.']);
  });

  it('says a level and a speed that were chosen as chosen', () => {
    const chat: ChatFacts = {
      ...live,
      model: { ...sonnet, effort: { label: 'Max', chosen: true }, speed: 'Fast', ultracode: true },
    };
    expect(said(harnessFacts(input({ chat })))).toMatchObject({
      Effort: 'Max',
      Speed: 'Fast',
      Ultracode: 'On',
    });
  });

  it('has no effort row for a model that offers no level', () => {
    const chat: ChatFacts = { ...live, model: { ...sonnet, effort: null } };
    expect(said(harnessFacts(input({ chat })))).not.toHaveProperty('Effort');
  });

  it('says only what an ended session’s record holds', () => {
    expect(said(harnessFacts(input({ session: ended, chat: stored })))).toEqual({
      Harness: 'Claude Code',
      Model: 'Claude Sonnet 5.5',
      // Which level that is, only a host says.
      Effort: 'Default',
      Access: 'Full access',
    });
    const set: ChatFacts = {
      ...stored,
      thread: {
        ...thread,
        setTo: {
          model: 'claude-sonnet-5-5',
          options: [
            { id: 'effort', value: 'xhigh' },
            { id: 'fastMode', value: true },
            { id: 'ultracode', value: true },
          ],
        },
      },
    };
    expect(said(harnessFacts(input({ session: ended, chat: set })))).toMatchObject({
      Effort: 'Extra High',
      Speed: 'Fast',
      Ultracode: 'On',
    });
  });

  it('does not say the levels of a model the last turn was not set to', () => {
    const chat: ChatFacts = { ...live, model: { ...sonnet, slug: 'claude-opus-5-5' } };
    expect(said(harnessFacts(input({ session: ended, chat })))).toMatchObject({
      Model: 'Claude Sonnet 5.5',
      Effort: 'Default',
    });
  });
});

describe('mergeChatFacts', () => {
  it('keeps what only a live host says once the record takes its place', () => {
    expect(mergeChatFacts(live, stored)).toEqual(live);
    expect(mergeChatFacts(live, { ...NO_CHAT_FACTS, lost: true })).toEqual(live);
    expect(mergeChatFacts(NO_CHAT_FACTS, { ...NO_CHAT_FACTS, lost: true }).lost).toBe(true);
  });
});

describe('usageFacts', () => {
  it('says what the conversation’s turns used', () => {
    const facts = usageFacts(input({}));
    expect(said(facts)).toEqual({
      Turns: '2',
      'Working time': '8s',
      'Input tokens': '41.2k',
      'Output tokens': '244',
      Context: '20.9k of 1M',
      Budget: 'None',
    });
    expect(facts.facts.find(({ id }) => id === 'input')?.title).toBe(
      '41,240, of which 20,532 were read from the cache. Counts the turns that have ended.',
    );
    expect(facts.notes).toEqual([]);
  });

  it('counts the turn under way up to now', () => {
    const chat: ChatFacts = {
      ...live,
      thread: {
        ...thread,
        worked: { endedMs: 8000, runningSince: '2026-12-02T10:04:00.000Z' },
      },
    };
    expect(said(usageFacts(input({ chat })))['Working time']).toBe('1m 8s');
  });

  it('holds every row until the conversation says', () => {
    expect(said(usageFacts(input({ session: starting, chat: NO_CHAT_FACTS })))).toEqual({
      Turns: null,
      'Working time': null,
      'Input tokens': null,
      'Output tokens': null,
      Context: null,
      Budget: 'None',
    });
    // An ended run's rows wait the same way while its record is read.
    expect(said(usageFacts(input({ session: ended, chat: NO_CHAT_FACTS })))).toMatchObject({
      Turns: null,
      Context: null,
    });
  });

  it('says “At least” of tokens when a turn did not report all it used', () => {
    const chat: ChatFacts = {
      ...live,
      thread: { ...thread, tokens: { input: 1000, cached: 0, output: 50, atLeast: true } },
    };
    expect(said(usageFacts(input({ chat })))).toMatchObject({
      'Input tokens': 'At least 1k',
      'Output tokens': 'At least 50',
    });
  });

  it('says an ended run reported no tokens, and nothing of one with no turn', () => {
    const chat: ChatFacts = { ...stored, thread: { ...thread, tokens: null, context: null } };
    expect(said(usageFacts(input({ session: ended, chat })))).toEqual({
      Turns: '2',
      'Working time': '8s',
      'Input tokens': 'Not reported',
      'Output tokens': 'Not reported',
      Budget: 'None',
    });
    const none: ChatFacts = {
      ...stored,
      thread: {
        ...thread,
        turns: 0,
        worked: { endedMs: 0, runningSince: null },
        tokens: null,
        context: null,
      },
    };
    expect(said(usageFacts(input({ session: ended, chat: none })))).toEqual({
      Turns: '0',
      Budget: 'None',
    });
  });

  it('says a cost only when one was reported, and a budget only when there is none', () => {
    expect(said(usageFacts(input({ run: { costUsd: 0.4 } }))).Cost).toBe('$0.40');
    expect(said(usageFacts(input({})))).not.toHaveProperty('Cost');
    expect(said(usageFacts(input({ budget: { usd: 5, runs: 2 } })))).not.toHaveProperty('Budget');
  });

  it('counts the harness’s own subagents when there were any', () => {
    const chat: ChatFacts = { ...live, thread: { ...thread, subagents: 3 } };
    expect(said(usageFacts(input({ chat }))).Subagents).toBe('3');
    expect(said(usageFacts(input({})))).not.toHaveProperty('Subagents');
  });

  it('says nothing was used of a run that never ran, and says so of a conversation that is lost', () => {
    expect(usageFacts(input({ session: never, chat: NO_CHAT_FACTS }))).toMatchObject({
      facts: [{ id: 'budget' }],
      notes: [],
    });
    const lost = { ...NO_CHAT_FACTS, lost: true };
    expect(usageFacts(input({ session: ended, chat: lost })).notes).toEqual([
      CONVERSATION_LOST_WORDS,
    ]);
    expect(said(harnessFacts(input({ session: ended, chat: lost })))).toEqual({
      Harness: 'Claude Code',
      Model: 'Claude Sonnet 5.5 · requested',
    });
  });
});

describe('tokensInWords', () => {
  it('shortens a count, and never writes a thousand thousands', () => {
    expect([0, 999, 1000, 41_240, 999_949, 999_950, 1_250_000].map(tokensInWords)).toEqual([
      '0',
      '999',
      '1k',
      '41.2k',
      '999.9k',
      '1M',
      '1.3M',
    ]);
  });
});

describe('placesOf', () => {
  const automation: CloudSession = {
    ...session,
    origin: {
      kind: 'automation',
      factoryId: 'f-1',
      factoryName: 'Reviews',
      automation: 'review-pull-requests',
      agent: 'orchestrator',
      item: {
        kind: 'pull_request',
        repository: 'sprocket/catalog-portal',
        number: 12,
        url: 'https://github.com/sprocket/catalog-portal/pull/12',
        title: 'Fix it',
        headSha: SHA,
      },
    },
  };

  it('names the commit a pull request’s run checks out, and links it on GitHub', () => {
    expect(placesOf(automation, run)).toMatchObject([
      { name: 'sprocket/catalog-portal', url: 'https://github.com/sprocket/catalog-portal' },
      {
        name: '0123456',
        note: 'Commit',
        url: `https://github.com/sprocket/catalog-portal/commit/${SHA}`,
        code: true,
      },
    ]);
  });

  it('links nothing it cannot read as a repository and a commit', () => {
    const origin = automation.origin?.kind === 'automation' ? automation.origin : null;
    if (!origin) throw new Error('no origin');
    const odd: CloudSession = {
      ...automation,
      repository: 'sprocket/catalog portal?x',
      origin: { ...origin, item: { ...origin.item, headSha: '../evil' } },
    };
    expect(placesOf(odd, run).map(({ url }) => url)).toEqual([null, null]);
    expect(gitHubUrl('sprocket/..')).toBeNull();
    expect(gitHubUrl('javascript:alert(1)')).toBeNull();
    expect(gitHubUrl(null)).toBeNull();
  });

  it('says the default branch or the empty folder of any other run, and nothing it never did', () => {
    const names = (held: CloudSession | null) => placesOf(held, run).map(({ name }) => name);
    expect(names(session)).toEqual(['sprocket/catalog-portal', 'Default branch']);
    expect(names({ ...session, repository: null })).toEqual(['No repository', 'Empty folder']);
    expect(names(never)).toEqual(['sprocket/catalog-portal']);
    // Its rows wait while the session is read.
    expect(names(null)).toEqual([null, null]);
  });
});

describe('momentsOf', () => {
  it('says when a run started and ended, or when one that never ran was asked for', () => {
    const labels = (over: Partial<RunSummary>, held: CloudSession | null = session) =>
      momentsOf({ ...run, ...over }, held).map(({ label }) => label);
    expect(labels({})).toEqual(['Started']);
    expect(labels({ startedAt: null }, starting)).toEqual(['Requested']);
    expect(labels({ finishedAt: '2026-12-02T10:09:00.000Z' }, ended)).toEqual(['Started', 'Ended']);
    expect(labels({ finishedAt: '2026-12-02T10:00:02.000Z' }, never)).toEqual([
      'Requested',
      'Ended',
    ]);
  });
});

describe('firstAgentOf', () => {
  it('is the session’s, else the run’s one step’s', () => {
    const steps = [{ ...step, kind: 'orchestrator' as const, agent: 'lead' }];
    expect(firstAgentOf(steps, session)).toBe('orchestrator');
    expect(firstAgentOf(steps, null)).toBe('lead');
    expect(firstAgentOf([step], null)).toBeNull();
  });
});

describe('askedModelWords', () => {
  it('says what a dispatched agent’s file asks for, never what it ran on', () => {
    expect(askedModelWords(orchestrator('claude-opus-5-5'))).toBe(
      'agents/orchestrator/agent.md asks for Claude Opus 5.5.',
    );
    expect(askedModelWords(orchestrator(null))).toBe(
      'agents/orchestrator/agent.md names no model, so it was given the harness’s default.',
    );
  });
});

describe('stepsFacts', () => {
  it('adds up an automation run’s agent steps', () => {
    const past = {
      attempt: 1,
      status: 'failed' as const,
      error: null,
      finishedAt: null,
      costUsd: null,
      turns: 2,
    };
    expect(
      said(
        stepsFacts(
          [
            step,
            { ...step, id: 'review', agent: 'reviewer', model: 'gpt-5.5', previous: [past] },
            { ...step, id: 'lint', kind: 'run', agent: null, model: null, turn: null },
          ],
          { costUsd: 1.5 },
        ),
      ),
    ).toEqual({
      Models: 'Claude Opus 5.5, GPT-5.5',
      Agents: 'builder, reviewer',
      Turns: '10',
      Cost: '$1.50',
    });
  });

  it('says nothing of a step no turn has reported on, whose model is its file’s so far', () => {
    expect(said(stepsFacts([{ ...step, turn: null }], { costUsd: null }))).toEqual({
      Agent: 'builder',
    });
    expect(stepsFacts([{ ...step, turn: null, startedAt: null }], { costUsd: null }).facts).toEqual(
      [],
    );
  });
});
