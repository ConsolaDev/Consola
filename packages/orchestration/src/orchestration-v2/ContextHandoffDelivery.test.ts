import type {
  OrchestrationV2ContextHandoff,
  OrchestrationV2ProviderThread,
} from '@consola/conversation';
import {
  ContextHandoffId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from '@consola/conversation';
import { OMITTED_HISTORY_NOTE } from '@consola/harness-core/server/handoffBudget';
import { describe, expect, it } from '@effect/vitest';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';

import { deliverContextHandoffs } from './ContextHandoffDelivery.ts';

// No Consola session's MCP server serves t3's thread tools (a conversation's serves Consola's app
// tools alone, an agent run's its dispatch tools), so a handoff's coverage never names one.
const T3_THREAD_TOOL = /t3_thread_/u;

const at = DateTime.makeUnsafe('2026-12-01T00:00:00.000Z');

const providerThread: OrchestrationV2ProviderThread = {
  id: ProviderThreadId.make('provider-thread-1'),
  driver: ProviderDriverKind.make('claudeAgent'),
  providerInstanceId: ProviderInstanceId.make('claudeAgent'),
  providerSessionId: null,
  appThreadId: ThreadId.make('thread-1'),
  ownerNodeId: null,
  nativeThreadRef: null,
  nativeConversationHeadRef: null,
  status: 'idle',
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  pendingBackgroundTasks: [],
  contextUsage: null,
  nativeMetadata: null,
  goal: null,
  createdAt: at,
  updatedAt: at,
};

/** A handoff recorded before its history was kept: only its summary and the runs it covers. */
const summaryOnly = (index: number): OrchestrationV2ContextHandoff => ({
  id: ContextHandoffId.make(`handoff-${index}`),
  threadId: ThreadId.make('thread-1'),
  targetRunId: RunId.make('run-target'),
  fromProviderThreadIds: [],
  toProviderThreadId: providerThread.id,
  coveredRunOrdinals: { from: 1, to: index },
  strategy: 'full_thread_summary',
  status: 'ready',
  summaryMessageId: null,
  summaryText: `Summary ${index}.`,
  createdByProviderInstanceId: null,
  createdAt: at,
  updatedAt: at,
});

const deliver = (handoffs: readonly OrchestrationV2ContextHandoff[], budget = 16_000) =>
  deliverContextHandoffs({
    handoffs,
    providerThread,
    budget,
    alreadyDeliveredItemIds: new Set(),
    persist: () => Effect.void,
  });

describe('deliverContextHandoffs', () => {
  it.effect('covers a handoff with no kept history without naming a tool to read it', () =>
    Effect.gen(function* () {
      const delivery = yield* deliver([summaryOnly(2)]);
      expect(delivery.context).toContain('From thread thread-1, runs 1-2.');
      expect(delivery.context).toContain(OMITTED_HISTORY_NOTE);
      expect(delivery.context).toContain('Summary 2.');
      expect(delivery.context).not.toMatch(T3_THREAD_TOOL);
    }),
  );

  it.effect('says the same when the coverage is too long and is cut short', () =>
    Effect.gen(function* () {
      const delivery = yield* deliver(
        Array.from({ length: 60 }, (_, index) => summaryOnly(index + 1)),
      );
      expect(delivery.context).toContain(
        '60 handoff records; detailed coverage references omitted.',
      );
      expect(delivery.context).toContain(OMITTED_HISTORY_NOTE);
      expect(delivery.context).not.toMatch(T3_THREAD_TOOL);
    }),
  );
});
