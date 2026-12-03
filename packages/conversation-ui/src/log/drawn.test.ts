/**
 * What a closed and an open group draw, line by line, and that nothing above a row the person
 * opened ever changes.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import {
  answer,
  approval,
  command,
  prompt,
  requestOf,
  run,
  RUN_1,
  subagent,
  thought,
  threadOf,
  withRequests,
} from '../testing/turns.ts';
import { timelineEntries } from '../timeline/entries.ts';
import type { WorkEntry } from '../timeline/entries.ts';
import { timelineRows } from '../timeline/rows.ts';
import { drawGroup, HEADING, MORE, partsOf, THINKING_LINE } from './drawn.ts';
import type { DrawnGroup } from './drawn.ts';

const asked = prompt('ask', 'Fix it.');
const done = (id: string, more: object = {}) => command(id, 'ls', { title: id, ...more });
const runs = (id: string) => command(id, 'ls', { title: id, status: 'running' });
const waits = (id: string) => [
  command(id, 'ls', { title: id, status: 'running', native: `toolu_${id}` }),
  approval(`may-${id}`, 'waiting', { native: `toolu_${id}` }),
];
const why = (id: string, more: object = {}) => thought(id, `Thought ${id}. More.`, more);

/** The entry of the last steps of a turn, live unless it is said to be over. */
function entryOf(items: readonly OrchestrationV2TurnItem[], over = false): WorkEntry {
  const requests = items.flatMap((item) =>
    item.type === 'approval_request' ? [requestOf(String(item.id))] : [],
  );
  const thread = withRequests(
    threadOf([asked, ...items, ...(over ? [answer('end', 'Done.')] : [])], [run(RUN_1, 'running')]),
    ...requests,
  );
  const entries = timelineEntries({ projection: thread, rows: timelineRows(thread), live: true });
  const work = entries.findLast((entry) => entry.kind === 'work');
  if (work?.kind !== 'work') throw new Error('No steps are drawn.');
  return work;
}

const idOf = (key: string) => key.slice(key.lastIndexOf('/') + 1);
const NAMES: Readonly<Record<string, string>> = {
  [HEADING]: 'HEADING',
  [MORE]: 'MORE',
  [THINKING_LINE]: 'Thinking',
};
const read = ({ rows }: DrawnGroup) => rows.map((row) => NAMES[row] ?? idOf(row));

/** A group the person presses, and whose steps come, one change at a time. */
function group(items: readonly OrchestrationV2TurnItem[]) {
  let entry = entryOf(items);
  let groupOpen = false;
  let moreOpen = false;
  let focused: string | null = null;
  const open = new Set<string>();
  let drawn: DrawnGroup | undefined;
  const draw = () => {
    drawn = drawGroup(drawn, {
      entry,
      groupOpen,
      moreOpen,
      isOpen: (key) => open.has(key),
      focused,
    });
    return read(drawn);
  };
  const keyOf = (id: string) => {
    const step = entry.steps.find(({ key }) => idOf(key) === id);
    if (step === undefined) throw new Error(`There is no step ${id}`);
    return step.key;
  };
  draw();
  return {
    read: () => draw(),
    press: (id: string) => {
      const key = keyOf(id);
      if (!open.delete(key)) open.add(key);
      return draw();
    },
    heading: () => {
      groupOpen = !groupOpen;
      return draw();
    },
    more: () => {
      moreOpen = !moreOpen;
      return draw();
    },
    focus: (id: string | null) => {
      focused = id === null ? null : keyOf(id);
      return draw();
    },
    comes: (next: readonly OrchestrationV2TurnItem[], over = false) => {
      entry = entryOf(next, over);
      return draw();
    },
    /** The steps the heading sums up. */
    headed: () => (drawn as DrawnGroup).headed.map(({ key }) => idOf(key)),
    /** Its parts in a few words: a box is its rows between braces. */
    parts: () =>
      partsOf(drawn as DrawnGroup).map((part) => {
        switch (part.kind) {
          case 'line':
            return NAMES[part.line];
          case 'step':
            return idOf(part.step.key);
          default:
            return `{${part.steps.map(({ key }) => idOf(key)).join(' ')}}`;
        }
      }),
    /** The boxes' keys, which are the same element as long as they are. */
    boxes: () =>
      partsOf(drawn as DrawnGroup).flatMap((part) => (part.kind === 'box' ? [part.key] : [])),
  };
}

