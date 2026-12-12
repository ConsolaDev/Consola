import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import { RunId } from '@consola/conversation';
import * as presentation from '@consola/conversation-client/work-log/presentation';
import { describe, expect, it, vi } from 'vite-plus/test';

import { runtimeRequestOf } from '../testing/composer.ts';

import { ITEM_FIXTURES, MCP_APP_TOOL, projectionOf } from '../testing/items.ts';
import {
  answer,
  approval,
  attempt,
  checkpoint,
  command,
  compaction,
  edit,
  failure,
  notice,
  notification,
  prompt,
  question,
  readFile,
  readImage,
  run,
  RUN_1,
  RUN_2,
  stopRequest,
  stopResult,
  subagent,
  thought,
  threadOf,
  todos,
  tool,
  under,
} from '../testing/turns.ts';
import { makeTimelineEntries, timelineEntries } from './entries.ts';
import type { TimelineEntriesInput, TimelineEntry, WorkEntry } from './entries.ts';
import { timelineRows } from './rows.ts';

const entriesOf = (
  projection: OrchestrationV2ThreadProjection,
  options: Partial<Omit<TimelineEntriesInput, 'projection' | 'rows'>> = {},
) => timelineEntries({ projection, rows: timelineRows(projection), live: true, ...options });

const idOf = (key: string) => key.slice(key.lastIndexOf('/') + 1);

/** An entry in a few words, so a list of them reads as the timeline does. */
function said(entry: TimelineEntry): string {
  switch (entry.kind) {
    case 'item':
      return idOf(entry.key);
    case 'mcp_sign_in_group':
      return `sign-ins(${entry.items.length})`;
    case 'work': {
      const ids = entry.steps.map((step) => idOf(step.key)).join(' ');
      if (entry.live === null) return `[${ids}]`;
      const step = entry.live.step;
      return `live[${ids}] on ${step === null ? 'thinking' : idOf(step.key)}`;
    }
    case 'working':
      return 'Working';
    case 'thinking':
      return entry.label;
    case 'turn_fold':
    case 'attempt_fold':
      return entry.open ? `${entry.label} (open)` : entry.label;
    default:
      throw new Error('An entry of no known kind');
  }
}

const read = (
  projection: OrchestrationV2ThreadProjection,
  options?: Partial<Omit<TimelineEntriesInput, 'projection' | 'rows'>>,
) => entriesOf(projection, options).map(said);

/** The same, with every turn's fold open and its line left out. */
const readOpen = (
  projection: OrchestrationV2ThreadProjection,
  options?: Partial<Omit<TimelineEntriesInput, 'projection' | 'rows'>>,
) =>
  entriesOf(projection, {
    live: false,
    openFolds: new Set<string>([RUN_1, RUN_2]),
    ...options,
  }).filter((entry) => entry.kind !== 'turn_fold');

const readFlat = (...args: Parameters<typeof readOpen>) => readOpen(...args).map(said);

const running = [run(RUN_1, 'running')];
const finished = [run(RUN_1, 'completed', { from: 0, to: 760 })];
const FOLD = 'Worked for 12m 40s';

