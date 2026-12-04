import { describe, expect, it } from 'vite-plus/test';

import { assistantMessage, projectionOf, userMessage } from '../testing/items.ts';
import { answer, command, prompt, run, RUN_1, RUN_2, thought, threadOf } from '../testing/turns.ts';
import { timelineEntries } from './entries.ts';
import type { TimelineEntriesInput } from './entries.ts';
import { markTitle, plainLine, positionBars, positionInView, positionMarks } from './positions.ts';
import { timelineRows } from './rows.ts';

const marksOf = (turns: number) => {
  const items = Array.from({ length: turns }, (_, turn) => [
    userMessage(`user-${turn}`, turn * 2, `Question ${turn}`),
    assistantMessage(`answer-${turn}`, turn * 2 + 1, `Answer ${turn}`, turn === turns - 1),
  ]).flat();
  const rows = timelineRows(projectionOf(items));
  // Each item drawn as an entry of its own.
  return positionMarks(
    rows,
    rows.map(({ key, item }) => ({ key, kind: 'item', item })),
  );
};

const threadMarks = (
  projection: TimelineEntriesInput['projection'],
  options: Partial<TimelineEntriesInput> = {},
) => {
  const rows = timelineRows(projection);
  const entries = timelineEntries({ projection, rows, live: true, ...options });
  return { entries, marks: positionMarks(rows, entries) };
};

describe('the position rail’s marks', () => {
  it('are one per message, with its answer', () => {
    const marks = marksOf(3);
    expect(marks.map((mark) => mark.entryIndex)).toEqual([0, 2, 4]);
    expect(marks.map((mark) => mark.answer?.text)).toEqual(['Answer 0', 'Answer 1', 'Answer 2']);
    expect(marks.map((mark) => markTitle(mark, undefined, undefined))[1]).toBe('Question 1');
  });

  describe('over the work log', () => {
    const turn = (id: string, of: typeof RUN_1) => [
      prompt(`ask-${id}`, `Question ${id}`, { run: of }),
      thought(`why-${id}`, 'The timer.', { run: of }),
      command(`a-${id}`, 'ls', { run: of }),
      command(`b-${id}`, 'pwd', { run: of }),
      answer(`half-${id}`, 'Halfway.', { run: of }),
      command(`c-${id}`, 'cat', { run: of }),
      answer(`end-${id}`, `Answer ${id}`, { run: of }),
    ];
    const over = threadOf(
      [...turn('1', RUN_1), ...turn('2', RUN_2)],
      [run(RUN_1, 'completed', { to: 9 }), run(RUN_2, 'completed', { ordinal: 2, to: 20 })],
    );

    it.each([
      ['folded', {}],
      ['open', { openFolds: new Set([String(RUN_1), String(RUN_2)]) }],
      ['with its steps hidden', { visibility: 'hideAll' }],
      ['as its answers alone', { visibility: 'zen' }],
    ] as const)('are at the message’s own entry, as big as their turn: %s', (_, options) => {
      const { entries, marks } = threadMarks(over, options);
      expect(marks.map(({ size }) => size)).toEqual([6, 6]);
      expect(marks.map((mark) => mark.answer?.text)).toEqual(['Answer 1', 'Answer 2']);
      for (const { entryIndex, key, message } of marks) {
        expect(entries[entryIndex]).toMatchObject({ kind: 'item', key, item: message });
      }
      expect(marks.map(({ running }) => running)).toEqual([false, false]);
    });

    it('run while their turn does, between its steps too, and only where a host runs it', () => {
      const asked = prompt('ask-2', 'Question 2', { run: RUN_2 });
      const step = (status: 'running' | 'completed') =>
        command('live', 'ls', { run: RUN_2, status });
      for (const items of [[asked], [asked, step('running')], [asked, step('completed')]]) {
        const live = threadOf(
          [...turn('1', RUN_1), ...items],
          [run(RUN_1, 'completed', { to: 9 }), run(RUN_2, 'running', { ordinal: 2 })],
        );
        for (const visibility of ['showAll', 'hideSuccessful', 'hideAll', 'zen'] as const) {
          const { marks } = threadMarks(live, { visibility });
          expect(marks.map(({ running }) => running)).toEqual([false, true]);
        }
        const { marks } = threadMarks(live, { live: false });
        expect(marks.map(({ running }) => running)).toEqual([false, false]);
      }
    });

    it('run at the message that steered the turn last', () => {
      const { marks } = threadMarks(
        threadOf(
          [
            prompt('ask', 'Go on'),
            command('a', 'ls'),
            prompt('steer', 'Use pnpm', { steer: true }),
            command('b', 'pwd'),
          ],
          [run(RUN_1, 'running')],
        ),
      );
      expect(marks.map(({ running }) => running)).toEqual([false, true]);
    });
  });

  it.each([
    [2, 8, 2],
    [10, 108, 10],
    [49, 100, 12],
    [1001, 300, 34],
  ])('share bars %i messages on %ipx', (count, height, drawn) => {
    const bars = positionBars(marksOf(count), height);
    expect(bars.length).toBe(drawn);
    let next = 0;
    for (const bar of bars) {
      expect(bar.first).toBe(next);
      next = bar.last + 1;
    }
    expect(next).toBe(count);
  });

  it('say which turns are in view, and which one Previous and Next go from', () => {
    const marks = marksOf(4);
    const laid = Array.from({ length: 8 }, (_, index) => ({
      index,
      start: index * 100,
      end: index * 100 + 100,
    }));
    // Reading answer 1, with message 2 in view: the turns lit are both, and 2 is current.
    expect(positionInView(marks, laid, 350, 480, 25)).toEqual({ from: 1, to: 2, current: 2 });
    // Only answer 1 in view.
    expect(positionInView(marks, laid, 310, 390, 25)).toEqual({ from: 1, to: 1, current: 1 });
    // Just jumped to message 2: the room above it shows answer 1's end, which is not current.
    expect(positionInView(marks, laid, 376, 600, 25).current).toBe(2);
    expect(positionInView(marks, [], 0, 0, 25)).toEqual({ from: 0, to: 0, current: 0 });
  });

  it('preview Markdown as plain words', () => {
    expect(plainLine('## Fix\n- the `search` in [a.ts](/src/a.ts)\n- **now**')).toBe(
      'Fix the search in a.ts now',
    );
  });
});