const closed = (...items: OrchestrationV2TurnItem[]) => group(items).read();
const opened = (...items: OrchestrationV2TurnItem[]) => group(items).heading();

describe('a closed group', () => {
  it('is its rows alone, with no finished step or one', () => {
    expect(closed(runs('a'))).toEqual(['a']);
    expect(closed(why('t'), runs('a'))).toEqual(['t', 'a']);
    expect(closed(done('a'), runs('b'))).toEqual(['a', 'b']);
    expect(closed(why('t'), done('a'), runs('b'))).toEqual(['t', 'a', 'b']);
  });

  it('is a heading, the latest thought and what runs or waits, with two finished or more', () => {
    expect(closed(done('a'), done('b'), runs('c'))).toEqual(['HEADING', 'c']);
    expect(closed(done('a'), why('t'), done('b'), runs('c'))).toEqual(['HEADING', 't', 'c']);
    // An older thought is a finished step.
    expect(closed(why('one'), done('a'), why('two'), runs('b'))).toEqual(['HEADING', 'two', 'b']);
    expect(closed(done('a'), done('b'), runs('c'), ...waits('d'))).toEqual(['HEADING', 'c', 'd']);
  });

  it('says that the agent thinks where the next step will stand', () => {
    expect(closed(done('a'))).toEqual(['a', 'Thinking']);
    expect(closed(done('a'), done('b'))).toEqual(['HEADING', 'Thinking']);
    expect(closed(why('t', { status: 'running' }))).toEqual(['t', 'Thinking']);
    expect(closed(done('a'), done('b'), why('t'))).toEqual(['HEADING', 't', 'Thinking']);
  });

  it('is a heading alone once it is over, or its one step', () => {
    expect(read(drawGroup(undefined, now(entryOf([why('t'), done('a')], true))))).toEqual([
      'HEADING',
    ]);
    expect(read(drawGroup(undefined, now(entryOf([done('a')], true))))).toEqual(['a']);
  });

  it('draws the latest four that run, and one line for the others, which opens in place', () => {
    const many = group([done('x'), done('y'), ...['a', 'b', 'c', 'd', 'e', 'f'].map(runs)]);
    expect(many.read()).toEqual(['HEADING', 'MORE', 'c', 'd', 'e', 'f']);
    expect(many.more()).toEqual(['HEADING', 'MORE', 'a', 'b', 'c', 'd', 'e', 'f']);
    expect(many.more()).toEqual(['HEADING', 'MORE', 'c', 'd', 'e', 'f']);
    expect(closed(...['a', 'b', 'c', 'd'].map(runs))).toEqual(['a', 'b', 'c', 'd']);
    // One that waits for the person is never among them.
    expect(closed(...waits('w'), ...['a', 'b', 'c', 'd', 'e'].map(runs))).toEqual([
      'w',
      'MORE',
      'b',
      'c',
      'd',
      'e',
    ]);
  });

  it('is the same for subagents', () => {
    const agents = (...states: ReadonlyArray<'running' | 'completed'>) =>
      closed(...states.map((status, index) => subagent(`s${index}`, `Agent ${index}`, { status })));
    expect(agents('running', 'running')).toEqual(['s0', 's1']);
    expect(agents('completed', 'running')).toEqual(['s0', 's1']);
    expect(agents('completed', 'running', 'completed')).toEqual(['HEADING', 's1']);
  });
});

const now = (entry: WorkEntry) => ({
  entry,
  groupOpen: false,
  moreOpen: false,
  isOpen: () => false,
  focused: null,
});

