import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from '@consola/conversation';
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import { describe, expect, it, vi } from 'vite-plus/test';

import { turnItemTimes, workLogEntryOf } from './entry.ts';
import {
  activeRunIds,
  attemptFolds,
  attemptReader,
  failedRunIds,
  finalAnswerKeys,
  isSteerItem,
  itemizedRunIds,
  itemStartsResponse,
  latestWords,
  liveSubagentKeys,
  retainedAnswerKeys,
  shownNodes,
  subagentsWaitedOn,
  turnFolds,
  withoutDelegations,
} from './turnFolds.ts';
import type { LogNode, LogNodeKind } from './turnFolds.ts';
import type { ActiveTurn } from './turn.ts';

const START = DateTime.makeUnsafe('2026-12-03T10:00:00.000Z');
const at = (seconds: number) => DateTime.add(START, { seconds });
const RUN_1 = RunId.make('run-1');
const RUN_2 = RunId.make('run-2');

type Item = OrchestrationV2TurnItem;
interface Options {
  readonly run?: RunId | null;
  readonly status?: Item['status'];
  readonly from?: number;
  readonly to?: number;
}

const base = (id: string, { run = RUN_1, status = 'completed', from = 0, to = from }: Options) => ({
  id: TurnItemId.make(id),
  threadId: ThreadId.make('thread-sprocket'),
  runId: run,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status,
  title: null,
  startedAt: at(from),
  completedAt: status === 'completed' ? at(to) : null,
  updatedAt: at(to),
});

const said = (id: string, options: Options & { steer?: boolean } = {}): Item => ({
  ...base(id, options),
  type: 'user_message',
  createdBy: 'user',
  creationSource: 'web',
  messageId: MessageId.make(`message-${id}`),
  inputIntent: options.steer === true ? 'steer' : 'turn_start',
  text: id,
  attachments: [],
});
const answer = (
  id: string,
  options: Options & { streaming?: boolean; final?: true } = {},
): Item => ({
  ...base(id, options),
  type: 'assistant_message',
  messageId: MessageId.make(`message-${id}`),
  text: `The words of ${id}. And more.`,
  streaming: options.streaming === true,
  ...(options.final === true ? { phase: 'final_answer' as const } : {}),
});
const command = (id: string, options: Options & { exitCode?: number } = {}): Item => ({
  ...base(id, options),
  type: 'command_execution',
  input: 'ls',
  ...(options.exitCode === undefined ? {} : { exitCode: options.exitCode }),
});
const subagent = (id: string, options: Options & { task?: string } = {}): Item => ({
  ...base(id, options),
  type: 'subagent',
  subagentId: NodeId.make(options.task ?? `node-${id}`),
  origin: options.task === undefined ? 'provider_native' : 'app_owned',
  driver: ProviderDriverKind.make('claudeAgent'),
  providerInstanceId: ProviderInstanceId.make('claude'),
  childThreadId: null,
  prompt: 'Find it.',
  result: null,
});
const error = (id: string, options: Options & { limit?: boolean } = {}): Item => ({
  ...base(id, { status: 'failed', ...options }),
  type: 'error',
  failure: {
    class: options.limit === true ? 'usage_limit' : 'provider_error',
    message: 'It stopped.',
    code: null,
    retryable: false,
  },
});
const notification = (id: string, options: Options = {}): Item => ({
  ...base(id, options),
  type: 'notification',
  source: { kind: 'system' },
  outcome: 'completed',
  summary: 'The build finished',
});
const stop = (id: string, options: Options = {}): Item => ({
  ...base(id, options),
  type: 'run_interrupt_result',
  message: 'Stopped',
});
const compaction = (id: string, options: Options = {}): Item => ({
  ...base(id, options),
  type: 'compaction',
  driver: ProviderDriverKind.make('claudeAgent'),
});
const tool = (id: string, toolName: string, output?: unknown): Item => ({
  ...base(id, {}),
  type: 'dynamic_tool',
  toolName,
  input: {},
  ...(output === undefined ? {} : { output }),
});

const KINDS: Partial<Record<Item['type'], LogNodeKind>> = {
  user_message: 'user',
  assistant_message: 'assistant',
  command_execution: 'step',
  dynamic_tool: 'step',
  reasoning: 'step',
  subagent: 'subagent',
  compaction: 'compaction',
};

