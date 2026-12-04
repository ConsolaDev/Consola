import { ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE } from '@consola/conversation';
import type { OrchestrationV2Run, OrchestrationV2TurnItem } from '@consola/conversation';
import { workspacePreparationTurnItemId } from '@consola/conversation/worktrees';

import type { ThreadStructureTurnItem } from './models.ts';

export type { ThreadStructureTurnItem };

/**
 * Whether `item` is the orchestration's own record of a run's workspace preparation: its item of
 * the wait, told by the id only the orchestration gives it (`workspacePreparationTurnItemId`),
 * never by its words, which an agent's command could copy; or a preparation failure a retry
 * cancelled.
 */
export function turnItemIsWorkspacePreparation(item: OrchestrationV2TurnItem): boolean {
  return (
    (item.type === 'command_execution' &&
      item.runId !== null &&
      item.id === workspacePreparationTurnItemId(item.runId)) ||
    (item.type === 'error' &&
      item.status === 'cancelled' &&
      item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE)
  );
}

export function workspacePreparationRetryRunIds(
  runs: ReadonlyArray<Pick<OrchestrationV2Run, 'id' | 'status' | 'workspacePreparation'>>,
  items: readonly ThreadStructureTurnItem[],
): ReadonlySet<OrchestrationV2Run['id']> {
  const failedRuns = new Set(
    runs.flatMap((run) =>
      run.status === 'failed' && run.workspacePreparation !== undefined ? [run.id] : [],
    ),
  );
  const retryable = new Set<OrchestrationV2Run['id']>();
  if (failedRuns.size === 0) return retryable;
  for (const item of items) {
    if (
      item.type === 'error' &&
      item.status === 'failed' &&
      item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE &&
      item.runId !== null &&
      failedRuns.has(item.runId)
    ) {
      retryable.add(item.runId);
    }
  }
  return retryable;
}
