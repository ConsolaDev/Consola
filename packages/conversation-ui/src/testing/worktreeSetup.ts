/**
 * The worktree setup's fixtures: a first message's run waiting on its worktree, one whose
 * preparation failed (the run and the host's failure item, as `prepared-run.fail` leaves them),
 * and the host's snapshot of the stages.
 */
import { ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE } from '@consola/conversation';
import type { OrchestrationV2Run, OrchestrationV2TurnItem } from '@consola/conversation';
import type {
  WorktreeSetupPhase,
  WorktreeSetupSnapshot,
  WorktreeSetupStage,
} from '@consola/conversation/worktrees';

import { RUN_ID, runOf } from './composer.ts';
import { FIXTURE_THREAD, itemBase } from './items.ts';

const AT = '2026-11-28T10:00:00.000Z';

/** The first message's run, waiting on a new worktree from `main`. */
export const preparingRun = (): OrchestrationV2Run => ({
  ...runOf('preparing'),
  startedAt: null,
  workspacePreparation: { type: 'worktree', baseRef: 'main', startFromOrigin: true },
});

/** The same run once its preparation failed, before it started. */
export const failedSetupRun = (): OrchestrationV2Run => {
  const run = preparingRun();
  return { ...run, status: 'failed', completedAt: run.requestedAt };
};

/** The host's failure item for the run's preparation, saying `message`. */
export const setupFailureItem = (
  message: string,
  status: OrchestrationV2TurnItem['status'] = 'failed',
): OrchestrationV2TurnItem => ({
  ...itemBase('workspace-preparation-failure', 2, status),
  runId: RUN_ID,
  title: 'Workspace preparation failed',
  type: 'error',
  failure: {
    class: 'provider_error',
    message,
    code: ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
    retryable: null,
  },
});

/** A stage of the setup, in `status`. */
export const stageOf = (
  id: WorktreeSetupStage['id'],
  status: WorktreeSetupStage['status'],
  more: Partial<WorktreeSetupStage> = {},
): WorktreeSetupStage => ({
  id,
  status,
  startedAt: status === 'pending' ? null : AT,
  endedAt: status === 'done' || status === 'failed' || status === 'skipped' ? AT : null,
  percent: null,
  detail: null,
  tail: [],
  ...more,
});

/** The host's snapshot of the setup, in `phase`, with `stages`. */
export const snapshotOf = (
  phase: WorktreeSetupPhase,
  stages: readonly WorktreeSetupStage[],
  more: Partial<WorktreeSetupSnapshot> = {},
): WorktreeSetupSnapshot => ({
  threadId: FIXTURE_THREAD,
  phase,
  startedAt: AT,
  endedAt: phase === 'running' ? null : AT,
  branch: 'consola/1a2b3c4d',
  baseRef: 'main',
  worktreePath: null,
  setupScript: null,
  stages,
  error: null,
  sequence: 3,
  ...more,
});