/** What a view makes of an item, less what the rules do not read. */
function nodeOf(item: Item, attempt?: OrchestrationV2RunAttempt): LogNode {
  const kind = KINDS[item.type] ?? 'card';
  const times = turnItemTimes(item);
  return {
    kind,
    key: item.id,
    item,
    entry: workLogEntryOf(item),
    startedAt: times.startedAt,
    endedAt: times.updatedAt,
    attempt,
    member: kind !== 'user' && kind !== 'card',
    foldable: kind !== 'user' && kind !== 'card',
  };
}
const nodesOf = (...items: readonly Item[]) => items.map((item) => nodeOf(item));

const run = (
  id: RunId,
  status: OrchestrationV2Run['status'],
  from = 0,
  to: number | null = null,
): OrchestrationV2Run => ({
  id,
  threadId: ThreadId.make('thread-sprocket'),
  ordinal: 1,
  providerInstanceId: ProviderInstanceId.make('claude'),
  modelSelection: { instanceId: ProviderInstanceId.make('claude'), model: 'claude-sonnet-4-6' },
  providerThreadId: null,
  userMessageId: MessageId.make('message-1'),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: at(from),
  startedAt: at(from),
  completedAt: to === null ? null : at(to),
  checkpointId: null,
  contextHandoffId: null,
});
const runsOf = (...runs: readonly OrchestrationV2Run[]) =>
  new Map(runs.map((each) => [String(each.id), each] as const));

const attempt = (
  id: string,
  status: OrchestrationV2RunAttempt['status'],
  until: number | null = null,
): OrchestrationV2RunAttempt => ({
  id: RunAttemptId.make(id),
  runId: RUN_1,
  attemptOrdinal: 1,
  rootNodeId: NodeId.make(`root-${id}`),
  providerInstanceId: ProviderInstanceId.make('claude'),
  providerThreadId: ProviderThreadId.make('provider-thread'),
  providerTurnId: null,
  reason: 'initial',
  status,
  startedAt: at(0),
  completedAt: until === null ? null : at(until),
});

const NONE: ReadonlySet<string> = new Set();

/** The folds of `nodes`, in a few words: where each stands, its label and what it hides. */
function folds(
  nodes: readonly LogNode[],
  {
    runs = runsOf(),
    latestRunId = null,
    unfolded = NONE,
  }: {
    readonly runs?: ReadonlyMap<string, OrchestrationV2Run>;
    readonly latestRunId?: RunId | null;
    readonly unfolded?: ReadonlySet<string>;
  } = {},
) {
  const drawn = turnFolds({
    nodes,
    runs,
    latestRunId,
    unfolded,
    liveSubagents: liveSubagentKeys(nodes),
    retained: retainedAnswerKeys(nodes),
  });
  return [...drawn].map(
    ([anchor, fold]) => `${anchor}: ${fold.label} [${[...fold.hidden].join(' ')}]`,
  );
}

const done = runsOf(run(RUN_1, 'completed', 0, 760));

describe('where a turn starts', () => {
  it('is a message that is no steer, or a notification', () => {
    expect(itemStartsResponse(said('ask'))).toBe(true);
    expect(itemStartsResponse(notification('woke'))).toBe(true);
    expect(itemStartsResponse(said('also', { steer: true }))).toBe(false);
    expect(isSteerItem(said('also', { steer: true }))).toBe(true);
    expect(itemStartsResponse(answer('words'))).toBe(false);
  });
});

describe('the attempt of an item', () => {
  it('is read by the execution node it hangs from, up to the root of one', () => {
    const own = attempt('one', 'completed');
    const child = { parentNodeId: NodeId.make('root-one'), rootNodeId: NodeId.make('other') };
    const nodes = new Map<string, OrchestrationV2ExecutionNode>([
      ['child', { ...({} as OrchestrationV2ExecutionNode), ...child }],
    ]);
    const read = attemptReader([own], nodes);
    const hung = (nodeId: string): Item => ({ ...command('a'), nodeId: NodeId.make(nodeId) });
    expect(read(hung('root-one'))).toBe(own);
    expect(read(hung('child'))).toBe(own);
    expect(read(hung('nowhere'))).toBeUndefined();
    expect(read({ ...hung('root-one'), runId: RUN_2 })).toBeUndefined();
    expect(attemptReader([], nodes)(hung('root-one'))).toBeUndefined();
  });

  it('is read once around a loop of nodes', () => {
    const loop = (parent: string) => ({
      ...({} as OrchestrationV2ExecutionNode),
      parentNodeId: NodeId.make(parent),
      rootNodeId: NodeId.make('none'),
    });
    const nodes = new Map([
      ['a', loop('b')],
      ['b', loop('a')],
    ]);
    const read = attemptReader([attempt('one', 'completed')], nodes);
    expect(read({ ...command('x'), nodeId: NodeId.make('a') })).toBeUndefined();
  });
});