describe('an open group', () => {
  it('is the heading, then every row in order', () => {
    expect(opened(done('a'), why('t'), done('b'), runs('c'))).toEqual([
      'HEADING',
      'a',
      't',
      'b',
      'c',
    ]);
    expect(opened(done('a'), done('b'))).toEqual(['HEADING', 'a', 'b', 'Thinking']);
    expect(opened(done('x'), done('y'), ...['a', 'b', 'c', 'd', 'e'].map(runs))).toEqual([
      ...['HEADING', 'x', 'y', 'a', 'b', 'c', 'd', 'e'],
    ]);
  });

  it('only inserts the finished rows, and closing takes only those away', () => {
    const steps = group([done('a'), done('b'), runs('c')]);
    expect(steps.read()).toEqual(['HEADING', 'c']);
    expect(steps.heading()).toEqual(['HEADING', 'a', 'b', 'c']);
    expect(steps.heading()).toEqual(['HEADING', 'c']);
  });

  it('keeps the rows as steps end, come, and the group settles', () => {
    const steps = group([done('a'), done('b'), runs('c')]);
    steps.heading();
    expect(steps.comes([done('a'), done('b'), done('c')])).toEqual([
      ...['HEADING', 'a', 'b', 'c', 'Thinking'],
    ]);
    expect(steps.comes([done('a'), done('b'), done('c'), runs('d')])).toEqual([
      ...['HEADING', 'a', 'b', 'c', 'd'],
    ]);
    expect(
      steps.comes(
        ['a', 'b', 'c', 'd'].map((id) => done(id)),
        true,
      ),
    ).toEqual([...['HEADING', 'a', 'b', 'c', 'd']]);
  });
});

describe('the line of what runs', () => {
  /** The place of the running row, or of "Thinking" between two steps, in a whole turn. */
  const places = (...turn: ReadonlyArray<readonly OrchestrationV2TurnItem[]>) => {
    const [first, ...others] = turn;
    const steps = group(first ?? []);
    return [steps.read(), ...others.map((items) => steps.comes(items))].map(
      (rows) => rows.length - 1,
    );
  };

  it('stays where it is from the second step on', () => {
    const turn = [
      [runs('a')],
      [done('a')],
      [done('a'), runs('b')],
      [done('a'), done('b')],
      [done('a'), done('b'), runs('c')],
      [done('a'), done('b'), done('c')],
      [done('a'), done('b'), done('c'), runs('d')],
    ];
    expect(places(...turn)).toEqual([0, 1, 1, 1, 1, 1, 1]);
  });

  it('stays where it is with a thought before each step', () => {
    const turn = [
      [why('1')],
      [why('1'), runs('a')],
      [why('1'), done('a')],
      [why('1'), done('a'), why('2')],
      [why('1'), done('a'), why('2'), runs('b')],
      [why('1'), done('a'), why('2'), done('b')],
      [why('1'), done('a'), why('2'), done('b'), why('3'), runs('c')],
    ];
    expect(places(...turn)).toEqual([1, 1, 2, 2, 2, 2, 2]);
  });
});

