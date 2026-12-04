import { ProviderDriverKind } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import { CLAUDE_INSTANCE, OPUS, SONNET } from '../testing/models.ts';
import { agentItem, agentRecord, agentThread, threadIdOf } from '../testing/subagents.ts';
import type { AgentOptions } from '../testing/subagents.ts';
import { answer, command, prompt, run, RUN_1, threadOf } from '../testing/turns.ts';
import { timelineEntries } from '../timeline/entries.ts';
import { stepOf } from '../timeline/nodes.ts';
import { timelineRows } from '../timeline/rows.ts';
import {
  isSubagentStep,
  nestedSubagents,
  subagentFacts,
  subagentLine,
  subagentModel,
} from './agents.ts';
import { cutInTheMiddle } from './NowLine.tsx';
import { doneAtOf, endsInAnswer, subagentTimingOf, withSubagentTurns } from './runless.ts';
import {
  elapsedWords,
  groupTiming,
  subagentCounts,
  subagentElapsedMs,
  subagentState,
  subagentStatusWord,
} from './status.ts';
import type { SubagentStatus } from './status.ts';

const STATUSES: ReadonlyArray<readonly [SubagentStatus, string]> = [
  ['pending', 'Queued'],
  ['running', 'Working'],
  ['waiting', 'Waiting'],
  ['idle', 'Idle'],
  ['completed', 'Done'],
  ['failed', 'Failed'],
  ['cancelled', 'Stopped'],
  ['interrupted', 'Stopped'],
];

const at = (seconds: number) => ({ epochMilliseconds: seconds * 1000 });

describe('a subagent’s status', () => {
  it('has a word for each', () => {
    for (const [status, word] of STATUSES) expect(subagentStatusWord(status)).toBe(word);
  });

  it('is not finished in a record that was cut off, and what ended stays ended', () => {
    for (const status of ['pending', 'running', 'waiting'] as const) {
      expect(subagentState(status, false)).toBe('unfinished');
      expect(subagentStatusWord(status, false)).toBe('Not finished');
    }
    expect(subagentState('completed', false)).toBe('done');
    expect(subagentState('idle', false)).toBe('idle');
  });

  it('is counted in a group in a fixed order, queued and waiting as working', () => {
    const counts = (...statuses: SubagentStatus[]) =>
      subagentCounts(statuses.map((status) => subagentState(status)))
        .map((each) => each.words)
        .join(' · ');
    expect(counts('completed', 'pending', 'waiting', 'running')).toBe('3 working · 1 done');
    expect(counts('idle', 'interrupted', 'failed', 'completed')).toBe(
      '1 done · 1 failed · 1 stopped · 1 idle',
    );
    expect(subagentCounts(['unfinished']).map((each) => each.words)).toEqual(['1 not finished']);
  });
});

describe('a subagent’s time', () => {
  it('counts while it works and stops where it ended', () => {
    const working = { status: 'running', startedAt: at(10), completedAt: null } as const;
    expect(subagentElapsedMs(working, 75_000)).toBe(65_000);
    expect(subagentElapsedMs(working, 75_000, false)).toBeNull();
    expect(subagentElapsedMs({ ...working, startedAt: null }, 75_000)).toBeNull();
    const ended = { status: 'completed', startedAt: at(10), completedAt: at(30) } as const;
    expect(subagentElapsedMs(ended, 75_000)).toBe(20_000);
    // A clock that is behind the host's never counts backwards.
    expect(subagentElapsedMs(working, 2000)).toBe(0);
  });

  it('keeps the width of its digits', () => {
    expect(elapsedWords(0)).toBe('0s');
    expect(elapsedWords(16_900)).toBe('16s');
    expect(elapsedWords(65_000)).toBe('1m 05s');
    expect(elapsedWords(3_905_000)).toBe('1h 05m');
  });

  it('of a group runs from the first start to the last end', () => {
    const one = { status: 'completed', startedAt: at(10), completedAt: at(30) } as const;
    const two = { status: 'failed', startedAt: at(5), completedAt: at(20) } as const;
    expect(groupTiming([one, two])).toEqual({
      status: 'completed',
      startedAt: at(5),
      completedAt: at(30),
    });
    const working = { status: 'running', startedAt: at(12), completedAt: null } as const;
    expect(groupTiming([one, working])).toEqual({
      status: 'running',
      startedAt: at(10),
      completedAt: null,
    });
    const unknown = { status: 'interrupted', startedAt: null, completedAt: null } as const;
    expect(groupTiming([one, unknown]).completedAt).toBeNull();
  });
});

