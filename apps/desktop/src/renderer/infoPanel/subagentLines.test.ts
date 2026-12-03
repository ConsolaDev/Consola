import { describe, expect, it } from 'vitest';
import { glanceOf, runningNote, sessionWord, SUBAGENT_ROWS } from './subagentLines';

const rows = (count: number, active: readonly number[] = []) =>
  Array.from({ length: count }, (_, id) => ({ id, active: active.includes(id) }));
const ids = (list: ReadonlyArray<{ id: number }>) => list.map((row) => row.id);
const isActive = (row: { active: boolean }) => row.active;

describe('the subagents a glance draws', () => {
  it('is a short list whole', () => {
    const list = rows(SUBAGENT_ROWS, [1]);
    expect(glanceOf(list, isActive)).toBe(list);
  });

  it('is the first few of a long one', () => {
    expect(ids(glanceOf(rows(14), isActive))).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('holds every one at work, wherever it is listed', () => {
    expect(ids(glanceOf(rows(14, [9, 12]), isActive))).toEqual([0, 1, 2, 3, 9, 12]);
  });

  it('holds the latest few beside many at work', () => {
    const working = [2, 3, 4, 5, 6, 7, 8];
    expect(ids(glanceOf(rows(20, working), isActive))).toEqual([0, 1, ...working, 9]);
  });

  it('never hides a single one', () => {
    const list = rows(SUBAGENT_ROWS + 1);
    expect(glanceOf(list, isActive)).toBe(list);
  });
});

describe('what the section says', () => {
  it('counts those that run, and says nothing of none', () => {
    expect(runningNote(0)).toBeUndefined();
    expect(runningNote(2)).toBe('2 running');
  });

  it("says a session's state in a subagent's words", () => {
    expect(sessionWord('working')).toBe('Working');
    expect(sessionWord('needs-attention')).toBe('Waiting');
    expect(sessionWord('ready')).toBe('Idle');
    expect(sessionWord(undefined)).toBe('Idle');
  });
});