describe('the answer that ends a turn', () => {
  it('is its run’s last, or the last after its prompt when it has no run', () => {
    const nodes = nodesOf(
      said('ask'),
      answer('first'),
      answer('second'),
      said('old', { run: null }),
      answer('third', { run: null }),
      said('older', { run: null }),
      answer('fourth', { run: null }),
    );
    expect([...finalAnswerKeys(nodes)]).toEqual(['second', 'third', 'fourth']);
  });

  it('stays too when the agent marked it final, or a steer cut its attempt short after it', () => {
    const cut = attempt('one', 'superseded', 20);
    const nodes = [
      nodeOf(answer('final', { final: true })),
      nodeOf(answer('complete', { to: 10 }), cut),
    ];
    expect([...retainedAnswerKeys(nodes)]).toEqual(['final', 'complete']);
    // Not one that a step came after, nor one still being written when it was cut.
    expect([
      ...retainedAnswerKeys([nodeOf(answer('a', { to: 10 }), cut), nodeOf(command('b'), cut)]),
    ]).toEqual([]);
    expect([...retainedAnswerKeys([nodeOf(answer('a', { to: 30 }), cut)])]).toEqual([]);
    expect([...retainedAnswerKeys([nodeOf(answer('a', { streaming: true }), cut)])]).toEqual([]);
  });
});

describe('subagents', () => {
  it('stay with the ones started beside them while any of them runs', () => {
    const nodes = nodesOf(
      subagent('one'),
      subagent('two', { status: 'running' }),
      command('between'),
      subagent('three'),
    );
    expect([...liveSubagentKeys(nodes)]).toEqual(['one', 'two']);
  });

  it('are waited on when nothing was done since they started', () => {
    const running = subagent('one', { status: 'running' });
    expect(subagentsWaitedOn(nodesOf(running, subagent('two')), RUN_1)).toBe(1);
    expect(subagentsWaitedOn(nodesOf(running, answer('I wait')), RUN_1)).toBe(1);
    expect(subagentsWaitedOn(nodesOf(running, command('more')), RUN_1)).toBe(0);
    expect(subagentsWaitedOn(nodesOf(running), RUN_2)).toBe(0);
  });

  it('take the place of the call that started them', () => {
    const call = tool('call', 't3-code.delegate_task', { taskId: 'task-1' });
    const child = subagent('child', { task: 'task-1' });
    const keys = (...items: readonly Item[]) =>
      withoutDelegations(nodesOf(...items)).map((n) => n.key);
    expect(keys(call, child)).toEqual(['child']);
    expect(keys(call)).toEqual(['call']);
    expect(keys(call, subagent('other', { task: 'task-2' }))).toEqual(['call', 'other']);
    expect(keys(tool('failed', 't3-code.delegate_task', { isError: true }), child)).toEqual([
      'failed',
      'child',
    ]);
    expect(keys(tool('else', 'lookup', { taskId: 'task-1' }), child)).toEqual(['else', 'child']);
  });
});

describe('runs that failed', () => {
  it('are those that say so, and those with an error of their own', () => {
    const nodes = nodesOf(error('broke', { run: RUN_2 }));
    expect([...failedRunIds(nodes, [run(RUN_1, 'failed'), run(RUN_2, 'completed')])]).toEqual([
      RUN_1,
      RUN_2,
    ]);
    const child: Item = { ...error('child'), parentItemId: TurnItemId.make('other') };
    expect([...failedRunIds(nodesOf(child), [])]).toEqual([]);
  });

  it('have their steps listed, but for a usage limit', () => {
    const failed = new Set<string>([RUN_1]);
    expect([...itemizedRunIds(nodesOf(error('broke')), failed)]).toEqual([RUN_1]);
    expect([...itemizedRunIds(nodesOf(error('limit', { limit: true })), failed)]).toEqual([]);
    // The limit is said elsewhere.
    expect([...itemizedRunIds(nodesOf(), failed, new Set([RUN_1]))]).toEqual([]);
    expect([
      ...itemizedRunIds(nodesOf(error('limit', { limit: true }), error('broke')), failed),
    ]).toEqual([RUN_1]);
  });
});