const factsOf = (options: AgentOptions, record?: AgentOptions, live = true) => {
  const item = agentItem('one', options);
  const step = stepOf(item);
  if (!isSubagentStep(step)) throw new Error('Not a subagent.');
  return subagentFacts(step, record === undefined ? undefined : agentRecord(item, record), live);
};

describe('a subagent’s row', () => {
  it('is read from the thread’s record of it, which is newer than its item', () => {
    const facts = factsOf(
      { title: 'Subagent: Find timers', status: 'running', progress: 'Reading a.ts', from: 1000 },
      { title: 'Find the timers', status: 'completed', result: 'Two.', from: 2000, to: 9000 },
    );
    expect(facts).toMatchObject({
      title: 'Find the timers',
      state: 'done',
      word: 'Done',
      preview: 'Two.',
      threadId: threadIdOf('one'),
    });
    expect(facts.startedAt?.epochMilliseconds).toBe(2000);
    expect(facts.completedAt?.epochMilliseconds).toBe(9000);
  });

  it('is read from its item where the thread holds no record of it', () => {
    expect(factsOf({ title: 'Subagent: Find timers', progress: 'Reading a.ts' })).toMatchObject({
      title: 'Find timers',
      state: 'working',
      preview: 'Reading a.ts',
    });
    expect(factsOf({ opens: false }).threadId).toBeNull();
  });

  it('says what it does, or answered, or its status, with the status first where it matters', () => {
    const line = (options: AgentOptions, live = true) => {
      const { state, text } = subagentLine(factsOf(options, undefined, live), '/code/app');
      return [state, text].filter((each) => each !== '').join(' · ');
    };
    expect(line({ status: 'pending' })).toBe('Queued');
    expect(line({ status: 'running' })).toBe('Working');
    expect(line({ status: 'running', progress: 'Reading /code/app/src/a.ts' })).toBe(
      'Reading src/a.ts',
    );
    expect(line({ status: 'completed', progress: 'Reading', result: 'Two `sleep`.' })).toBe(
      'Two sleep.',
    );
    expect(line({ status: 'completed' })).toBe('Done');
    expect(line({ status: 'failed', result: 'No network.' })).toBe('Failed · No network.');
    expect(line({ status: 'interrupted', progress: 'Edited 3 files' })).toBe(
      'Stopped · Edited 3 files',
    );
    expect(line({ status: 'running', progress: 'Reading' }, false)).toBe('Not finished · Reading');
  });

  it('is one line however much a subagent wrote', () => {
    const { text } = subagentLine(
      factsOf({ status: 'completed', result: `One\n\nline ${'x'.repeat(4000)}` }),
      undefined,
    );
    expect(text).not.toContain('\n');
    expect(text.length).toBeLessThan(300);
  });

  it('comes right under the one that started it', () => {
    const place = (id: string, startedBy?: string) => {
      const item = agentItem(id);
      const step = stepOf(item);
      if (!isSubagentStep(step)) throw new Error('Not a subagent.');
      const record = agentRecord(item);
      const parentNodeId =
        startedBy === undefined ? record.parentNodeId : agentItem(startedBy).subagentId;
      return subagentFacts(step, { ...record, parentNodeId }, true);
    };
    const order = (...agents: Array<ReturnType<typeof place>>) =>
      nestedSubagents(agents).map(
        ({ agent, nested }) => `${nested ? '> ' : ''}${agent.step.item.id}`,
      );
    expect(order(place('a'), place('b'), place('c', 'a'))).toEqual(['a', '> c', 'b']);
    expect(order(place('a'), place('b', 'elsewhere'))).toEqual(['a', 'b']);
    // Two that name each other, or one that names itself, are drawn all the same.
    expect(order(place('a', 'b'), place('b', 'a'))).toEqual(['a', '> b']);
    expect(order(place('a', 'a'))).toEqual(['a']);
  });

  it('names its model where the record does, by its provider’s own name where it lists it', () => {
    const item = agentItem('one');
    const providers = [
      {
        instanceId: CLAUDE_INSTANCE,
        driver: ProviderDriverKind.make('claudeAgent'),
        displayName: 'Claude',
        models: [OPUS, SONNET],
      },
    ];
    expect(subagentModel(undefined, providers)).toBeNull();
    expect(subagentModel(agentRecord(item), providers)).toBeNull();
    const record = agentRecord(item, { model: OPUS.slug });
    expect(subagentModel(record, providers)).toEqual({ model: 'Opus 5.5', effort: null });
    expect(subagentModel(record, [])).toEqual({ model: 'Claude Opus 5.5', effort: null });
    expect(
      subagentModel(
        {
          ...record,
          modelSelection: {
            instanceId: CLAUDE_INSTANCE,
            model: OPUS.slug,
            options: [{ id: 'effort', value: 'high' }],
          },
        },
        providers,
      ),
    ).toEqual({ model: 'Opus 5.5', effort: 'High' });
  });

  it('keeps a path’s file name in sight', () => {
    expect(cutInTheMiddle('Reading src/a/b.ts')).toEqual(['Reading src/a', '/b.ts']);
    expect(cutInTheMiddle('Reading turbo.json')).toEqual(['Reading turbo.json', '']);
    expect(cutInTheMiddle('a/b and then more')).toEqual(['a/b and then more', '']);
    const long = `src/${'x'.repeat(60)}`;
    expect(cutInTheMiddle(long)).toEqual([long, '']);
  });
});

