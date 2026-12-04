/**
 * A conversation's own worktree, Consola's own: what a host that makes worktrees for its
 * conversations (the desktop's machine host, started with a worktrees folder) and its clients say
 * to each other beside the thread's commands.
 *
 * A conversation's first message may ask for a worktree (`ConversationWorkspaceStart`, sent as
 * `message.dispatch`'s `dispatchMode: { type: 'defer_start', workspaceStrategy }`). Its run then
 * waits, `preparing`, while the host makes the worktree, binds the thread to it and lets the run
 * start there. Two methods carry what is not a command: the preparation's progress as its stages
 * go (`worktrees.subscribeSetup`, a snapshot or none), and the setup card's actions
 * (`worktrees.setupAction`: cancel, retry, or work in the current checkout instead). The host
 * serves both for the session's own thread alone.
 *
 * The setup's shapes (its stages, phases and snapshot) are the orchestration's
 * `WorktreeSetupTracker`'s, which moved here from its `contracts/worktreeSetup.ts` (which
 * re-exports them) so a client reads them without the orchestration. It does no I/O, and loads
 * anywhere.
 */
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Rpc from 'effect/rpc/Rpc';
import * as RpcGroup from 'effect/rpc/RpcGroup';

import { EnvironmentAuthorizationError } from './auth.ts';
import {
  GitRefName,
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from './baseSchemas.ts';
import type { RunId } from './baseSchemas.ts';
import { RpcScopeAuthorization } from './rpc.ts';

export const WORKTREES_WS_METHODS = {
  subscribeSetup: 'worktrees.subscribeSetup',
  setupAction: 'worktrees.setupAction',
} as const;

/** The prefix of every branch Consola makes for a conversation's worktree. */
export const CONSOLA_BRANCH_PREFIX = 'consola/';

/** The run signal the orchestration names its item of a run's workspace preparation by. */
export const WORKSPACE_PREPARATION_SIGNAL = 'workspace-preparation';

/**
 * The id of the item the orchestration keeps on a run while it prepares the run's workspace (a
 * `command_execution` in the orchestration's words, though no command runs): the id allocator's
 * name for that run's signal (harness-core's `runSignalTurnItem`,
 * `turn-item:run:<run>:signal:<signal>`, each part encoded). Every item a harness reports is named
 * `turn-item:provider:…`, and a run's signals are the host's own words, so no agent's item can
 * take this id. A view tells the preparation by it, never by the item's text, which an agent's
 * command could copy.
 */
export const workspacePreparationTurnItemId = (runId: RunId): TurnItemId =>
  TurnItemId.make(
    `turn-item:run:${encodeURIComponent(runId)}:signal:${encodeURIComponent(WORKSPACE_PREPARATION_SIGNAL)}`,
  );

/** Producers clamp free text to these before publishing so encoding never fails. */
export const WORKTREE_SETUP_DETAIL_MAX_LENGTH = 200;
export const WORKTREE_SETUP_TAIL_LINE_MAX_LENGTH = 400;
export const WORKTREE_SETUP_ERROR_MAX_LENGTH = 1000;

export const WorktreeSetupStageId = Schema.Literals([
  'fetch',
  'checkout',
  'submodules',
  'setup-script',
  'agent',
]);
export type WorktreeSetupStageId = typeof WorktreeSetupStageId.Type;

export const WorktreeSetupStageStatus = Schema.Literals([
  'pending',
  'running',
  'done',
  'skipped',
  'warning',
  'failed',
]);
export type WorktreeSetupStageStatus = typeof WorktreeSetupStageStatus.Type;

export const WorktreeSetupStage = Schema.Struct({
  id: WorktreeSetupStageId,
  status: WorktreeSetupStageStatus,
  startedAt: Schema.NullOr(IsoDateTime),
  endedAt: Schema.NullOr(IsoDateTime),
  percent: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
  detail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(WORKTREE_SETUP_DETAIL_MAX_LENGTH))),
  tail: Schema.Array(Schema.String.check(Schema.isMaxLength(WORKTREE_SETUP_TAIL_LINE_MAX_LENGTH))),
});
export type WorktreeSetupStage = typeof WorktreeSetupStage.Type;

export const WorktreeSetupPhase = Schema.Literals(['running', 'done', 'failed', 'cancelled']);
export type WorktreeSetupPhase = typeof WorktreeSetupPhase.Type;