describe('a finished turn', () => {
  const turn = nodesOf(
    said('ask'),
    answer('so far'),
    command('a', { to: 600 }),
    answer('end', { to: 760 }),
  );

  it('folds to its time and its last answer', () => {
    expect(folds(turn, { runs: done })).toEqual(['so far: Worked for 12m 40s [so far a]']);
    // Its items' own times do when its run is not there, less than a second being no number.
    expect(folds(turn)).toEqual(['so far: Worked for 12m 40s [so far a]']);
    expect(folds(nodesOf(said('ask'), command('a'), answer('end')))).toEqual(['a: Worked [a]']);
  });

  it('stays open while it streams, when it is told to, and when it is the latest stopped', () => {
    expect(folds(nodesOf(said('ask'), command('a'), answer('end', { streaming: true })))).toEqual(
      [],
    );
    expect(folds(turn, { unfolded: new Set([RUN_1]) })).toEqual([]);
    const stopped = [...turn, nodeOf(stop('stopped'))];
    const runs = runsOf(run(RUN_1, 'interrupted', 0, 125));
    expect(folds(stopped, { runs, latestRunId: RUN_1 })).toEqual([]);
    expect(folds(stopped, { runs, latestRunId: RUN_2 })).toEqual([
      'so far: You stopped after 2m 5s [so far a]',
    ]);
    // Stopped and taken up again, it was not stopped.
    expect(folds(stopped, { runs: done, latestRunId: RUN_1 })).toEqual([
      'so far: Worked for 12m 40s [so far a]',
    ]);
  });

  it('keeps its latest compaction, what still runs, and what failed after its answer', () => {
    const nodes = nodesOf(
      said('ask'),
      command('a'),
      compaction('old'),
      compaction('new'),
      subagent('child', { status: 'running' }),
      answer('end'),
      command('fine'),
      command('failed', { status: 'failed', exitCode: 1 }),
      command('server', { status: 'running' }),
    );
    expect(folds(nodes, { runs: done })).toEqual(['a: Worked for 12m 40s [a old fine]']);
  });

  it('does not fold when only a compaction would', () => {
    expect(
      folds(nodesOf(said('ask'), compaction('old'), compaction('new'), answer('end'))),
    ).toEqual([]);
  });

  it('is split by a steer sent into its work, once for several', () => {
    const steered = (...middle: readonly Item[]) =>
      nodesOf(
        said('ask'),
        command('a', { to: 50 }),
        ...middle,
        command('b', { from: 110, to: 130 }),
        answer('end', { from: 140, to: 165 }),
      );
    expect(folds(steered(said('also', { steer: true, from: 100 })), { runs: done })).toEqual([
      'a: Worked for 12m 40s [a]',
      'b: Continued for 1m 5s [b]',
    ]);
    expect(
      folds(
        steered(said('also', { steer: true, from: 90 }), said('and', { steer: true, from: 100 })),
        { runs: done },
      ),
    ).toEqual(['a: Worked for 12m 40s [a]', 'b: Continued for 1m 5s [b]']);
    const at0 = nodesOf(
      said('ask'),
      command('a'),
      said('also', { steer: true }),
      command('b'),
      answer('end'),
    );
    expect(folds(at0, { runs: done })[1]).toBe('b: Continued [b]');
    // One sent before it did anything splits nothing.
    const early = nodesOf(said('ask'), said('also', { steer: true }), command('a'), answer('end'));
    expect(folds(early, { runs: done })).toHaveLength(1);
  });

  it('reads a steered turn of thousands of steps once, never each step against the rest', () => {
    const steps = Array.from({ length: 8000 }, (_, index) => command(`c${index}`, { from: index }));
    const nodes = nodesOf(
      said('ask'),
      ...steps.slice(0, 4000),
      said('also', { steer: true, from: 4000 }),
      ...steps.slice(4000),
      answer('end', { from: 8000 }),
    );
    const searched = vi.spyOn(Array.prototype, 'includes');
    const drawn = folds(nodes, { runs: done });
    const searches = searched.mock.calls.length;
    searched.mockRestore();
    expect(drawn).toHaveLength(2);
    expect(searches).toBeLessThan(10);
  });

  it('counts no time of a subagent that came after its answer', () => {
    const nodes = nodesOf(
      said('ask'),
      command('a', { to: 60 }),
      answer('end', { to: 120 }),
      subagent('late', { from: 130, to: 900 }),
    );
    expect(folds(nodes)).toEqual(['a: Worked for 2m 0s [a]']);
  });

  it('folds with no run of its own by its prompt, unless it failed', () => {
    const runless = (...items: readonly Item[]) =>
      folds(nodesOf(said('ask', { run: null }), ...items));
    expect(
      runless(command('a', { run: null, to: 5 }), answer('end', { run: null, to: 9 })),
    ).toEqual(['a: Worked for 9s [a]']);
    const broke: LogNode = { ...nodeOf(error('broke', { run: null })), member: true };
    expect(
      folds([...nodesOf(said('ask', { run: null }), command('a', { run: null })), broke]),
    ).toEqual([]);
  });

  it('folds work of an earlier run that stands in a later turn with that turn', () => {
    const nodes = nodesOf(
      said('ask'),
      command('a'),
      subagent('resumed', { run: RUN_2 }),
      answer('end'),
      said('again', { run: RUN_2 }),
      answer('end 2', { run: RUN_2 }),
    );
    expect(folds(nodes, { runs: done })).toEqual(['a: Worked for 12m 40s [a resumed]']);
  });
});