describe('steps next to each other', () => {
  it('are one entry, and what is said between them splits them', () => {
    const items = [
      prompt('ask', 'Fix it.'),
      command('a', 'ls'),
      command('b', 'pwd'),
      answer('so-far', 'I see.'),
      readFile('c', 'src/search.ts'),
      thought('d', 'The timer is the suspect.'),
      edit('e', 'src/search.ts'),
      answer('last', 'Done.'),
    ];
    expect(readFlat(threadOf(items))).toEqual(['ask', '[a b]', 'so-far', '[c d e]', 'last']);
  });

  it('never hold what asks, warns or has a card of its own', () => {
    const items = [
      command('a', 'ls'),
      approval('waits', 'waiting'),
      command('b', 'ls'),
      question('asks', null),
      command('c', 'ls'),
      question('answered', 'Both'),
      command('d', 'ls'),
      failure('broke', { status: 'completed' }),
      command('e', 'ls'),
      notice('warned', 'The session will stop soon.'),
      command('f', 'ls'),
      notification('told', 'The build finished.'),
      command('g', 'ls'),
      todos('list', [['Find the test', 'running']]),
      command('h', 'ls'),
      compaction('compacted'),
      command('i', 'ls'),
    ];
    const entries = readOpen(threadOf(items, finished));
    expect(
      entries.filter((entry) => entry.kind === 'work').every((e) => e.steps.length === 1),
    ).toBe(true);
    expect(entries.filter((entry) => entry.kind === 'item').map((e) => idOf(e.key))).toEqual([
      'waits',
      'asks',
      'answered',
      'broke',
      'warned',
      'told',
      'list',
      'compacted',
    ]);
  });

  it('hold an approval that was answered, and a question nobody answers any more', () => {
    const closed = { ...question('closed', null), status: 'cancelled' as const };
    expect(
      readFlat(threadOf([command('a', 'ls'), approval('given', 'completed'), closed])),
    ).toEqual(['[a given closed]']);
  });

  it('split at a run, and at an attempt', () => {
    expect(readFlat(threadOf([command('a', 'ls'), command('b', 'ls', { run: RUN_2 })]))).toEqual([
      '[a]',
      '[b]',
    ]);
    const items = [under('root-1', command('a', 'ls')), under('root-2', command('b', 'ls'))];
    const attempts = [attempt('one', 'root-1', 'completed'), attempt('two', 'root-2', 'running')];
    expect(readFlat(threadOf(items, [], attempts))).toEqual(['[a]', '[b]']);
  });

  it('are drawn one by one once their run failed, but not on a usage limit', () => {
    const items = [prompt('ask', 'Fix it.'), command('a', 'ls'), command('b', 'ls')];
    const failed = [run(RUN_1, 'failed', { to: 5 })];
    expect(read(threadOf([...items, failure('broke')], failed))).toEqual([
      'ask',
      '[a]',
      '[b]',
      'broke',
    ]);
    const limited = threadOf([...items, failure('limit', { usageLimit: true })], failed);
    expect(read(limited)).toEqual(['ask', '[a b]', 'limit']);
    // Nor while the composer's strip says it, and no row does.
    const rows = timelineRows(limited).filter(({ item }) => item.type !== 'error');
    const entries = timelineEntries({ projection: limited, rows, live: true });
    expect(entries.map(({ kind }) => kind)).toEqual(['item', 'work']);
  });

  it('leave an MCP app and a sandbox link their own card, where the app draws them', () => {
    const items = [command('a', 'ls'), MCP_APP_TOOL, command('b', 'ls')];
    expect(readFlat(threadOf(items), { drawsApps: true })).toEqual([
      '[a]',
      'dynamic-tool-app',
      '[b]',
    ]);
    expect(readFlat(threadOf(items))).toEqual(['[a dynamic-tool-app b]']);
    const link = tool('link', 'mcp__t3-code__consola_sandbox_link', { port: 3000 });
    const entries = readFlat(threadOf([command('a', 'ls'), link, command('b', 'ls')]), {
      drawsSandboxLinks: true,
    });
    expect(entries).toEqual(['[a]', 'link', '[b]']);
  });

  it('draw nothing of a thought with no words yet', () => {
    expect(readFlat(threadOf([thought('empty', ' ')]))).toEqual([]);
    expect(readFlat(threadOf([thought('empty', ''), command('a', 'ls')]))).toEqual(['[a]']);
  });

  it('draw subagents started together as one, away from the steps', () => {
    const items = [
      command('a', 'ls'),
      subagent('one', 'Find sleeping tests'),
      subagent('two', 'Find timers'),
      command('b', 'ls'),
    ];
    const entries = readOpen(threadOf(items));
    expect(entries.map(said)).toEqual(['[a]', '[one two]', '[b]']);
    expect(entries.map((entry) => entry.kind === 'work' && entry.subagents)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it('leave out a call that only started a subagent with a row of its own', () => {
    const delegate = tool('call', 't3-code.delegate_task', {}, { output: { taskId: 'task-1' } });
    const items = [delegate, subagent('child', 'Find timers', { taskId: 'task-1' })];
    expect(readFlat(threadOf(items))).toEqual(['[child]']);
    expect(readFlat(threadOf([delegate]))).toEqual(['[call]']);
  });
});

describe('a turn under way', () => {
  it('says nothing of its own while it waits on a worktree the setup card says', () => {
    const asked = prompt('ask', 'Fix it.');
    const preparing = { ...run(RUN_1, 'preparing'), startedAt: null };
    const thread = threadOf([asked], [preparing]);
    expect(read(thread, { hideWorktreeSetup: true })).toEqual(['ask']);
    // Without the card, as before; and once the run started, the card is gone.
    expect(read(thread)).toEqual(['ask', 'Working', 'Thinking']);
    expect(read(threadOf([asked], running), { hideWorktreeSetup: true })).toEqual([
      'ask',
      'Working',
      'Thinking',
    ]);
  });

  it('says how long it works, and the step it is on', () => {
    const items = [
      prompt('ask', 'Fix it.'),
      answer('first', 'Looking.'),
      command('a', 'ls'),
      thought('why', 'The timer is the suspect. It fails.'),
      command('b', 'pnpm test', { status: 'running' }),
    ];
    const entries = entriesOf(threadOf(items, running));
    expect(entries.map(said)).toEqual(['ask', 'Working', 'first', 'live[a why b] on b']);
    const work = entries.at(-1) as WorkEntry;
    expect(work.live?.thought?.item.id).toBe('why');
  });

  it('stays on the last step until the next, and thinks on after one that failed', () => {
    const asked = prompt('ask', 'Fix it.');
    expect(read(threadOf([asked, command('a', 'ls')], running))).toEqual([
      'ask',
      'Working',
      'live[a] on a',
    ]);
    const broke = command('a', 'ls', { status: 'failed', exitCode: 1 });
    expect(read(threadOf([asked, broke], running))).toEqual([
      'ask',
      'Working',
      'live[a] on thinking',
    ]);
  });

  it('thinks before its first step, and after its words', () => {
    expect(read(threadOf([prompt('ask', 'Fix it.')], running))).toEqual([
      'ask',
      'Working',
      'Thinking',
    ]);
    const said1 = answer('said', 'Looking.');
    expect(read(threadOf([prompt('ask', 'Fix it.'), said1], running))).toEqual([
      'ask',
      'Working',
      'said',
      'Thinking',
    ]);
    const streaming = answer('said', 'Look', { streaming: true });
    expect(read(threadOf([prompt('ask', 'Fix it.'), streaming], running))).toEqual([
      'ask',
      'Working',
      'said',
    ]);
  });

  it('says it waits on its subagents', () => {
    const items = [
      prompt('ask', 'Fix it.'),
      subagent('one', 'Find timers', { status: 'running' }),
      subagent('two', 'Find sleeps', { status: 'running' }),
    ];
    expect(read(threadOf(items, running)).at(-1)).toBe('Waiting on 2 subagents');
  });

  it('thinks of nothing while the person is asked, or the context is compacted', () => {
    const items = [prompt('ask', 'Fix it.'), command('a', 'ls'), approval('may-i', 'waiting')];
    expect(read(threadOf(items, running))).toEqual(['ask', 'Working', '[a]', 'may-i']);
    const compacts = [prompt('ask', 'Go on.'), compaction('compacts', { status: 'running' })];
    expect(read(threadOf(compacts, running))).toEqual(['ask', 'Working', 'compacts']);
  });

  it('keeps a command that still runs in sight, after what was said since', () => {
    const items = [
      prompt('ask', 'Fix it.'),
      command('server', 'pnpm dev', { status: 'running' }),
      answer('said', 'The server runs.'),
      command('test', 'pnpm test', { status: 'running' }),
    ];
    expect(read(threadOf(items, running))).toEqual([
      'ask',
      'Working',
      'live[server] on server',
      'said',
      'live[test] on test',
    ]);
  });

  it('keeps every key while steps come, the turn ends and its line changes', () => {
    const asked = prompt('ask', 'Fix it.');
    const a = command('a', 'ls', { status: 'running' });
    const done = command('a', 'ls');
    const b = command('b', 'pwd', { status: 'running' });
    const keys = (items: OrchestrationV2TurnItem[], runs = running) =>
      entriesOf(threadOf(items, runs)).map((entry) => entry.key);
    const [askKey, turnKey, workKey] = keys([asked, a]);
    expect(keys([asked, done, b])).toEqual([askKey, turnKey, workKey]);
    expect(keys([asked, done, command('b', 'pwd'), answer('end', 'Done.')])).toEqual(
      expect.arrayContaining([askKey, turnKey, workKey]),
    );
    // Over: the turn's line takes the place of "Working for".
    expect(keys([asked, done, command('b', 'pwd'), answer('end', 'Done.')], finished)).toEqual([
      askKey,
      turnKey,
      expect.stringContaining('end'),
    ]);
  });

  it('has the same list of steps while its steps are the same', () => {
    const items = [prompt('ask', 'Fix it.'), command('a', 'ls'), command('b', 'pwd')];
    const first = entriesOf(threadOf(items, running)).at(-1) as WorkEntry;
    const second = entriesOf(threadOf([...items], running)).at(-1) as WorkEntry;
    expect(second.steps).toBe(first.steps);
  });

  it('is never under way in a stored record', () => {
    const items = [
      prompt('ask', 'Fix it.'),
      command('a', 'ls'),
      command('b', 'pnpm test', { status: 'running' }),
    ];
    expect(read(threadOf(items, running), { live: false })).toEqual(['ask', '[a b]']);
  });
});

describe('a finished turn', () => {
  const turn = [
    prompt('ask', 'Fix it.'),
    answer('first', 'Looking.'),
    command('a', 'ls', { at: 5, until: 9 }),
    command('b', 'pnpm test', { at: 10, until: 700 }),
    answer('end', 'Done.', { at: 710, until: 760 }),
  ];

  it('folds to how long it took and its last answer', () => {
    expect(read(threadOf(turn, finished))).toEqual(['ask', FOLD, 'end']);
    expect(read(threadOf(turn, finished), { live: false })).toEqual(['ask', FOLD, 'end']);
  });

  it('says which answer ends it', () => {
    const ends = (projection: OrchestrationV2ThreadProjection) =>
      entriesOf(projection, { openFolds: new Set([RUN_1]) }).flatMap((entry) =>
        entry.kind === 'item' && entry.endsTurn === true ? [idOf(entry.key)] : [],
      );
    expect(ends(threadOf(turn, finished))).toEqual(['end']);
    // An answer in a turn under way may not be the last.
    expect(ends(threadOf(turn, running))).toEqual([]);
  });

  it('opens in place', () => {
    expect(read(threadOf(turn, finished), { openFolds: new Set([RUN_1]) })).toEqual([
      'ask',
      `${FOLD} (open)`,
      'first',
      '[a b]',
      'end',
    ]);
  });

  it('reads how long it took from its items when its run is not there', () => {
    expect(read(threadOf(turn), { live: false })).toEqual(['ask', FOLD, 'end']);
  });

  it('does not fold when there is nothing to fold', () => {
    const items = [prompt('ask', 'Hi'), answer('end', 'Hello.')];
    expect(read(threadOf(items, finished))).toEqual(['ask', 'end']);
  });

  it('keeps its checkpoint, what it asked, its notices and what still runs', () => {
    const items = [
      prompt('ask', 'Fix it.'),
      question('answered', 'Both'),
      command('a', 'ls'),
      notice('warned', 'Nearly full.'),
      subagent('child', 'Find timers', { status: 'running' }),
      compaction('old'),
      command('b', 'ls'),
      compaction('new'),
      answer('end', 'Done.'),
      command('after', 'git status'),
      checkpoint('kept', ['src/search.ts']),
      checkpoint('empty', []),
    ];
    expect(read(threadOf(items, finished))).toEqual([
      'ask',
      FOLD,
      'answered',
      'warned',
      'live[child] on child',
      'new',
      'end',
      'kept',
    ]);
  });

  it('keeps a step after the answer that failed', () => {
    const items = [...turn, command('after', 'git push', { status: 'failed', exitCode: 1 })];
    expect(read(threadOf(items, finished))).toEqual(['ask', FOLD, 'end', '[after]']);
  });

  it('stays open when it failed', () => {
    const failed = [run(RUN_1, 'failed', { to: 9 })];
    expect(read(threadOf([...turn, failure('broke')], failed))).toContain('[a]');
  });

  it('stays open when it is the latest and was stopped, and says so once another starts', () => {
    const stopped = [...turn.slice(0, 4), stopRequest('stop'), stopResult('stopped')];
    const runs = [run(RUN_1, 'interrupted', { from: 0, to: 125 })];
    expect(read(threadOf(stopped, runs))).toEqual(['ask', 'first', '[a b]', 'stopped']);
    const next = [...stopped, prompt('again', 'Go on.', { run: RUN_2 })];
    expect(read(threadOf(next, [...runs, run(RUN_2, 'running', { ordinal: 2 })]))).toEqual([
      'ask',
      'You stopped after 2m 5s',
      'first',
      'stopped',
      'again',
      'Working',
      'Thinking',
    ]);
  });

  it('says a stop is on its way only until the turn stopped', () => {
    const items = [prompt('ask', 'Fix it.'), command('a', 'ls'), stopRequest('stop')];
    expect(read(threadOf(items, running))).toContain('stop');
    expect(read(threadOf(items, [run(RUN_1, 'interrupted', { to: 9 })]))).not.toContain('stop');
  });

  it('folds what came after a steer on its own', () => {
    const items = [
      prompt('ask', 'Fix it.'),
      command('a', 'ls', { at: 5 }),
      prompt('steer', 'And the docs.', { steer: true, at: 100 }),
      command('b', 'ls', { at: 120, until: 130 }),
      answer('end', 'Done.', { at: 150, until: 165 }),
    ];
    expect(read(threadOf(items, finished))).toEqual([
      'ask',
      FOLD,
      'steer',
      'Continued for 1m 5s',
      'end',
    ]);
  });

  it('folds an attempt another took the place of', () => {
    const items = [
      prompt('ask', 'Fix it.'),
      under('root-1', command('old', 'ls')),
      under('root-1', answer('half', 'I was')),
      under('root-2', command('new', 'ls', { status: 'running' })),
    ];
    const attempts = [attempt('one', 'root-1', 'superseded'), attempt('two', 'root-2', 'running')];
    const thread = threadOf(items, running, attempts);
    expect(read(thread)).toEqual(['ask', 'Working', 'Superseded attempt', 'live[new] on new']);
    expect(read(thread, { openFolds: new Set(['attempt:one']) })).toEqual([
      'ask',
      'Working',
      'Superseded attempt (open)',
      '[old]',
      'half',
      'live[new] on new',
    ]);
  });
});

describe('which steps are drawn', () => {
  const items = [
    prompt('ask', 'Fix it.'),
    thought('why', 'A thought.'),
    command('ok', 'ls'),
    command('bad', 'pnpm test', { status: 'failed', exitCode: 1 }),
    notice('warned', 'Nearly full.'),
    answer('end', 'Done.'),
  ];
  const thread = threadOf(items, [run(RUN_1, 'completed', { to: 60 })]);
  const open = { openFolds: new Set<string>([RUN_1]) };

  it('is every step, the failed ones, none, or the answers alone', () => {
    expect(read(thread, { ...open, visibility: 'showAll' })).toContain('[why ok bad]');
    expect(read(thread, { ...open, visibility: 'hideSuccessful' })).toContain('[why bad]');
    expect(read(thread, { ...open, visibility: 'hideAll' })).toContain('[why]');
    expect(read(thread, { visibility: 'zen' })).toEqual(['ask', 'warned', 'end']);
  });

  it.each(['showAll', 'hideSuccessful', 'hideAll', 'zen'] as const)(
    'never hides what is not a step of its own: %s',
    (visibility) => {
      const link = tool('link', 'mcp__t3-code__consola_sandbox_link', { port: 3000 });
      const cards = threadOf(
        [
          prompt('ask', 'Fix it.'),
          command('ok', 'ls'),
          MCP_APP_TOOL,
          link,
          question('asks', null),
          approval('may-i', 'waiting'),
          failure('broke', { status: 'completed' }),
          notice('warned', 'Nearly full.'),
          notice('sign-in', 'Sign in.', { server: 'notion' }),
        ],
        [run(RUN_1, 'waiting')],
      );
      const drawn = read(cards, { visibility, drawsApps: true, drawsSandboxLinks: true });
      expect(drawn).toEqual(
        expect.arrayContaining([
          'ask',
          'dynamic-tool-app',
          'link',
          'asks',
          'may-i',
          'broke',
          'warned',
          'sign-in',
        ]),
      );
      expect(drawn.includes('[ok]')).toBe(visibility === 'showAll');
      // With no view of its own, a tool is a step like any other.
      const plain = read(cards, { visibility });
      expect(plain.some((each) => each.includes('link'))).toBe(visibility === 'showAll');
    },
  );

  it('says the latest words in place of the answer under way, in zen', () => {
    const under_way = [
      prompt('ask', 'Fix it.'),
      answer('said', 'Looking at the timer. It waits.'),
      command('a', 'ls', { status: 'running' }),
    ];
    expect(read(threadOf(under_way, running), { visibility: 'zen' })).toEqual([
      'ask',
      'Working',
      'Looking at the timer.',
    ]);
  });
});

describe('images', () => {
  it('are those the steps opened, once each, with a place held for one still opened', () => {
    const items = [
      readImage('one', '/tmp/shots/dark.png'),
      readImage('again', '/tmp/shots/dark.png'),
      readImage('two', '/tmp/shots/light.png', { status: 'running' }),
      readFile('code', 'src/search.ts'),
    ];
    const [entry] = readOpen(threadOf(items));
    expect(entry?.kind === 'work' && entry.images).toMatchObject([
      { name: 'dark.png', pending: false, image: { kind: 'viewed' } },
      { name: 'light.png', pending: true },
    ]);
  });

  it('are those a tool returned, where its result is there', () => {
    const shot = tool(
      'shot',
      'screenshot',
      {},
      {
        output: [
          { type: 'text', text: 'ok' },
          { type: 'image', mimeType: 'image/png' },
        ],
      },
    );
    const [entry] = readOpen(threadOf([shot]));
    expect(entry?.kind === 'work' && entry.images).toMatchObject([
      { name: 'Image 1', image: { kind: 'output', index: 0 } },
    ]);
  });
});

/** A long thread: `turns` turns of `steps` steps, the last of them under way. */
function longThread(turns: number, steps: number): OrchestrationV2ThreadProjection {
  const items: OrchestrationV2TurnItem[] = [];
  const runs = [];
  for (let turn = 0; turn < turns; turn += 1) {
    const id = RunId.make(`run-${turn}`);
    const last = turn === turns - 1;
    const from = turn * 100;
    runs.push(
      run(id, last ? 'running' : 'completed', {
        ordinal: turn + 1,
        from,
        to: last ? null : from + 90,
      }),
    );
    items.push(prompt(`ask-${turn}`, 'Fix it.', { run: id, at: from }));
    for (let step = 0; step < steps; step += 1) {
      const place = { run: id, at: from + (step % 90) };
      items.push(
        step % 10 === 9
          ? answer(`words-${turn}-${step}`, 'So far.', place)
          : command(`step-${turn}-${step}`, 'ls', place),
      );
    }
    items.push(answer(`end-${turn}`, 'Done.', { run: id, at: from + 90, streaming: last }));
  }
  return threadOf(items, runs);
}

/** `thread` with its last item's text `more` longer, as a host streams it. */
function streamed(thread: OrchestrationV2ThreadProjection): OrchestrationV2ThreadProjection {
  const rows = thread.visibleTurnItems;
  const last = rows.at(-1);
  if (last?.item.type !== 'assistant_message') throw new Error('The last item streams no text');
  const item = { ...last.item, text: `${last.item.text} more` };
  return { ...thread, visibleTurnItems: [...rows.slice(0, -1), { ...last, item }] };
}

describe('as a thread changes', () => {
  const readOf = () => {
    const entries = makeTimelineEntries();
    return (
      projection: OrchestrationV2ThreadProjection,
      options: Partial<Omit<TimelineEntriesInput, 'projection' | 'rows'>> = {},
    ) => entries({ projection, rows: timelineRows(projection), live: true, ...options });
  };

  it('keeps every entry but the one a text grew in', () => {
    const again = readOf();
    const thread = longThread(20, 40);
    const openFolds = new Set(['run-3', 'run-7']);
    const first = again(thread, { openFolds });
    const second = again(streamed(thread), { openFolds });
    expect(second).toHaveLength(first.length);
    const changed = second.filter((entry, index) => entry !== first[index]);
    expect(changed.map(said)).toEqual(['end-19']);
  });

  it('is the same list when nothing it draws changed', () => {
    const again = readOf();
    const thread = longThread(3, 10);
    expect(again({ ...thread })).toBe(again(thread));
  });

  it('keeps finished turns as they were drawn, however much the turn under way changes', () => {
    const again = readOf();
    const thread = longThread(60, 90);
    again(thread);
    // What it reads of each item again: one that is kept is not read at all.
    const reads = vi.spyOn(presentation, 'workEntryHiddenByToolCallVisibility');
    const options = { visibility: 'hideSuccessful' as const };
    again(thread, options);
    const whole = reads.mock.calls.length;
    reads.mockClear();
    again(streamed(thread), options);
    const changed = reads.mock.calls.length;
    reads.mockRestore();
    expect(whole).toBeGreaterThan(5000);
    expect(changed).toBeLessThan(100);
  });

  it('draws what it would draw from nothing, whatever changed in between', () => {
    // A thread that grows, stops, fails, is steered and is answered, one change at a time.
    const steps: OrchestrationV2TurnItem[] = [
      prompt('ask', 'Fix it.', { at: 0 }),
      thought('why', 'The timer.', { at: 1 }),
      command('a', 'ls', { at: 2, status: 'running' }),
      approval('may-i', 'waiting', { at: 3 }),
      under('root-1', command('old', 'ls', { at: 4 })),
      prompt('steer', 'And this.', { at: 5, steer: true }),
      under('root-2', command('new', 'ls', { at: 6 })),
      subagent('child', 'Find timers', { at: 7, status: 'running' }),
      answer('end', 'Done.', { at: 8 }),
      prompt('again', 'More.', { run: RUN_2, at: 20 }),
      command('late', 'ls', { at: 21 }),
      command('b', 'ls', { run: RUN_2, at: 22, status: 'failed', exitCode: 1 }),
      notice('one', 'Sign in.', { run: RUN_2, server: 'notion' }),
      notice('two', 'Sign in.', { run: RUN_2, server: 'miro' }),
      answer('end-2', 'There.', { run: RUN_2, at: 30, streaming: true }),
    ];
    const attempts = [
      attempt('one', 'root-1', 'superseded'),
      attempt('two', 'root-2', 'completed'),
    ];
    const again = readOf();
    const check = (
      thread: OrchestrationV2ThreadProjection,
      options: Partial<Omit<TimelineEntriesInput, 'projection' | 'rows'>> = {},
    ) => {
      const fresh = timelineEntries({
        projection: thread,
        rows: timelineRows(thread),
        live: true,
        ...options,
      });
      expect(again(thread, options)).toEqual(fresh);
    };
    for (let count = 0; count <= steps.length; count += 1) {
      const items = steps.slice(0, count);
      const second = count > 9 ? [run(RUN_2, 'running', { ordinal: 2, from: 20 })] : [];
      for (const status of ['running', 'completed', 'interrupted', 'failed'] as const) {
        const ended = status === 'running' ? null : 18;
        check(threadOf(items, [run(RUN_1, status, { from: 0, to: ended }), ...second], attempts));
      }
      const thread = threadOf(
        items,
        [run(RUN_1, 'completed', { from: 0, to: 18 }), ...second],
        attempts,
      );
      for (const visibility of ['hideSuccessful', 'hideAll', 'zen'] as const) {
        check(thread, { visibility });
      }
      check(thread, { openFolds: new Set([RUN_1, 'attempt:one']) });
      check(thread, { live: false });
      const request = runtimeRequestOf('request-may-i', 'resolved');
      check({ ...thread, runtimeRequests: [{ ...request, decision: 'decline' }] });
      check({ ...thread, runtimeRequests: [{ ...request, decision: 'accept' }] });
    }
    // Older turns come in before the ones already drawn.
    check(threadOf([prompt('before', 'Earlier.', { run: null }), ...steps], [], attempts));
  });

  it('thinks on while only an older turn still shows a request', () => {
    const items = [
      prompt('ask', 'Fix it.'),
      approval('old', 'waiting'),
      answer('end', 'Done.'),
      prompt('again', 'More.', { run: RUN_2 }),
    ];
    const runs = [...finished, run(RUN_2, 'running', { ordinal: 2, from: 800 })];
    expect(read(threadOf(items, runs)).at(-1)).toBe('Thinking');
  });
});

describe("the list's shape, which the position markers read", () => {
  it('has each message as an entry of its own, under its row’s key, and a key on every entry', () => {
    const items = [
      prompt('ask', 'Fix it.'),
      command('a', 'ls'),
      prompt('steer', 'And the docs.', { steer: true }),
      command('b', 'ls'),
      notice('sign-1', 'Sign in.', { server: 'notion' }),
      notice('sign-2', 'Sign in.', { server: 'miro' }),
      answer('end', 'Done.'),
      prompt('again', 'More.', { run: RUN_2 }),
      command('c', 'ls', { run: RUN_2, status: 'running' }),
    ];
    const projections = [
      threadOf(items, [...finished, run(RUN_2, 'running', { ordinal: 2 })]),
      threadOf(items),
      projectionOf(Object.values(ITEM_FIXTURES)),
    ];
    for (const projection of projections) {
      const rows = timelineRows(projection);
      for (const live of [true, false]) {
        for (const visibility of ['showAll', 'hideAll', 'zen'] as const) {
          const entries = timelineEntries({ projection, rows, live, visibility });
          const keys = entries.map((entry) => entry.key);
          expect(new Set(keys).size).toBe(keys.length);
          const messages = rows.filter((row) => row.item.type === 'user_message');
          expect(messages.length).toBeGreaterThan(0);
          for (const row of messages) {
            const holders = entries.filter((entry) => entry.key === row.key);
            expect(holders).toEqual([
              { kind: 'item', key: row.key, item: row.item, source: row.source },
            ]);
          }
          for (const entry of entries) {
            if (entry.kind !== 'item') expect('item' in entry).toBe(false);
          }
        }
      }
    }
  });

  it('groups two or more sign-ins of one run that stand together', () => {
    const items = [
      notice('one', 'Sign in.', { server: 'notion' }),
      notice('two', 'Sign in.', { server: 'miro' }),
      notice('other', 'Nearly full.'),
      notice('three', 'Sign in.', { server: 'linear' }),
    ];
    expect(readFlat(threadOf(items))).toEqual(['sign-ins(2)', 'other', 'three']);
    const apart = [items[0], notice('two', 'Sign in.', { server: 'miro', run: RUN_2 })];
    expect(readFlat(threadOf(apart.flatMap((item) => item ?? [])))).toEqual(['one', 'two']);
  });
});