describe('a subagent’s own thread, which has no runs', () => {
  const entriesOf = (
    thread: ReturnType<typeof agentThread>,
    openFolds: ReadonlySet<string> = new Set(),
  ) => {
    const { projection, rows } = withSubagentTurns(thread, timelineRows(thread));
    if (projection === null) throw new Error('No thread.');
    return timelineEntries({ projection, rows, live: true, openFolds });
  };
  const kinds = (entries: ReturnType<typeof entriesOf>) => entries.map((entry) => entry.kind);
  const work = [
    command('a', 'ls', { at: 2 }),
    answer('say', 'Next, the tests.', { at: 4 }),
    command('b', 'pnpm test', { at: 6, status: 'running' }),
  ];

  it('is under way while its root turn is: nothing folds, and it says how long it works', () => {
    const entries = entriesOf(agentThread('one', work, { from: 5000 }));
    expect(kinds(entries)).toEqual(['item', 'working', 'work', 'item', 'work']);
    expect(entries[1]).toMatchObject({ kind: 'working', startedAt: 5000 });
    const last = entries.at(-1);
    expect(last?.kind === 'work' && last.live !== null).toBe(true);
  });

  it('thinks while it has done nothing yet', () => {
    const entries = entriesOf(agentThread('one', [], { from: 5000 }));
    expect(kinds(entries)).toEqual(['item', 'working', 'thinking']);
    expect(entries[2]).toMatchObject({ label: 'Thinking' });
  });

  it('folds to its time and its answer once it is done', () => {
    const thread = agentThread('one', [...work.slice(0, 2), answer('end', 'Two.', { at: 60 })], {
      status: 'completed',
      from: 5000,
      to: 101_000,
    });
    const entries = entriesOf(thread);
    expect(kinds(entries)).toEqual(['item', 'turn_fold', 'item']);
    expect(entries[1]).toMatchObject({ label: 'Worked for 1m 36s' });
    expect(entries[2]).toMatchObject({ endsTurn: true });
  });

  it('keeps its rows the same objects while they are unchanged', () => {
    const thread = agentThread('one', work, { from: 5000 });
    const rowsOf = () => withSubagentTurns({ ...thread }, timelineRows(thread)).rows;
    expect(rowsOf().map((row) => row.item)).toEqual(rowsOf().map((row) => row.item));
    expect(rowsOf()[1]?.item).toBe(rowsOf()[1]?.item);
  });

  it('folds an earlier task of one that was asked again', () => {
    const again = agentThread(
      'one',
      [
        ...work.slice(0, 2),
        prompt('again', 'And the docs?', { at: 100 }),
        command('c', 'cat README.md', { at: 110, status: 'running' }),
      ],
      { from: 5000 },
    );
    expect(kinds(entriesOf(again))).toEqual([
      'item',
      'turn_fold',
      'item',
      'item',
      'working',
      'work',
    ]);
  });

  it('is under way until its answer lands, and then folds over it', () => {
    const done = agentThread('one', work.slice(0, 1), {
      status: 'completed',
      from: 5000,
      to: 101_000,
    });
    const rows = timelineRows(done);
    expect(endsInAnswer(rows)).toBe(false);
    expect(doneAtOf(done)).toBe(101_000);
    const { projection, rows: drawn } = withSubagentTurns(done, rows, { landing: true });
    if (projection === null) throw new Error('No thread.');
    expect(kinds(timelineEntries({ projection, rows: drawn, live: true }))).toEqual([
      'item',
      'working',
      'work',
    ]);
    expect(endsInAnswer(timelineRows(agentThread('one', work.slice(0, 2), { from: 5000 })))).toBe(
      true,
    );
    expect(doneAtOf(agentThread('one', work, { from: 5000 }))).toBeNull();
  });

  it('is given the task it was asked where it holds no message of it, and only then', () => {
    const thread = agentThread('one', work, { from: 5000 });
    const rows = timelineRows(thread);
    expect(withSubagentTurns(thread, rows, { task: 'Look.' }).rows.length).toBe(rows.length);
    const untold = rows.filter(({ item }) => item.type !== 'user_message');
    const told = withSubagentTurns(thread, untold, { task: 'Look.' }).rows;
    expect(told[0]?.item).toMatchObject({ type: 'user_message', text: 'Look.' });
    expect(told.length).toBe(rows.length);
    expect(withSubagentTurns(thread, untold, { task: 'Look.' }).rows[0]?.item).toBe(told[0]?.item);
    expect(withSubagentTurns(thread, untold, { task: ' ' }).rows.length).toBe(untold.length);
  });

  it('leaves any other thread as it is', () => {
    const thread = threadOf([prompt('ask', 'Fix it.')], [run(RUN_1, 'running')]);
    const rows = timelineRows(thread);
    expect(withSubagentTurns(thread, rows)).toEqual({ projection: thread, rows });
    expect(withSubagentTurns(thread, rows).rows).toBe(rows);
  });

  it('says how the subagent stands', () => {
    expect(subagentTimingOf(null)).toBeNull();
    expect(subagentTimingOf(agentThread('one', [], { from: 5000 }))).toMatchObject({
      status: 'running',
      completedAt: null,
    });
    // One Consola runs itself has runs.
    expect(
      subagentTimingOf(threadOf([], [run(RUN_1, 'completed', { from: 0, to: 9 })])),
    ).toMatchObject({ status: 'completed' });
    expect(subagentTimingOf(threadOf([]))).toBeNull();
  });
});