describe('an attempt another took the place of', () => {
  it('folds to one line, unless it holds an answer that stays or its run failed', () => {
    const cut = attempt('one', 'superseded', 20);
    const nodes = [
      nodeOf(command('old'), cut),
      nodeOf(answer('half', { to: 30 }), cut),
      nodeOf(command('new'), attempt('two', 'running')),
    ];
    const read = (from: readonly LogNode[], failed: ReadonlySet<string> = NONE) =>
      [...attemptFolds(from, failed, NONE, retainedAnswerKeys(from))].map(
        ([anchor, fold]) => `${anchor}: ${fold.id} [${[...fold.hidden].join(' ')}]`,
      );
    expect(read(nodes)).toEqual(['old: attempt:one [old half]']);
    expect(read(nodes, new Set([RUN_1]))).toEqual([]);
    expect(read([nodeOf(command('old'), cut), nodeOf(answer('whole', { to: 10 }), cut)])).toEqual(
      [],
    );
  });
});

describe('a turn under way', () => {
  const turn: ActiveTurn = { runId: RUN_2, startedAt: 0, ended: false, startingLabel: null };

  it('is its run, and what ran since its message', () => {
    const nodes = nodesOf(
      said('ask'),
      command('old'),
      said('again', { run: RUN_2 }),
      command('restarted', { run: RunId.make('run-3') }),
    );
    expect([...activeRunIds(nodes, turn)]).toEqual([RUN_2, 'run-3']);
    expect([...activeRunIds(nodes, null)]).toEqual([]);
  });

  it('says its latest words, never those of the turn before', () => {
    expect(latestWords(nodesOf(said('ask'), answer('now'), command('a')))).toBe(
      'The words of now.',
    );
    expect(latestWords(nodesOf(answer('before'), said('ask'), command('a')))).toBeNull();
  });

  it('is left out of what zen shows, which is the answers and what is no step', () => {
    const nodes = nodesOf(
      said('ask'),
      answer('so far'),
      command('a'),
      error('broke', { status: 'completed' }),
      answer('end'),
      said('again', { run: RUN_2 }),
      answer('under way', { run: RUN_2 }),
    );
    const keys = (under: ActiveTurn | null) => shownNodes(nodes, 'zen', under).map((n) => n.key);
    expect(keys(turn)).toEqual(['ask', 'broke', 'end', 'again']);
    expect(keys(null)).toEqual(['ask', 'broke', 'end', 'again', 'under way']);
  });

  it('keeps an answer to a steer that the turn went on after, in zen', () => {
    const nodes = nodesOf(
      said('ask'),
      said('also', { steer: true }),
      answer('to the steer'),
      answer('end'),
    );
    expect(shownNodes(nodes, 'zen', null).map((n) => n.key)).toEqual([
      'ask',
      'also',
      'to the steer',
      'end',
    ]);
  });

  it('hides steps by the setting, and never a card', () => {
    const card: LogNode = { ...nodeOf(tool('app', 'show_dashboard')), kind: 'card' };
    const nodes = [
      ...nodesOf(command('ok'), command('bad', { status: 'failed', exitCode: 1 })),
      card,
    ];
    const keys = (visibility: 'showAll' | 'hideSuccessful' | 'hideAll') =>
      shownNodes(nodes, visibility, null).map((n) => n.key);
    expect(keys('showAll')).toEqual(['ok', 'bad', 'app']);
    expect(keys('hideSuccessful')).toEqual(['bad', 'app']);
    expect(keys('hideAll')).toEqual(['app']);
  });
});
