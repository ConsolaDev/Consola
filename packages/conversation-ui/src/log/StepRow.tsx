/** One step of the work log: its line, and what it shows once it is opened. */
import { memo, useId } from 'react';

import { useConversationView } from '../context.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { useDisclosure } from './context.ts';
import { LogLine } from './LogLine.tsx';
import type { LogLineProps } from './LogLine.tsx';
import { stepIcon, stepLabel, stepOpens, stepOutcome, subagentLine } from './present.ts';
import type { StepOutcome } from './present.ts';
import { EditCountsView, StepBody } from './StepBody.tsx';

/** How a step went, in the words after its label: `· exit 1`. */
function Outcome({ outcome }: { readonly outcome: StepOutcome }) {
  return (
    <>
      {outcome.words === null ? null : (
        <span className="cui-log-outcome" data-failed={outcome.failed || undefined}>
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

/** What a step's own line says. */
export function stepLine(
  step: WorkStep,
  { shown, workspaceRoot }: { readonly shown: boolean; readonly workspaceRoot: string | undefined },
): LogLineProps {
  const outcome = stepOutcome(step);
  const doing = shown ? null : subagentLine(step);
  return {
    detail: (
      <>
        {doing === null ? null : <span className="cui-log-outcome">· {doing}</span>}
        <EditCountsView step={step} />
        <Outcome outcome={outcome} />
      </>
    ),
    failed: outcome.failed,
    icon: stepIcon(step),
    // A thought that is open says itself below.
    label: shown && step.item.type === 'reasoning' ? THOUGHT : stepLabel(step, workspaceRoot),
    opened: shown,
    time: Date.parse(step.entry.createdAt),
  };
}

export interface StepRowProps {
  readonly step: WorkStep;
  /** Its line is drawn with it: not where the line above it is its own. */
  readonly line?: boolean | undefined;
}

function StepRowView({ step, line = true }: StepRowProps) {
  const { workspaceRoot } = useConversationView();
  const [opened, toggle] = useDisclosure(step.key);
  const id = useId();
  const opens = stepOpens(step);
  const shown = opens && opened;
  return (
    <div className="cui-log-step" data-open={shown || undefined} data-step-kind={step.item.type}>
      {line ? (
        <LogLine
          {...stepLine(step, { shown, workspaceRoot })}
          controls={id}
          onToggle={opens ? toggle : undefined}
        />
      ) : null}
      {shown ? (
        <div className="cui-log-body" id={id}>
          <StepBody step={step} />
        </div>
      ) : null}
    </div>
  );
}

/** Drawn again only when its step changes: a step is the same object while its item is. */
export const StepRow = memo(StepRowView);
