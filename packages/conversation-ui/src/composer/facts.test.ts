import { MessageId, RunId } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import {
  APPROVAL,
  RUN_ID,
  QUESTIONS,
  queuedMessage,
  runningThread,
  runOf,
  runtimeRequestOf,
  threadWith,
} from '../testing/composer.ts';
import { ITEM_FIXTURES, assistantMessage, userMessage } from '../testing/items.ts';
import {
  HOST_ID_PREFIX,
  TURN_TAKES_NO_MESSAGE as HOST_TURN_TAKES_NO_MESSAGE,
} from '@consola/host/src/core/commandPolicy.ts';
import {
  composerFacts,
  HOST_MESSAGE_PREFIX,
  QUEUED_WITHOUT_TEXT,
  TURN_TAKES_NO_MESSAGE,
} from './facts.ts';

const RUNNING_COMPACTION = {
  ...ITEM_FIXTURES.compaction,
  status: 'running',
  runId: RUN_ID,
} as const;

describe('what may be sent into the running turn', () => {
  const queued = queuedMessage('run-sprocket-2', 2, 'Taller, not wider');
  const command = queuedMessage('run-sprocket-3', 3, '/review the change');
  const starting = { runs: [runOf('starting')], queued: [queued, command] };
  const sendNow = (projection: Parameters<typeof composerFacts>[0]) =>
    composerFacts(projection).queued.map((message) => message.sendNow);

  it('sends a message into the turn, and only moves a command first', () => {
    const facts = composerFacts(threadWith([], starting));
    expect(facts.canSteer).toBe(true);
    expect(facts.activeRunId).toBe(RunId.make('run-sprocket-1'));
    expect(facts.queued.map((message) => message.sendNow)).toEqual(['join-turn', 'run-next']);
    // One already first has nowhere to move; `/goal` can stop the turn, which is Stop's.
    expect(sendNow(threadWith([], { ...starting, queued: [command] }))).toEqual([null]);
    const goal = queuedMessage('run-sprocket-4', 4, '/goal ship it');
    expect(sendNow(threadWith([], { ...starting, queued: [queued, goal] }))).toEqual([
      'join-turn',
      null,
    ]);
  });

  it('offers nothing with no turn, once the turn waits, or while it waits on the person', () => {
    for (const status of ['completed', 'waiting', 'running'] as const) {
      const facts = composerFacts(threadWith([], { ...starting, runs: [runOf(status)] }));
      expect(facts.canSteer, status).toBe(false);
      expect(facts.queued.map((message) => message.sendNow)).toEqual([null, null]);
    }
    const asked = composerFacts(threadWith([APPROVAL], starting));
    expect(asked.requests).toHaveLength(1);
    expect(asked.canSteer).toBe(false);
    expect(asked.queued.map((message) => message.sendNow)).toEqual([null, null]);
  });

  it('joins a turn that runs on a provider that takes messages', () => {
    const facts = composerFacts(runningThread([queued, command]));
    expect(facts.canSteer).toBe(true);
    expect(facts.queued.map((message) => message.sendNow)).toEqual(['join-turn', 'run-next']);
  });

  it('offers it from the start, before the CLI has started the turn', () => {
    const facts = composerFacts(runningThread([queued], { turnStatus: 'none' }));
    expect(facts.canSteer).toBe(true);
    expect(facts.queued[0]?.sendNow).toBe('join-turn');
    const cannot = composerFacts(runningThread([queued], { turnStatus: 'none', steers: false }));
    expect(cannot.queued[0]?.sendNow).toBeNull();
  });

  // Each differs from the turn above by the one thing its name says.
  it.each([
    ['a turn whose agent is done (waiting)', { runStatus: 'waiting' }],
    ['a provider that takes no message in a turn', { steers: false }],
    ['a provider turn that ended', { turnStatus: 'completed' }],
    ['a stop asked for', { items: [ITEM_FIXTURES.run_interrupt_request] }],
    ['a compaction running by itself', { items: [RUNNING_COMPACTION] }],
  ] as const)('offers nothing on %s', (_, change) => {
    const facts = composerFacts(runningThread([queued], change));
    expect(facts.running).toBe(true);
    expect(facts.canSteer).toBe(false);
    expect(facts.queued[0]?.sendNow).toBeNull();
  });

  it('joins a compaction the provider takes messages during', () => {
    const facts = composerFacts(
      runningThread([queued], { items: [RUNNING_COMPACTION], steersDuringCompaction: true }),
    );
    expect(facts.canSteer).toBe(true);
    expect(facts.queued[0]?.sendNow).toBe('join-turn');
  });

  it('waits on a live request only: one a message answers stops no turn', () => {
    const thread = runningThread([queued], { items: [APPROVAL] });
    const asked = (type: 'live' | 'message') =>
      composerFacts({
        ...thread,
        runtimeRequests: [
          runtimeRequestOf(
            APPROVAL.requestId,
            'pending',
            type === 'message' ? { type: 'message' } : undefined,
          ),
        ],
      });
    expect(asked('live').requests).toHaveLength(1);
    expect(asked('live').canSteer).toBe(false);
    expect(asked('live').queued[0]?.sendNow).toBeNull();
    expect(asked('message').requests).toHaveLength(1);
    expect(asked('message').canSteer).toBe(true);
  });

  it("knows the host's words for a turn that takes no more messages", () => {
    expect(TURN_TAKES_NO_MESSAGE).toBe(HOST_TURN_TAKES_NO_MESSAGE);
  });

  it('never sends what starts a fresh session or owes a result, nor the host’s own', () => {
    const of = (run: Partial<typeof queued.run>) =>
      sendNow(
        threadWith([], { ...starting, queued: [{ ...queued, run: { ...queued.run, ...run } }] }),
      );
    expect(of({ freshContext: true })).toEqual([null]);
    expect(of({ outputSchema: { type: 'object' } })).toEqual([null]);
    const id = MessageId.make(`${HOST_MESSAGE_PREFIX}message:1`);
    const own = {
      run: { ...queued.run, userMessageId: id },
      message: { ...queued.message, id },
    };
    expect(sendNow(threadWith([], { ...starting, queued: [own] }))).toEqual([null]);
  });

  it('says a message already sent waits for the turn to take it', () => {
    const run = { ...queued.run, steerWhenReadyRunId: RunId.make('run-sprocket-1') };
    expect(sendNow(threadWith([], { ...starting, queued: [{ ...queued, run }] }))).toEqual([
      'on-its-way',
    ]);
  });

  it('skips a compaction instead, as t3 does', () => {
    const compact = {
      ...queuedMessage('run-sprocket-1', 1, '/compact').message,
      id: MessageId.make('message-sprocket-1'),
    };
    const thread = threadWith([], starting);
    const facts = composerFacts({ ...thread, messages: [...thread.messages, compact] });
    expect(facts.canSteer).toBe(false);
    expect(facts.queued[0]?.sendNow).toBe('skip-compaction');
  });
});

