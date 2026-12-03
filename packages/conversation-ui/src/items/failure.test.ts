import { NodeId, PROVIDER_SIGNED_OUT_CODE, RunId } from '@consola/conversation';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import { CLAUDE_THREAD, runOf } from '../testing/composer.ts';
import { itemBase, projectionOf, userMessage } from '../testing/items.ts';
import { currentFailure, failureText, mayTryAgain } from './failure.ts';
import type { ItemOf } from './messages.tsx';

type Failure = ItemOf<'error'>['failure'];

const SIGNED_OUT: Failure = {
  class: 'provider_error',
  message: 'Claude is signed out.',
  code: PROVIDER_SIGNED_OUT_CODE,
  retryable: null,
};

const errorItem = (
  id: string,
  ordinal: number,
  over: Partial<ItemOf<'error'>> = {},
): ItemOf<'error'> => ({
  ...itemBase(id, ordinal, 'failed'),
  providerThreadId: CLAUDE_THREAD.id,
  type: 'error',
  failure: SIGNED_OUT,
  ...over,
});

const FIRST = RunId.make('run-sprocket-1');
const SECOND = RunId.make('run-sprocket-2');

const thread = (
  items: readonly OrchestrationV2TurnItem[],
  runs: ReadonlyArray<ReturnType<typeof runOf>>,
) => ({
  ...projectionOf([userMessage('ask', 0, 'Fix it.'), ...items]),
  providerThreads: [CLAUDE_THREAD],
  runs: [...runs],
});

describe('currentFailure', () => {
  it('is the error that ended the latest run, with its agent by name', () => {
    expect(currentFailure(thread([errorItem('out', 1)], [runOf('failed', FIRST)]))).toEqual({
      itemId: 'out',
      runId: FIRST,
      agent: 'Claude',
    });
  });

  it('is none before the thread loads, or when the latest run did not fail', () => {
    expect(currentFailure(null)).toBeNull();
    expect(currentFailure(thread([errorItem('out', 1)], [runOf('completed', FIRST)]))).toBeNull();
  });

  it.each(['preparing', 'running', 'completed', 'interrupted'] as const)(
    'is history once another run is %s',
    (status) => {
      expect(
        currentFailure(
          thread(
            [errorItem('out', 1)],
            [runOf('failed', FIRST), { ...runOf(status, SECOND), ordinal: 2 }],
          ),
        ),
      ).toBeNull();
    },
  );

  it('still stands while a message only waits in the queue', () => {
    expect(
      currentFailure(
        thread(
          [errorItem('out', 1)],
          [runOf('failed', FIRST), { ...runOf('queued', SECOND), ordinal: 2, startedAt: null }],
        ),
      )?.runId,
    ).toBe(FIRST);
  });

  it("is never a subagent's error, which ended no run", () => {
    expect(
      currentFailure(
        thread(
          [errorItem('child', 1, { nodeId: NodeId.make('node-child') })],
          [runOf('failed', FIRST)],
        ),
      ),
    ).toBeNull();
  });
});

describe('mayTryAgain', () => {
  it.each([
    ['a signed-out agent', SIGNED_OUT, true],
    ['a dropped connection', { ...SIGNED_OUT, class: 'transport_error', code: null }, true],
    ['a failure that says so', { ...SIGNED_OUT, code: 'api_error_529', retryable: true }, true],
    ['another failure', { ...SIGNED_OUT, code: 'api_error' }, false],
    ['a usage limit', { ...SIGNED_OUT, class: 'usage_limit', retryable: true }, false],
  ] as const)('%s: %s', (_name, failure, expected) => {
    expect(mayTryAgain(failure)).toBe(expected);
  });
});

describe('failureText', () => {
  it('tells backticked spans apart and changes nothing else', () => {
    expect(failureText('Run `claude auth login` **now** <b>')).toEqual([
      { code: false, text: 'Run ' },
      { code: true, text: 'claude auth login' },
      { code: false, text: ' **now** <b>' },
    ]);
    expect(failureText('A lone ` stays')).toEqual([{ code: false, text: 'A lone ` stays' }]);
  });
});
