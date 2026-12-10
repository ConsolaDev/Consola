import { CommandId, IDLE_COMPACTION_TEXT, MessageId } from '@consola/conversation';
import type { OrchestrationV2AppThread, RunId, ThreadId } from '@consola/conversation';
import { resolveIdleCompaction } from '@consola/harness-core';
import * as Context from 'effect/Context';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as FiberMap from 'effect/FiberMap';
import * as Layer from 'effect/Layer';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';

import { resolveProjectProviderInstanceEnabled } from '../contracts/index.ts';
import type { ServerSettings } from '../contracts/index.ts';
import { forkParked } from '../serverActivation.ts';
import * as ServerSettingsService from '../serverSettings.ts';
import { idleCompactionWindow, latestRun } from './IdleCompaction.ts';
import * as Orchestrator from './Orchestrator.ts';
import * as ProjectionStore from './ProjectionStore.ts';

/**
 * t3's idle compaction: when a run completes on a Claude instance set to compact before the cache
 * expires (`resolveIdleCompaction`), waits until shortly before its prompt cache expires
 * (`idleCompactionWindow`) and sends `/compact` as a visible turn. Timers live in memory, so a
 * restart skips compactions that were still waiting.
 */
export class IdleCompactionService extends Context.Service<
  IdleCompactionService,
  { readonly start: () => Effect.Effect<void, never, Scope.Scope> }
>()('@consola/orchestration/orchestration-v2/IdleCompactionService') {}

const compactsBeforeCacheExpires = (settings: ServerSettings, thread: OrchestrationV2AppThread) => {
  const instanceId = thread.providerInstanceId;
  const driver = Object.hasOwn(settings.providerInstances, instanceId)
    ? settings.providerInstances[instanceId]?.driver
    : instanceId;
  return (
    driver === 'claudeAgent' &&
    resolveIdleCompaction(settings, instanceId) === 'beforeCacheExpires' &&
    resolveProjectProviderInstanceEnabled(settings, thread.projectId, instanceId)
  );
};

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettingsService.ServerSettingsService;

  const compactWhenDue = Effect.fn('IdleCompactionService.compactWhenDue')(
    function* (threadId: ThreadId, completedRunId: RunId) {
      let runId = completedRunId;
      while (true) {
        const current = yield* settings.getSettings;
        const thread = yield* projections.findThread(threadId);
        if (thread === null || !compactsBeforeCacheExpires(current, thread)) return;
        const activeProviderThreadIds =
          thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId];
        const records = yield* projections.getThreadRecords(
          threadId,
          [
            'runs',
            'messages',
            'providerThreads',
            'providerTurns',
            'runtimeRequests',
            'turnItems',
            'contextTransfers',
          ],
          {
            messageRunIds: [runId],
            turnItemStatuses: ['pending', 'running', 'waiting'],
            runStatuses: ['preparing', 'starting', 'running', 'rolled_back'],
            includeLatestRun: true,
            providerThreadIds: activeProviderThreadIds,
            providerTurnThreadIds: activeProviderThreadIds,
            latestProviderTurnUsageOnly: true,
            runtimeRequestStatuses: ['pending'],
            contextTransferStatuses: ['pending'],
          },
        );
        const latest = latestRun(records.runs);
        if (latest?.status === 'completed' && latest.id !== runId) {
          runId = latest.id;
          continue;
        }
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const window = idleCompactionWindow(records, nowMs);
        if (window?.runId !== runId) return;
        if (nowMs < window.startMs) {
          yield* Effect.sleep(window.startMs - nowMs);
          continue;
        }
        yield* orchestrator.dispatch({
          type: 'message.dispatch',
          commandId: CommandId.make(`server:idle-compact:${threadId}:${runId}`),
          messageId: MessageId.make(`idle-compact:${threadId}:${runId}`),
          threadId,
          text: IDLE_COMPACTION_TEXT,
          attachments: [],
          createdBy: 'agent',
          creationSource: 'server',
          idleCompaction: 'beforeCacheExpires',
          dispatchMode: { type: 'start_immediately' },
        });
        return;
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) => Effect.logWarning('Idle compaction skipped', { threadId, cause })),
      ),
  );

  const start = Effect.fn('IdleCompactionService.start')(function* () {
    const timers = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === 'run.updated' && event.payload.status === 'completed'
          ? FiberMap.run(timers, event.threadId, compactWhenDue(event.threadId, event.payload.id))
          : Effect.void,
      ),
    );
  });

  return IdleCompactionService.of({ start });
});

export const layer = Layer.effect(IdleCompactionService, make);
