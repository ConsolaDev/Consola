import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from '@consola/conversation';
import type { OrchestrationV2Run, OrchestrationV2Subagent } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import { describe, expect, it } from 'vite-plus/test';

import { v2ThreadId } from './orchestrationV2TestFixtures.ts';
import { deriveThreadSubagents } from './threadSubagents.ts';

const at = (second: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 3, 10, 0, second));
const instance = ProviderInstanceId.make('claudeAgent');

const run = (
  ordinal: number,
  status: OrchestrationV2Run['status'] = 'completed',
): OrchestrationV2Run => ({
  id: RunId.make(`run-${ordinal}`),
  threadId: v2ThreadId,
  ordinal,
  providerInstanceId: instance,
  modelSelection: { instanceId: instance, model: 'claude-sonnet-5-5' },
  providerThreadId: null,
  userMessageId: MessageId.make(`message-${ordinal}`),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: at(0),
  startedAt: at(0),
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
});

const subagent = (
  id: string,
  overrides: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent => ({
  id: NodeId.make(id),
  threadId: v2ThreadId,
  runId: RunId.make('run-1'),
  parentNodeId: NodeId.make('root'),
  origin: 'provider_native',
  createdBy: 'agent',
  driver: ProviderDriverKind.make('claudeAgent'),
  providerInstanceId: instance,
  providerThreadId: null,
  childThreadId: ThreadId.make(`thread-${id}`),
  nativeTaskRef: null,
  prompt: 'Find where the parser reads its options',
  title: `Agent ${id}`,
  model: null,
  status: 'completed',
  result: null,
  startedAt: at(1),
  completedAt: at(2),
  updatedAt: at(2),
  ...overrides,
});

const listed = (subagents: readonly OrchestrationV2Subagent[], runs = [run(1), run(2)]) =>
  deriveThreadSubagents({ runs, subagents });
const ids = (subagents: readonly OrchestrationV2Subagent[], runs?: OrchestrationV2Run[]) =>
  listed(subagents, runs).map((each) => each.id);

describe('deriveThreadSubagents', () => {
  it('says what a row needs of each', () => {
    expect(
      listed([subagent('a', { status: 'running', progress: ' Reading package.json ' })]),
    ).toEqual([
      {
        id: 'a',
        childThreadId: 'thread-a',
        driver: 'claudeAgent',
        providerInstanceId: 'claudeAgent',
        status: 'running',
        startedAt: at(1),
        completedAt: at(2),
        result: null,
        title: 'Agent a',
        progress: 'Reading package.json',
      },
    ]);
    expect(listed([])).toEqual([]);
  });

  it('puts the newest turn first, and each turn in the order its subagents started', () => {
    const inTurn = (id: string, turn: number, second: number) =>
      subagent(id, { runId: RunId.make(`run-${turn}`), startedAt: at(second) });
    const subagents = [
      inTurn('old-late', 1, 9),
      inTurn('new-late', 2, 30),
      inTurn('old-early', 1, 3),
      inTurn('new-early', 2, 20),
    ];
    expect(ids(subagents)).toEqual(['new-early', 'new-late', 'old-early', 'old-late']);
    // By the turns' own order, however the thread lists them.
    expect(ids(subagents, [run(2), run(1)])).toEqual(ids(subagents));
  });

  it('keeps start order in a subagent’s own thread, which has no runs, and one not started yet last', () => {
    const own = (id: string, second: number | null) =>
      subagent(id, {
        runId: null,
        startedAt: second === null ? null : at(second),
        updatedAt: at(40),
      });
    expect(ids([own('second', 5), own('queued', null), own('first', 4)], [])).toEqual([
      'first',
      'second',
      'queued',
    ]);
  });

  it('lists one per thread: the one at work, else the newest', () => {
    const thread = ThreadId.make('thread-shared');
    const first = subagent('first', { childThreadId: thread, startedAt: at(1) });
    const again = subagent('again', { childThreadId: thread, startedAt: at(8) });
    expect(ids([first, again])).toEqual(['again']);
    expect(ids([again, first])).toEqual(['again']);
    expect(ids([{ ...first, status: 'running' }, again])).toEqual(['first']);
    expect(ids([{ ...again, status: 'running' }, first])).toEqual(['again']);
    // A follow-up that waits its turn does not hide the one at work.
    expect(
      ids([
        { ...first, status: 'running' },
        { ...again, status: 'pending' },
      ]),
    ).toEqual(['first']);
    // One with no thread of its own stands for itself.
    expect(
      ids([subagent('x', { childThreadId: null }), subagent('y', { childThreadId: null })]),
    ).toEqual(['x', 'y']);
  });

  it('leaves out the subagents of a turn that was rolled back', () => {
    const subagents = [subagent('kept', { runId: RunId.make('run-2') }), subagent('gone')];
    expect(ids(subagents, [run(1, 'rolled_back'), run(2)])).toEqual(['kept']);
  });

  it('names one by its title, else its task, else plainly', () => {
    const titles = listed([
      subagent('a', { title: '/root/chain_level_1/say_hello', startedAt: at(1) }),
      subagent('b', { title: null, startedAt: at(2) }),
      subagent('c', { title: '  ', prompt: '', startedAt: at(3) }),
      subagent('d', { title: null, prompt: `${'x'.repeat(90)}`, startedAt: at(4) }),
    ]).map((each) => each.title);
    expect(titles).toEqual([
      'Say Hello',
      'Find where the parser reads its options',
      'Subagent',
      `${'x'.repeat(77)}...`,
    ]);
  });
});