describe('a row the person opened', () => {
  it('changes nothing else as it opens', () => {
    const steps = group([done('a'), done('b'), why('t'), runs('c')]);
    const before = steps.read();
    expect(steps.press('c')).toEqual(before);
    expect(steps.press('t')).toEqual(before);
    expect(steps.press('t')).toEqual(before);
    expect(steps.press('c')).toEqual(before);
  });

  it('keeps its place as its step ends, the next start, and the group settles', () => {
    const steps = group([runs('a')]);
    steps.press('a');
    expect(steps.comes([done('a')])).toEqual(['a', 'Thinking']);
    expect(steps.comes([done('a'), runs('b')])).toEqual(['a', 'b']);
    expect(steps.comes([done('a'), done('b')])).toEqual(['a', 'b', 'Thinking']);
    expect(steps.comes([done('a'), done('b'), done('c'), runs('d')])).toEqual([
      ...['a', 'HEADING', 'd'],
    ]);
    // The heading sums up what stands under it.
    expect(steps.headed()).toEqual(['b', 'c']);
    const over = ['a', 'b', 'c', 'd'].map((id) => done(id));
    expect(steps.comes(over, true)).toEqual(['a', 'HEADING']);
    // The heading opens under it.
    expect(steps.heading()).toEqual(['a', 'HEADING', 'b', 'c', 'd']);
    expect(steps.heading()).toEqual(['a', 'HEADING']);
    // Closed, it folds into the heading, which takes its place.
    expect(steps.press('a')).toEqual(['HEADING']);
    expect(steps.headed()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps what stands above it too, so that nothing moves it', () => {
    const steps = group([why('1'), runs('a'), runs('b')]);
    steps.press('b');
    expect(steps.comes([why('1'), done('a'), runs('b')])).toEqual(['1', 'a', 'b']);
    expect(steps.comes([why('1'), done('a'), done('b'), why('2'), runs('c')])).toEqual([
      ...['1', 'a', 'b', '2', 'c'],
    ]);
    const later = [why('1'), done('a'), done('b'), why('2'), done('c'), why('3'), runs('d')];
    expect(steps.comes(later)).toEqual(['1', 'a', 'b', 'HEADING', '3', 'd']);
  });

  it('stays under the heading it was opened under', () => {
    const steps = group([done('a'), done('b'), runs('c')]);
    steps.press('c');
    expect(steps.comes([done('a'), done('b'), done('c'), runs('d')])).toEqual([
      ...['HEADING', 'c', 'd'],
    ]);
    expect(steps.headed()).toEqual(['a', 'b', 'c']);
    expect(steps.comes([done('a'), done('b'), done('c'), done('d'), runs('e')])).toEqual([
      ...['HEADING', 'c', 'e'],
    ]);
    // Opening the heading puts the others in their order, and closing leaves it.
    expect(steps.heading()).toEqual(['HEADING', 'a', 'b', 'c', 'd', 'e']);
    expect(steps.heading()).toEqual(['HEADING', 'c', 'e']);
    // Closed, it folds.
    expect(steps.press('c')).toEqual(['HEADING', 'e']);
  });

  it('opened in an open group, it stays when the group closes', () => {
    const steps = group([done('a'), done('b'), runs('c')]);
    steps.heading();
    expect(steps.press('a')).toEqual(['HEADING', 'a', 'b', 'c']);
    expect(steps.heading()).toEqual(['HEADING', 'a', 'c']);
    expect(steps.heading()).toEqual(['HEADING', 'a', 'b', 'c']);
    expect(steps.press('a')).toEqual(['HEADING', 'a', 'b', 'c']);
  });

  it('closed while its step still runs, it is the same row, and moves nothing', () => {
    const steps = group([done('a'), runs('x'), runs('b')]);
    steps.press('b');
    expect(steps.comes([done('a'), done('x'), runs('b')])).toEqual(['a', 'x', 'b']);
    expect(steps.press('b')).toEqual(['a', 'x', 'b']);
    // What stands above folds with the next change.
    expect(steps.comes([done('a'), done('x'), runs('b'), runs('c')])).toEqual([
      ...['HEADING', 'b', 'c'],
    ]);
  });

  it('folds as it is closed by the keyboard that is on it', () => {
    const steps = group([done('a'), done('b'), runs('c')]);
    steps.focus('c');
    steps.press('c');
    steps.comes([done('a'), done('b'), done('c'), runs('d')]);
    expect(steps.press('c')).toEqual(['HEADING', 'd']);
  });

  it('is kept while the keyboard is on it, though it is closed', () => {
    const steps = group([done('a'), done('b'), runs('c')]);
    steps.focus('c');
    expect(steps.comes([done('a'), done('b'), done('c'), runs('d')])).toEqual([
      ...['HEADING', 'c', 'd'],
    ]);
    steps.focus(null);
    expect(steps.comes([done('a'), done('b'), done('c'), done('d'), runs('e')])).toEqual([
      ...['HEADING', 'e'],
    ]);
  });

  it('is never one the person’s setting hides', () => {
    const steps = group([done('a'), done('b'), runs('c')]);
    steps.press('c');
    expect(steps.comes([why('t'), runs('d')])).toEqual(['t', 'd']);
  });
});

describe('the box of an open heading', () => {
  it('holds the finished rows, and what runs, waits or is thought stands outside it', () => {
    const steps = group([done('a'), done('b'), why('t'), runs('c'), ...waits('d')]);
    expect(steps.parts()).toEqual(['HEADING', 't', 'c', 'd']);
    steps.heading();
    expect(steps.parts()).toEqual(['HEADING', '{a b}', 't', 'c', 'd']);
    const alone = group([done('a'), runs('b')]);
    expect(alone.parts()).toEqual(['a', 'b']);
  });

  it('is the same box closed, with the rows that were opened in it', () => {
    const steps = group([done('a'), done('b'), done('c'), runs('d')]);
    steps.heading();
    const boxes = steps.boxes();
    steps.press('b');
    expect(steps.parts()).toEqual(['HEADING', '{a b c}', 'd']);
    steps.heading();
    expect(steps.parts()).toEqual(['HEADING', '{b}', 'd']);
    expect(steps.boxes()).toEqual(boxes);
    // As a step joins, as the group settles, and open again.
    steps.comes([done('a'), done('b'), done('c'), done('d'), runs('e')]);
    expect(steps.parts()).toEqual(['HEADING', '{b}', 'e']);
    steps.comes(
      ['a', 'b', 'c', 'd', 'e'].map((id) => done(id)),
      true,
    );
    expect(steps.parts()).toEqual(['HEADING', '{b}']);
    steps.heading();
    expect(steps.parts()).toEqual(['HEADING', '{a b c d e}']);
    expect(steps.boxes()).toEqual(boxes);
  });

  it('leaves outside what was open there, until it is closed and the keyboard is elsewhere', () => {
    const steps = group([done('a'), done('b'), runs('c')]);
    steps.press('c');
    steps.comes([done('a'), done('b'), done('c'), runs('d')]);
    expect(steps.parts()).toEqual(['HEADING', 'c', 'd']);
    steps.heading();
    expect(steps.parts()).toEqual(['HEADING', '{a b}', 'c', 'd']);
    steps.focus('c');
    steps.press('c');
    expect(steps.parts()).toEqual(['HEADING', '{a b}', 'c', 'd']);
    steps.focus(null);
    steps.comes([done('a'), done('b'), done('c'), done('d'), runs('e')]);
    expect(steps.parts()).toEqual(['HEADING', '{a b c d}', 'e']);
  });

  it('is two where a thought or a running step stands between, and is joined under no open row', () => {
    const steps = group([done('a'), done('b'), why('t'), done('c'), done('d'), runs('e')]);
    steps.heading();
    expect(steps.parts()).toEqual(['HEADING', '{a b}', 't', '{c d}', 'e']);
    const boxes = steps.boxes();
    steps.press('d');
    // Another thought comes: the first would join the two boxes, and move what is open.
    const next = [done('a'), done('b'), why('t'), done('c'), done('d'), done('e'), why('u')];
    steps.comes(next);
    expect(steps.parts()).toEqual(['HEADING', '{a b}', 't', '{c d e}', 'u', 'Thinking']);
    expect(steps.boxes()).toEqual(boxes);
    steps.press('d');
    steps.comes([...next, runs('f')]);
    expect(steps.parts()).toEqual(['HEADING', '{a b t c d e}', 'u', 'f']);
  });

  it('is the same with more running than a closed group lists', () => {
    const running = ['b', 'c', 'd', 'e', 'f'].map(runs);
    const steps = group([done('x'), done('y'), runs('a'), done('z'), ...running]);
    steps.heading();
    expect(steps.parts()).toEqual(['HEADING', '{x y}', 'a', '{z}', 'b', 'c', 'd', 'e', 'f']);
    const boxes = steps.boxes();
    steps.press('z');
    steps.heading();
    expect(steps.parts()).toEqual(['HEADING', 'MORE', '{z}', 'c', 'd', 'e', 'f']);
    expect(steps.boxes()).toEqual(boxes.slice(1));
  });

  it('takes no row above the heading', () => {
    const steps = group([runs('a')]);
    steps.press('a');
    steps.comes([done('a'), done('b'), done('c'), runs('d')]);
    steps.heading();
    expect(steps.parts()).toEqual(['a', 'HEADING', '{b c}', 'd']);
  });
});
