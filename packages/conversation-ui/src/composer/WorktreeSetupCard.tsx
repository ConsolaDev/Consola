/**
 * The worktree a first message waits on, as a card of its own just above the message box, wholly
 * above it so its last stage is never under the box: its heading, the branch and the base, the
 * stages as the host reports them
 * (fetching the base, checking out the files, starting the agent), each with a mark of how it
 * stands, and the person's moves.
 *
 * - **While it is set up**: Cancel, and Work in the current checkout (the host stops making the
 *   worktree and the message runs in the session's own folder).
 * - **After a failure or a cancel** (read from the thread, so it is said after a restart too):
 *   what the host said, Retry, and Work in the current checkout.
 * - **One move at a time.** The pressed button is `aria-disabled` until the host answered (never
 *   `disabled`, which drops the keyboard), and a refusal is said in the host's words under the
 *   card. A button that goes with the keyboard on it hands the keyboard to the box, and so does
 *   the card when it goes.
 * - **Calm.** It takes no keyboard as it comes. It rises in once, as the usage-limit strip does;
 *   the stage under way turns its ring, and with reduced motion asked for nothing moves. A screen
 *   reader is told what it says through the composer's own status region
 *   (`worktreeSetupAnnouncement`), never each stage's progress.
 *
 * It does no I/O: the app hands in the snapshot, the failure and the way to act.
 */
import type { WorktreeSetupAction, WorktreeSetupStage } from '@consola/conversation/worktrees';
import { Button } from '@radix-ui/themes';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import {
  AlertIcon,
  CheckIcon,
  CrossIcon,
  DashIcon,
  RingIcon,
  SpinnerIcon,
  WorktreeIcon,
} from './icons.tsx';
import { unavailable } from './unavailable.ts';
import {
  CANCEL_SETUP_WORDS,
  RETRY_SETUP_WORDS,
  setupPlaceWords,
  shownStages,
  stageLabel,
  stageStatusWords,
  stageTrailing,
  WORK_IN_CURRENT_CHECKOUT,
  WORKTREE_SETUP_LABEL,
  worktreeSetupHeading,
  worktreeSetupShown,
} from './worktreeSetup.ts';
import type { ComposerWorktreeSetup } from './worktreeSetup.ts';

/** Moves the keyboard to the box when `node`'s element goes with the keyboard in it. */
function useGoesToBox(node: { readonly current: HTMLElement | null }, toBox: () => void): void {
  useLayoutEffect(() => {
    const element = node.current;
    return () => {
      if (element?.contains(element.ownerDocument.activeElement) === true) toBox();
    };
  }, [node, toBox]);
}

/** One of the card's moves, which hands the keyboard to the box if it goes while it has it. */
function Move({
  children,
  action,
  pending,
  press,
  toBox,
}: {
  readonly children: ReactNode;
  readonly action: WorktreeSetupAction;
  readonly pending: WorktreeSetupAction | null;
  readonly press: (action: WorktreeSetupAction) => void;
  readonly toBox: () => void;
}) {
  const node = useRef<HTMLSpanElement>(null);
  useGoesToBox(node, toBox);
  return (
    <span className="cui-worktree-setup-move" ref={node}>
      <Button
        {...unavailable(pending !== null)}
        aria-busy={pending === action ? true : undefined}
        className="cui-worktree-setup-choice"
        color="gray"
        data-action={action}
        onClick={() => press(action)}
        size="1"
        type="button"
        variant="ghost"
      >
        {children}
      </Button>
    </span>
  );
}

function StageMark({ status }: { readonly status: WorktreeSetupStage['status'] }) {
  switch (status) {
    case 'pending':
      return <RingIcon />;
    case 'running':
      return <SpinnerIcon />;
    case 'done':
      return <CheckIcon />;
    case 'skipped':
      return <DashIcon />;
    case 'warning':
      return <AlertIcon />;
    case 'failed':
      return <CrossIcon />;
  }
}

/** What a refusal says, in the host's words, else a sentence of the view's own. */
function refusalWords(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : '';
  return message === '' ? 'That did not happen, and no reason was given.' : message;
}

export function WorktreeSetupCard({
  setup,
  onGoneWithFocus,
}: {
  readonly setup: ComposerWorktreeSetup;
  /** Moves the keyboard to the box when the card, or a move, goes with it. Keep it stable. */
  readonly onGoneWithFocus: () => void;
}) {
  const [pending, setPending] = useState<WorktreeSetupAction | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  // A second press before the first has re-rendered must not send twice.
  const inFlight = useRef(false);
  const node = useRef<HTMLElement>(null);
  useGoesToBox(node, onGoneWithFocus);

  const shown = worktreeSetupShown(setup) ?? 'running';
  const stages = shownStages(setup.snapshot);
  const place = setupPlaceWords(setup.snapshot);

  const press = (action: WorktreeSetupAction) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(action);
    setRefusal(null);
    setup.act(action).then(
      () => {
        inFlight.current = false;
        setPending(null);
      },
      (error: unknown) => {
        inFlight.current = false;
        setPending(null);
        setRefusal(refusalWords(error));
      },
    );
  };

  return (
    <section
      aria-label={WORKTREE_SETUP_LABEL}
      className="cui-worktree-setup"
      data-phase={shown}
      ref={node}
    >
      <div className="cui-worktree-setup-row">
        <span className="cui-worktree-setup-mark">
          {shown === 'running' ? <WorktreeIcon /> : <CrossIcon />}
        </span>
        <p className="cui-worktree-setup-text">
          <strong className="cui-worktree-setup-title">{worktreeSetupHeading(setup)}</strong>
          {place === null ? null : <span className="cui-worktree-setup-place">{place}</span>}
        </p>
        <div className="cui-worktree-setup-moves">
          {shown === 'running' ? (
            <Move
              action="cancel"
              key="cancel"
              pending={pending}
              press={press}
              toBox={onGoneWithFocus}
            >
              {CANCEL_SETUP_WORDS}
            </Move>
          ) : (
            <Move
              action="retry"
              key="retry"
              pending={pending}
              press={press}
              toBox={onGoneWithFocus}
            >
              {RETRY_SETUP_WORDS}
            </Move>
          )}
          <Move
            action="current-checkout"
            key="current-checkout"
            pending={pending}
            press={press}
            toBox={onGoneWithFocus}
          >
            {WORK_IN_CURRENT_CHECKOUT}
          </Move>
        </div>
      </div>
      {stages.length === 0 ? null : (
        <ol className="cui-worktree-setup-stages">
          {stages.map((stage) => {
            const trailing = stageTrailing(stage);
            return (
              <li
                className="cui-worktree-setup-stage"
                data-stage={stage.id}
                data-status={stage.status}
                key={stage.id}
              >
                <span className="cui-worktree-setup-stage-mark">
                  <StageMark status={stage.status} />
                </span>
                <span className="cui-worktree-setup-stage-name">{stageLabel(stage)}</span>
                <span className="cui-visually-hidden">{`, ${stageStatusWords(stage)}`}</span>
                {trailing === null ? null : (
                  <span className="cui-worktree-setup-stage-detail">{trailing}</span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {setup.failed === null ? null : (
        <p className="cui-worktree-setup-reason">{setup.failed.words}</p>
      )}
      {refusal === null ? null : (
        <div className="cui-worktree-setup-refusal" role="alert">
          {refusal}
        </div>
      )}
    </section>
  );
}