describe('composerFacts', () => {
  it('reads nothing from no thread, and a first message from a thread with no run', () => {
    expect(composerFacts(null)).toEqual({
      running: false,
      activeRunId: null,
      canSteer: false,
      queued: [],
      queueHeld: false,
      requests: [],
      firstMessage: false,
    });
    expect(composerFacts(threadWith([])).firstMessage).toBe(true);
  });

  it('counts a turn as running while it prepares, starts, runs or waits, and not once it ends', () => {
    for (const status of ['preparing', 'starting', 'running', 'waiting'] as const) {
      expect(composerFacts(threadWith([], { runs: [runOf(status)] })).running, status).toBe(true);
    }
    for (const status of ['queued', 'completed', 'interrupted', 'failed', 'cancelled'] as const) {
      expect(composerFacts(threadWith([], { runs: [runOf(status)] })).running, status).toBe(false);
    }
    expect(composerFacts(threadWith([], { runs: [runOf('completed')] })).firstMessage).toBe(false);
  });

  it('lists the queued messages by their runs, in the order they will run', () => {
    const later = queuedMessage('run-sprocket-3', 3, 'And open a pull request');
    const sooner = queuedMessage('run-sprocket-2', 2, 'Then run the whole suite');
    const facts = composerFacts(
      threadWith(
        [
          userMessage('first', 1, 'Fix the flaky search test'),
          assistantMessage('answer', 2, 'On it.'),
        ],
        { runs: [runOf('running')], queued: [later, sooner] },
      ),
    );
    expect(facts.queued).toEqual([
      {
        runId: RunId.make('run-sprocket-2'),
        messageId: sooner.message.id,
        text: 'Then run the whole suite',
        held: false,
        own: true,
        sendNow: null,
      },
      {
        runId: RunId.make('run-sprocket-3'),
        messageId: later.message.id,
        text: 'And open a pull request',
        held: false,
        own: true,
        sendNow: null,
      },
    ]);
    expect(facts.queueHeld).toBe(false);

    // A queue position the person set comes before the run's place in the thread.
    const moved = composerFacts(
      threadWith([], {
        runs: [runOf('running')],
        queued: [
          { ...sooner, run: { ...sooner.run, queuePosition: 2 } },
          { ...later, run: { ...later.run, queuePosition: 1 } },
        ],
      }),
    );
    expect(moved.queued.map((queued) => queued.text)).toEqual([
      'And open a pull request',
      'Then run the whole suite',
    ]);
  });

  it("leaves out a run once its turn started, and what waits in the queue but is not the person's", () => {
    const started = queuedMessage('run-sprocket-2', 2, 'Then run the whole suite');
    const report = queuedMessage('run-sprocket-3', 3, 'Report from a subagent');
    const facts = composerFacts(
      threadWith([], {
        runs: [runOf('completed')],
        queued: [
          { ...started, run: { ...started.run, status: 'running' } },
          {
            ...report,
            message: {
              ...report.message,
              delegatedCompletion: {
                parentRunId: RunId.make('run-sprocket-1'),
                generation: 1,
                taskIds: [],
              },
            },
          },
        ],
      }),
    );
    expect(facts.queued).toEqual([]);
  });

  it('reads a queued run whose message the thread does not hold as a queued message', () => {
    const queued = queuedMessage('run-sprocket-2', 2, 'Then run the whole suite');
    const facts = composerFacts(threadWith([], { runs: [runOf('running'), queued.run] }));
    expect(facts.queued.map((message) => message.text)).toEqual([QUEUED_WITHOUT_TEXT]);
  });

  it("lists a message the host queued itself, an agent run's report, as not the person's own", () => {
    const queued = queuedMessage('run-sprocket-2', 2, 'Report from agent `reviewer`: looks good.');
    const reportId = MessageId.make(`${HOST_MESSAGE_PREFIX}message:thread-sprocket:report:run-1`);
    const report = {
      run: { ...queued.run, userMessageId: reportId },
      message: { ...queued.message, id: reportId },
    };
    const facts = composerFacts(threadWith([], { runs: [runOf('running')], queued: [report] }));
    expect(facts.queued.map(({ text, own }) => ({ text, own }))).toEqual([
      { text: 'Report from agent `reviewer`: looks good.', own: false },
    ]);
  });

  it("knows the host's prefix by the host's own constant", () => {
    expect(HOST_MESSAGE_PREFIX).toBe(HOST_ID_PREFIX);
  });

  it('says when a stop held the queue', () => {
    const held = threadWith([], {
      runs: [runOf('interrupted')],
      queued: [queuedMessage('run-sprocket-2', 2, 'Then run the whole suite', true)],
    });
    expect(composerFacts(held)).toMatchObject({ running: false, queueHeld: true });
    expect(composerFacts(held).queued.map((queued) => queued.held)).toEqual([true]);
  });

  it('lists what a turn waits on, once each, answerable here while the provider is live', () => {
    const facts = composerFacts(
      threadWith([APPROVAL, QUESTIONS, APPROVAL], {
        requests: [runtimeRequestOf(APPROVAL.requestId), runtimeRequestOf(QUESTIONS.requestId)],
      }),
    );
    expect(facts.requests.map((request) => [request.kind, request.answerable])).toEqual([
      ['approval', { by: 'live' }],
      ['questions', { by: 'live' }],
    ]);
  });

  it('drops a request once it is answered, expired or cancelled, or its item is done', () => {
    for (const status of ['resolved', 'expired', 'cancelled'] as const) {
      const facts = composerFacts(
        threadWith([APPROVAL], { requests: [runtimeRequestOf(APPROVAL.requestId, status)] }),
      );
      expect(facts.requests, status).toEqual([]);
    }
    expect(composerFacts(threadWith([{ ...APPROVAL, status: 'completed' }])).requests).toEqual([]);
    expect(
      composerFacts(
        threadWith([
          {
            ...QUESTIONS,
            questionAnswer: {
              requestId: QUESTIONS.requestId,
              answers: { scope: 'Both' },
              attachmentsByQuestionId: {},
            },
          },
        ]),
      ).requests,
    ).toEqual([]);
  });

  it('says how a request is answered when the provider cannot take it live', () => {
    const byMessage = composerFacts(
      threadWith([APPROVAL], {
        requests: [runtimeRequestOf(APPROVAL.requestId, 'pending', { type: 'message' })],
      }),
    );
    expect(byMessage.requests[0]?.answerable).toEqual({ by: 'message' });
    const gone = composerFacts(
      threadWith([APPROVAL], {
        requests: [
          runtimeRequestOf(APPROVAL.requestId, 'pending', {
            type: 'not_resumable',
            reason: 'The provider session restarted.',
          }),
        ],
      }),
    );
    expect(gone.requests[0]?.answerable).toEqual({
      by: 'nobody',
      reason: 'The provider session restarted.',
    });
    expect(
      composerFacts(threadWith([{ ...QUESTIONS, responseMode: 'message' }])).requests[0]
        ?.answerable,
    ).toEqual({ by: 'message' });
    // A question still pending when the host restarted: recovery says the answer goes as a message.
    const recovered = composerFacts(
      threadWith([QUESTIONS], {
        requests: [runtimeRequestOf(QUESTIONS.requestId, 'pending', { type: 'message' })],
      }),
    );
    expect(recovered.requests.map((request) => [request.kind, request.answerable])).toEqual([
      ['questions', { by: 'message' }],
    ]);
  });
});
