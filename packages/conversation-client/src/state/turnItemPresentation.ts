import { ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE } from '@consola/conversation';
import type { OrchestrationV2Run, OrchestrationV2TurnItem } from '@consola/conversation';

import type { ThreadStructureTurnItem } from './models.ts';

export type { ThreadStructureTurnItem };

const WORKSPACE_PREPARATION_INPUT = 'Preparing workspace';

export function turnItemIsWorkspacePreparation(item: OrchestrationV2TurnItem): boolean {
  return (
    (item.type === 'command_execution' && item.input === WORKSPACE_PREPARATION_INPUT) ||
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
