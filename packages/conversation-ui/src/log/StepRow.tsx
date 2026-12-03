/** One step of the work log: its line, and what it shows once it is opened. */
import { memo, useId } from 'react';

import { useConversationView } from '../context.ts';
import { THINKING } from '../timeline/entries.ts';
import { stepRunsSince } from '../timeline/nodes.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { useDisclosure } from './context.ts';
import { LogLine } from './LogLine.tsx';
import type { LogLineProps } from './LogLine.tsx';
import {
  stepIcon,
  stepLabel,
  stepOpens,
  stepOutcome,
  subagentLine,
  waitingWords,
} from './present.ts';
import type { StepDoing, StepOutcome } from './present.ts';
import { EditCountsView, StepBody } from './StepBody.tsx';

/** How a step went, in the words after its label: `· exit 1`. */
function Outcome({ outcome }: { readonly outcome: StepOutcome }) {
  return (
    <>
      {outcome.words === null ? null : (
        <span className="cui-log-outcome" data-failed={outcome.failed || undefined} data-kept="">
          · {outcome.words}
        </span>
      )}
      {outcome.spoken === null ? null : (
        <span className="cui-visually-hidden">, {outcome.spoken}</span>
      )}
    </>
  );
}

/** The label of a thought that is open. */
const THOUGHT = 'Thought';

/** What a step that waits says beside its label. */
export function Waiting({ step }: { readonly step: WorkStep }) {
  return <span className="cui-log-waiting"> {waitingWords(step)}</span>;
}

export interface StepLineOptions {
  readonly shown: boolean;
  readonly workspaceRoot: string | undefined;
  readonly doing: StepDoing | null;
}

/** What a step's own line says. */
export function stepLine(
  step: WorkStep,
  { shown, workspaceRoot, doing }: StepLineOptions,
): LogLineProps {
  const outcome = stepOutcome(step);
  const last = shown ? null : subagentLine(step);
  const thought = step.item.type === 'reasoning';
  return {
    detail: (
      <>
        {doing === 'waiting' ? <Waiting step={step} /> : null}
        {last === null ? null : <span className="cui-log-outcome">· {last}</span>}
        <EditCountsView step={step} />
        <Outcome outcome={outcome} />
      </>
    ),
    failed: outcome.failed,
    icon: stepIcon(step),
    // A thought that is open says itself below.
    label:
      shown && thought
        ? doing === 'running'
          ? THINKING
          : THOUGHT
        : stepLabel(step, workspaceRoot),
    // A thought that still comes says in its own words that it does.
    mark: doing === 'running' && thought ? 'thinking' : (doing ?? undefined),
    opened: shown,
    since: doing === 'running' ? stepRunsSince(step) : null,
    time: Date.parse(step.entry.createdAt),
  };
}

export interface StepRowProps {
  readonly step: WorkStep;
  /** Its line is drawn with it: not where the line above it is its own. */
  readonly line?: boolean | undefined;
  /** What it is doing now. */
  readonly doing?: StepDoing | null | undefined;
}

function StepRowView({ step, line = true, doing = null }: StepRowProps) {
  const { workspaceRoot } = useConversationView();
  const [opened, toggle] = useDisclosure(step.key);
  const id = useId();
  const opens = stepOpens(step);
  const shown = opens && opened;
  return (
    <div className="cui-log-step" data-open={shown || undefined} data-step-kind={step.item.type}>
      {line ? (
        <LogLine
          {...stepLine(step, { shown, workspaceRoot, doing })}
          controls={id}
          onToggle={opens ? toggle : undefined}
        />
      ) : null}
      {shown ? (
        <div className="cui-log-body" id={id}>
          <StepBody doing={doing} step={step} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Drawn again only when its step changes, or what that is doing: a step is the same object while
 * its item, and what the person answered about it, are.
 */
export const StepRow = memo(StepRowView);
