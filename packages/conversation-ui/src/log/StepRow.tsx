/** One step of the work log: its line, and what it shows once it is opened. */
import { memo, useId } from 'react';

import { useConversationView } from '../context.ts';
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

/** What a step that waits says beside its label. */
function Waiting({ step }: { readonly step: WorkStep }) {
  return <span className="cui-log-waiting"> {waitingWords(step)}</span>;
}

interface StepLineOptions {
  readonly shown: boolean;
  readonly workspaceRoot: string | undefined;
  readonly doing: StepDoing | null;
}

/** What a step's own line says: the same words closed and open. */
function stepLine(step: WorkStep, { shown, workspaceRoot, doing }: StepLineOptions): LogLineProps {
  const outcome = stepOutcome(step);
  const last = subagentLine(step);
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
    label: stepLabel(step, workspaceRoot),
    mark: doing ?? undefined,
    opened: shown,
    since: doing === 'running' ? stepRunsSince(step) : null,
    time: Date.parse(step.entry.createdAt),
  };
}

export interface StepRowProps {
  readonly step: WorkStep;
  /** What it is doing now. */
  readonly doing?: StepDoing | null | undefined;
}

function StepRowView({ step, doing = null }: StepRowProps) {
  const { workspaceRoot } = useConversationView();
  const [opened, toggle] = useDisclosure(step.key);
  const id = useId();
  const opens = stepOpens(step);
  const shown = opens && opened;
  return (
    <div className="cui-log-step" data-open={shown || undefined} data-step-kind={step.item.type}>
      <LogLine
        {...stepLine(step, { shown, workspaceRoot, doing })}
        controls={id}
        onToggle={opens ? toggle : undefined}
      />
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
