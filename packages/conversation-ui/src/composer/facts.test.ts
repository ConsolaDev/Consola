import { RunId } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import {
  APPROVAL,
  QUESTIONS,
  queuedMessage,
  runOf,
  runtimeRequestOf,
  threadWith,
} from '../testing/composer.ts';
import { assistantMessage, userMessage } from '../testing/items.ts';
import { composerFacts } from './facts.ts';

describe('composerFacts', () => {
  it('reads nothing from no thread, and a first message from a thread with no run', () => {
    expect(composerFacts(null)).toEqual({
      running: false,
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

  it('lists the queued messages in order, and leaves out the ones whose turn started', () => {
    const facts = composerFacts(
      threadWith(
        [
          userMessage('first', 1, 'Fix the flaky search test'),
          assistantMessage('answer', 2, 'On it.'),
          queuedMessage('queued-1', 3, 'Then run the whole suite'),
          queuedMessage('queued-2', 4, 'And open a pull request'),
        ],
        { runs: [runOf('running')] },
      ),
    );
    expect(facts.queued.map((item) => item.text)).toEqual([
      'Then run the whole suite',
      'And open a pull request',
    ]);
    expect(facts.queueHeld).toBe(false);
  });

  it('says when a stop held the queue', () => {
    const held = threadWith([queuedMessage('queued-1', 1, 'Then run the whole suite')], {
      runs: [
        runOf('interrupted'),
        { ...runOf('queued', RunId.make('run-sprocket-2')), queueHeld: true },
      ],
    });
    expect(composerFacts(held)).toMatchObject({ running: false, queueHeld: true });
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
