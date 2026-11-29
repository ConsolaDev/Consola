import { RunId } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import {
  assistantMessage,
  FIXTURE_AT,
  FIXTURE_THREAD,
  ITEM_FIXTURES,
  projectionOf,
  userMessage,
} from '../testing/items.ts';
import { timelineRows } from './rows.ts';

describe('timelineRows', () => {
  it('draws nothing before the thread is loaded', () => {
    expect(timelineRows(null)).toEqual([]);
  });

  it("keeps every visible item in the host's order, one row each, every kind included", () => {
    const items = Object.values(ITEM_FIXTURES);
    const rows = timelineRows(projectionOf(items));
    expect(rows.map((row) => row.item.type)).toEqual(items.map((item) => item.type));
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it('leaves out a message still waiting in the queue, until its turn starts', () => {
    const queued = {
      ...userMessage('queued', 1, 'Next, run the benchmark.'),
      inputIntent: 'queued_turn' as const,
      status: 'pending' as const,
    };
    const rows = timelineRows(projectionOf([userMessage('first', 0, 'Fix it.'), queued]));
    expect(rows.map((row) => row.item.id)).toEqual(['first']);
  });

  it('leaves out the items of a rolled-back run', () => {
    const rolledBack = RunId.make('run-rolled-back');
    const projection = projectionOf([
      userMessage('kept', 0, 'Fix it.'),
      { ...assistantMessage('undone', 1, 'Done.'), runId: rolledBack },
    ]);
    const rows = timelineRows({
      ...projection,
      runs: [
        {
          ...({} as (typeof projection.runs)[number]),
          id: rolledBack,
          threadId: FIXTURE_THREAD,
          status: 'rolled_back',
          startedAt: FIXTURE_AT,
        },
      ],
    });
    expect(rows.map((row) => row.item.id)).toEqual(['kept']);
  });

  it('draws an item the host lists twice once', () => {
    const message = userMessage('twice', 0, 'Fix it.');
    expect(timelineRows(projectionOf([message, message]))).toHaveLength(1);
  });
});
