import { RunId, ThreadId, TurnItemId } from '@consola/conversation';
import { assert, describe, it } from '@effect/vitest';

import { handoffCoverage, OMITTED_HISTORY_NOTE, selectHistory } from './handoffBudget.ts';

// No Consola session's MCP server serves t3's thread tools: a conversation's serves Consola's app
// tools alone, an agent run's its dispatch tools. So a handoff never sends the agent to one.
const T3_THREAD_TOOL = /t3_thread_/u;

describe('handoffCoverage', () => {
  it('says omitted items cannot be read back, and names no tool to read them with', () => {
    const coverage = handoffCoverage({
      threadId: 'thread-1',
      coveredRunOrdinals: { from: 1, to: 3 },
      items: [],
    });
    assert.include(coverage, 'Thread: thread-1. Covered app runs: 1-3.');
    assert.include(coverage, OMITTED_HISTORY_NOTE);
    assert.notMatch(coverage, T3_THREAD_TOOL);
  });

  it('keeps the note in the context a budget that leaves items out selects', () => {
    const coverage = handoffCoverage({
      threadId: 'thread-1',
      coveredRunOrdinals: { from: 1, to: 2 },
      items: [],
    });
    const message = (index: number) => ({
      role: 'user' as const,
      text: `message ${index} ${'x'.repeat(2000)}`,
      threadId: ThreadId.make('thread-1'),
      runId: RunId.make(`run-${index}`),
      itemId: TurnItemId.make(`item-${index}`),
      providerThreadId: null,
      status: 'completed',
      kind: 'user_message',
    });
    const selected = selectHistory({
      messages: [message(1), message(2), message(3)],
      coverage,
      budget: 4000,
    });
    assert.isAbove(selected.omittedItems, 0);
    assert.include(selected.context, OMITTED_HISTORY_NOTE);
    assert.notMatch(selected.context, T3_THREAD_TOOL);
  });
});