export const WorktreeSetupSnapshot = Schema.Struct({
  threadId: ThreadId,
  phase: WorktreeSetupPhase,
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  branch: Schema.NullOr(GitRefName),
  baseRef: Schema.NullOr(GitRefName),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  setupScript: Schema.NullOr(
    Schema.Struct({
      name: TrimmedNonEmptyString,
      command: TrimmedNonEmptyString,
      terminalId: TrimmedNonEmptyString,
    }),
  ),
  stages: Schema.Array(WorktreeSetupStage),
  error: Schema.NullOr(Schema.String.check(Schema.isMaxLength(WORKTREE_SETUP_ERROR_MAX_LENGTH))),
  sequence: NonNegativeInt,
});
export type WorktreeSetupSnapshot = typeof WorktreeSetupSnapshot.Type;

export const WORKTREE_SETUP_STAGE_ORDER: readonly WorktreeSetupStageId[] = [
  'fetch',
  'checkout',
  'submodules',
  'setup-script',
  'agent',
];

export function worktreeSetupStageLabel(id: WorktreeSetupStageId): string {
  switch (id) {
    case 'fetch':
      return 'Fetch base branch';
    case 'checkout':
      return 'Check out files';
    case 'submodules':
      return 'Init submodules';
    case 'setup-script':
      return 'Run setup script';
    case 'agent':
      return 'Start agent';
  }
}

export const WorktreeSetupSubscribeInput = Schema.Struct({
  threadId: ThreadId,
});
export type WorktreeSetupSubscribeInput = typeof WorktreeSetupSubscribeInput.Type;

/** What the setup's subscription streams: the snapshot now, or none once there is none. */
export const WorktreeSetupStreamEvent = Schema.NullOr(WorktreeSetupSnapshot);
export type WorktreeSetupStreamEvent = typeof WorktreeSetupStreamEvent.Type;

/**
 * The setup card's actions: `cancel` the preparation; `retry` one that failed or was cancelled;
 * `current-checkout`, work in the session's own folder instead (while the worktree is prepared,
 * it cancels and lets the run start in place; after a failure, it retries with no worktree).
 */
export const WorktreeSetupAction = Schema.Literals(['cancel', 'retry', 'current-checkout']);
export type WorktreeSetupAction = typeof WorktreeSetupAction.Type;

export const WorktreeSetupActionInput = Schema.Struct({
  threadId: ThreadId,
  action: WorktreeSetupAction,
});
export type WorktreeSetupActionInput = typeof WorktreeSetupActionInput.Type;

export const WorktreeSetupActionResult = Schema.Struct({
  applied: Schema.Boolean,
  /** Why the action did not apply, in words, when it did not. */
  reason: Schema.optional(Schema.String),
});
export type WorktreeSetupActionResult = typeof WorktreeSetupActionResult.Type;

/**
 * What a conversation's first message may ask for: a new worktree from a base (fetched from origin
 * first, or not), or an existing worktree by its path. A narrowing of the orchestration's
 * `OrchestrationV2ThreadLaunchWorkspaceStrategy`: no `root` (the current checkout is no strategy:
 * the message is sent as any other), no branch (the host names it), no tracked repositories. A
 * struct leaves out a key it does not name as it decodes, so a reader of what a message carries
 * reads it with `readConversationWorkspaceStart`, which refuses such a key instead.
 */
export const ConversationWorkspaceStart = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('worktree'),
    baseRef: GitRefName,
    startFromOrigin: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal('existing_worktree'),
    worktreePath: TrimmedNonEmptyString,
  }),
]);
export type ConversationWorkspaceStart = typeof ConversationWorkspaceStart.Type;

const decodeWorkspaceStart = Schema.decodeUnknownOption(ConversationWorkspaceStart, {
  onExcessProperty: 'error',
});

/**
 * `strategy` (a first message's `dispatchMode.workspaceStrategy`) as a conversation may ask for
 * it, or null when it asks for anything else: the project root, a branch name, tracked
 * repositories, or a shape it does not name. Never cut down to one it may ask for.
 */
export function readConversationWorkspaceStart(
  strategy: unknown,
): ConversationWorkspaceStart | null {
  return Option.getOrNull(decodeWorkspaceStart(strategy));
}

export const WsWorktreeSetupSubscribeRpc = Rpc.make(WORKTREES_WS_METHODS.subscribeSetup, {
  payload: WorktreeSetupSubscribeInput,
  success: WorktreeSetupStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsWorktreeSetupActionRpc = Rpc.make(WORKTREES_WS_METHODS.setupAction, {
  payload: WorktreeSetupActionInput,
  success: WorktreeSetupActionResult,
  error: EnvironmentAuthorizationError,
});

/** The worktrees' two methods, beside the thread's (`WsThreadRpcGroup`). */
export const WorktreesRpcGroup = RpcGroup.make(
  WsWorktreeSetupSubscribeRpc,
  WsWorktreeSetupActionRpc,
).middleware(RpcScopeAuthorization);
