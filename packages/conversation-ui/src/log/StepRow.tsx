/** One step of the work log: its line, and what it shows once it is opened. */
import { memo, useId } from 'react';

import { useConversationView } from '../context.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { useDisclosure } from './context.ts';
import { LogLine } from './LogLine.tsx';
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

const NO_KEYS: readonly string[] = [];

export interface StepRowProps {
  readonly step: WorkStep;
  /** What opens with it: the group it may grow into while its turn runs. */
  readonly opensWith?: readonly string[] | undefined;
  /** It is where the agent is. */
  readonly shimmer?: boolean | undefined;
}

function StepRowView({ step, opensWith = NO_KEYS, shimmer = false }: StepRowProps) {
  const { workspaceRoot } = useConversationView();
  const [opened, toggle] = useDisclosure(step.key, opensWith);
  const id = useId();
  const opens = stepOpens(step);
  const shown = opens && opened;
  const outcome = stepOutcome(step);
  const doing = shown ? null : subagentLine(step);
  return (
    <div className="cui-log-step" data-open={shown || undefined} data-step-kind={step.item.type}>
      <LogLine
        controls={id}
        detail={
          <>
            {doing === null ? null : <span className="cui-log-outcome">· {doing}</span>}
            <EditCountsView step={step} />
            <Outcome outcome={outcome} />
          </>
        }
        failed={outcome.failed}
        icon={stepIcon(step)}
        // A thought that is open says itself below.
        label={shown && step.item.type === 'reasoning' ? THOUGHT : stepLabel(step, workspaceRoot)}
        onToggle={opens ? toggle : undefined}
        opened={shown}
        shimmer={shimmer}
        time={Date.parse(step.entry.createdAt)}
      />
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
