import { describe, expect, it } from 'vite-plus/test';

import { assistantMessage, projectionOf, userMessage } from '../testing/items.ts';
import { markTitle, plainLine, positionBars, positionInView, positionMarks } from './positions.ts';
import { timelineRows } from './rows.ts';

const marksOf = (turns: number) => {
  const items = Array.from({ length: turns }, (_, turn) => [
    userMessage(`user-${turn}`, turn * 2, `Question ${turn}`),
    assistantMessage(`answer-${turn}`, turn * 2 + 1, `Answer ${turn}`, turn === turns - 1),
  ]).flat();
  const rows = timelineRows(projectionOf(items));
  return positionMarks(rows, rows);
};

describe('the position rail’s marks', () => {
  it('are one per message, with its answer, and the running turn', () => {
    const marks = marksOf(3);
    expect(marks.map((mark) => mark.entryIndex)).toEqual([0, 2, 4]);
    expect(marks.map((mark) => mark.answer?.text)).toEqual(['Answer 0', 'Answer 1', 'Answer 2']);
    expect(marks.map((mark) => mark.running)).toEqual([false, false, true]);
    expect(marks.map((mark) => markTitle(mark, undefined, undefined))[1]).toBe('Question 1');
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
