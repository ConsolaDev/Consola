/**
 * A conversation's worktree setup, as the app hands it to the composer (`worktreeSetup`), and the
 * words the setup card draws (`WorktreeSetupCard.tsx`). A first message that asked for a worktree
 * waits, its run `preparing`, while the host makes the worktree: the host reports the stages as
 * they go (`@consola/conversation/worktrees`' snapshot, which the app follows with
 * `conversation-client`'s `followWorktreeSetup`), and a preparation that failed or was cancelled
 * is read from the thread itself (`worktreeSetupFailure`), so it is still said after the host or
 * the app restarted, when no snapshot is held any more. Pure: no I/O.
 */
import { ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection, RunId } from '@consola/conversation';
import { latestExecutedRun } from '@consola/conversation/orchestrationV2ThreadError';
import { worktreeSetupStageLabel } from '@consola/conversation/worktrees';
import type {
  WorktreeSetupAction,
  WorktreeSetupSnapshot,
  WorktreeSetupStage,
} from '@consola/conversation/worktrees';

/** A preparation that failed or was cancelled before its run started: the run, and why. */
export interface WorktreeSetupFailure {
  readonly runId: RunId;
  /** What the host said, as text. */
  readonly words: string;
}

/** What the app hands the composer about a first message's worktree (`worktreeSetup`). */
export interface ComposerWorktreeSetup {
  /** The stages as the host reports them now, or null: none reported, or none any more. */
  readonly snapshot: WorktreeSetupSnapshot | null;
  /** A preparation that failed or was cancelled, read from the thread (`worktreeSetupFailure`). */
  readonly failed: WorktreeSetupFailure | null;
  /**
   * Sends the card's action to the host: `cancel` the preparation, `retry` a failed one, or work
   * in the `current-checkout` instead. Settles once the host applied it; rejects with the host's
   * words when it did not.
   */
  readonly act: (action: WorktreeSetupAction) => Promise<void>;
}

/** The card's name for a screen reader. */
export const WORKTREE_SETUP_LABEL = 'Worktree setup';
/** What the card's heading says. */
export const SETTING_UP_WORDS = 'Setting up a worktree';
export const SETUP_FAILED_WORDS = 'The worktree could not be set up';
export const SETUP_CANCELLED_WORDS = 'The worktree setup was cancelled';
/** What the card's actions say. */
export const CANCEL_SETUP_WORDS = 'Cancel';
export const RETRY_SETUP_WORDS = 'Retry';
export const WORK_IN_CURRENT_CHECKOUT = 'Work in the current checkout';
/** What a failure says when the host gave no words. */
export const NO_SETUP_REASON_WORDS = 'The host gave no reason.';
/** What the card says the message waits for while it is set up. */
export const SETUP_WAITS_WORDS = 'Your message runs once the worktree is ready.';

/**
 * A preparation of the thread's latest run that failed or was cancelled before that run started:
 * the run failed with a workspace to prepare, never started, and the host's failure item says why
 * (`ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE`, the one item `prepared-run.retry` takes).
 * Null once another run has run past it, or once it is retried (the run prepares again).
 */
export function worktreeSetupFailure(
  projection: Pick<OrchestrationV2ThreadProjection, 'runs' | 'turnItems'> | null,
): WorktreeSetupFailure | null {
  if (projection === null) return null;
  const run = latestExecutedRun(projection.runs);
  if (
    run === null ||
    run.status !== 'failed' ||
    run.startedAt !== null ||
    run.workspacePreparation === undefined
  ) {
    return null;
  }
  for (let index = projection.turnItems.length - 1; index >= 0; index -= 1) {
    const item = projection.turnItems[index];
    if (
      item?.type === 'error' &&
      item.status === 'failed' &&
      item.runId === run.id &&
      item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE
    ) {
      const words = item.failure.message.trim();
      return { runId: run.id, words: words === '' ? NO_SETUP_REASON_WORDS : words };
    }
  }
  return null;
}

/**
 * Which card the composer draws, or none: a failure (from the thread) before anything the host
 * still reports, and a setup under way. A setup that finished is gone: its run starts, and the
 * timeline shows it.
 */
export function worktreeSetupShown(
  setup: Pick<ComposerWorktreeSetup, 'snapshot' | 'failed'> | null,
): 'failed' | 'running' | null {
  if (setup === null) return null;
  if (setup.failed !== null) return 'failed';
  return setup.snapshot?.phase === 'running' ? 'running' : null;
}

/** The card's heading. */
export function worktreeSetupHeading(
  setup: Pick<ComposerWorktreeSetup, 'snapshot' | 'failed'>,
): string {
  if (setup.failed === null) return SETTING_UP_WORDS;
  return setup.snapshot?.phase === 'cancelled' ? SETUP_CANCELLED_WORDS : SETUP_FAILED_WORDS;
}

/** What a screen reader is told as the card comes and changes, never a stage's progress. */
export function worktreeSetupAnnouncement(
  setup: Pick<ComposerWorktreeSetup, 'snapshot' | 'failed'> | null,
): string {
  const shown = worktreeSetupShown(setup);
  if (setup === null || shown === null) return '';
  if (shown === 'running') return `${SETTING_UP_WORDS}. ${SETUP_WAITS_WORDS}`;
  return `${worktreeSetupHeading(setup)}: ${setup.failed?.words ?? NO_SETUP_REASON_WORDS}`;
}

/** The stages the card lists: the host's, but a setup script's, which Consola never runs. */
export function shownStages(snapshot: WorktreeSetupSnapshot | null): readonly WorktreeSetupStage[] {
  return snapshot === null ? [] : snapshot.stages.filter((stage) => stage.id !== 'setup-script');
}

/** A stage's name. */
export const stageLabel = (stage: WorktreeSetupStage): string => worktreeSetupStageLabel(stage.id);

/** What a stage says after its name: how far a checkout is, a skip, or the host's detail. */
export function stageTrailing(stage: WorktreeSetupStage): string | null {
  if (stage.status === 'pending') return null;
  if (stage.id === 'checkout' && stage.status === 'running' && stage.percent !== null) {
    return `${stage.percent}%`;
  }
  if (stage.status === 'skipped') return stage.detail ?? 'skipped';
  return stage.detail;
}

/** A stage's state, said for a screen reader beside its name. */
export function stageStatusWords(stage: WorktreeSetupStage): string {
  switch (stage.status) {
    case 'pending':
      return 'to come';
    case 'running':
      return 'under way';
    case 'done':
      return 'done';
    case 'skipped':
      return 'skipped';
    case 'warning':
      return 'done, with a warning';
    case 'failed':
      return 'failed';
  }
}

/** The worktree's branch and base, as the card says them under its stages. */
export function setupPlaceWords(snapshot: WorktreeSetupSnapshot | null): string | null {
  if (snapshot === null) return null;
  const { branch, baseRef } = snapshot;
  if (branch !== null && baseRef !== null) return `${branch}, from ${baseRef}`;
  if (branch !== null) return branch;
  if (baseRef !== null) return `From ${baseRef}`;
  return null;
}
