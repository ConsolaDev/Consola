import * as Schema from 'effect/Schema';
import { ThreadId } from '@consola/conversation';

/**
 * A worktree's setup: its stages, phases and snapshot moved to `@consola/conversation/worktrees`,
 * where a conversation's client reads them without the orchestration. They are re-exported here
 * under the same names, beside t3's cancel method's shapes, which stay the orchestration's.
 */
export {
  WORKTREE_SETUP_DETAIL_MAX_LENGTH,
  WORKTREE_SETUP_ERROR_MAX_LENGTH,
  WORKTREE_SETUP_STAGE_ORDER,
  WORKTREE_SETUP_TAIL_LINE_MAX_LENGTH,
  WorktreeSetupPhase,
  WorktreeSetupSnapshot,
  WorktreeSetupStage,
  WorktreeSetupStageId,
  WorktreeSetupStageStatus,
  WorktreeSetupStreamEvent,
  WorktreeSetupSubscribeInput,
  worktreeSetupStageLabel,
} from '@consola/conversation/worktrees';

export const WorktreeSetupCancelInput = Schema.Struct({
  threadId: ThreadId,
});
export type WorktreeSetupCancelInput = typeof WorktreeSetupCancelInput.Type;

export const WorktreeSetupCancelResult = Schema.Struct({
  cancelled: Schema.Boolean,
});
export type WorktreeSetupCancelResult = typeof WorktreeSetupCancelResult.Type;
