/**
 * The steps between two things said, as the timeline draws them: one step, a group behind its
 * summary, or, while the agent is there, the step it is on under the thought it came from. Their
 * images stay under them, whether the group is open or not.
 */
import { summarizeSubagentStatuses } from '@consola/conversation-client/state/subagent-display';
import { liveThoughtLine } from '@consola/conversation-client/work-log/presentation';
import { useId, useMemo } from 'react';

import { useConversationView } from '../context.ts';
import { ItemRow } from '../items/parts.tsx';
import { Markdown } from '../markdown/Markdown.tsx';
import { THINKING } from '../timeline/entries.ts';
import type { LiveStep, WorkEntry } from '../timeline/entries.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { useDisclosure } from './context.ts';
import { GroupRows } from './GroupRows.tsx';
import { LogIcon } from './icons.tsx';
import { StepImages } from './Images.tsx';
import { LogLine } from './LogLine.tsx';
import type { LogLineProps } from './LogLine.tsx';
import { groupIcon, groupSummary, stepIcon, stepLabel, stepOpens } from './present.ts';
import type { GroupSummary } from './present.ts';
import { EditCountsView } from './StepBody.tsx';
import { stepLine } from './StepRow.tsx';

/** The text of a group's line, and how many of its steps failed. Subagents say how each went. */
function summaryOf({ steps, subagents }: WorkEntry): GroupSummary {
  return subagents ? { label: `${steps.length} subagents`, failed: 0 } : groupSummary(steps);
}

/** The thoughts of a group that holds nothing else, whole. */
function Thoughts({ steps }: { readonly steps: readonly WorkStep[] }) {
  return (
    <div className="cui-log-prose">
      {steps.map(({ key, item }) =>
        item.type === 'reasoning' ? (
          <Markdown className="cui-muted" key={key} text={item.text} />
        ) : null,
      )}
    </div>
  );
}

const isThought = (step: WorkStep): boolean => step.item.type === 'reasoning';

/** The thought the agent's step came from, on the line above it. */
function ThoughtLine({ text }: { readonly text: string }) {
  return (
    <span className="cui-log-thought">
      <LogIcon name="brain" />
      <span className="cui-log-thought-words">{text}</span>
    </span>
  );
}

/** The line of a group the agent is in: the step it is on, under the thought it came from. */
function liveLine(
  live: LiveStep,
  {
    opened,
    workspaceRoot,
  }: { readonly opened: boolean; readonly workspaceRoot: string | undefined },
): LogLineProps {
  const { step, thought } = live;
  const words =
    thought === null || opened || thought.item.type !== 'reasoning'
      ? ''
      : liveThoughtLine(thought.item.text);
  // A thought that is said on the line above is not said twice.
  const thinks = step === null || (words !== '' && step.key === thought?.key);
  return {
    above: words === '' ? undefined : <ThoughtLine text={words} />,
    detail: thinks || step === null ? null : <EditCountsView step={step} />,
    icon: thinks || step === null ? 'brain' : stepIcon(step),
    label: thinks || step === null ? THINKING : stepLabel(step, workspaceRoot),
    opened,
    shimmer: true,
    time: step === null ? undefined : Date.parse(step.entry.createdAt),
  };
}

/** The line of a group the agent has left, and of subagents: what its steps were. */
function groupLine(
  entry: WorkEntry,
  { label, failed }: GroupSummary,
  opened: boolean,
): LogLineProps {
  const { steps, subagents, live } = entry;
  const [first] = steps;
  return {
    detail: (
      <>
        {subagents ? (
          <span className="cui-log-outcome">
            · {summarizeSubagentStatuses(steps.map((step) => step.item.status))}
          </span>
        ) : null}
        {failed === 0 ? null : (
          <span className="cui-log-outcome" data-failed="">
            · {failed} failed
          </span>
        )}
      </>
    ),
    icon: subagents ? 'bot' : groupIcon(steps),
    label,
    opened,
    shimmer: subagents && live !== null,
    time: first === undefined ? undefined : Date.parse(first.entry.createdAt),
  };
}

const NO_KEYS: readonly string[] = [];

/**
 * One line, and under it what it opens. A lone step, a group the agent is in and one it has left
 * are the same two elements, so what the person opened and where the keyboard is outlast the
 * change from one to the next.
 */
export function WorkEntryView({ entry }: { readonly entry: WorkEntry }) {
  const { workspaceRoot } = useConversationView();
  const { key, steps, live, subagents } = entry;
  const [only] = steps;
  const lone = steps.length === 1 && only !== undefined ? only : null;
  // One step is a row of its own, but for one that failed while the agent goes on.
  const row = lone !== null && live?.step !== null ? lone : null;
  // A lone step opens the group it may grow into with it.
  const groupKeys = useMemo(() => (row === null ? NO_KEYS : [key]), [row, key]);
  const [pressed, toggle] = useDisclosure(row === null ? key : row.key, groupKeys);
  const opens = row === null || stepOpens(row);
  const opened = opens && pressed;
  const inIt = row === null && !subagents ? live : null;
  const summary = useMemo(
    () => (row === null && inIt === null ? summaryOf(entry) : null),
    [row, inIt, entry],
  );
  const id = useId();
  const line =
    row !== null
      ? { ...stepLine(row, { shown: opened, workspaceRoot }), shimmer: live !== null }
      : inIt !== null
        ? liveLine(inIt, { opened, workspaceRoot })
        : groupLine(entry, summary ?? summaryOf(entry), opened);
  return (
    <ItemRow kind={lone === null ? 'work' : lone.item.type}>
      <LogLine {...line} controls={id} onToggle={opens ? toggle : undefined} />
      {opened ? (
        <div className="cui-log-group" data-lone={row !== null || undefined} id={id}>
          {row === null && steps.every(isThought) ? (
            <Thoughts steps={steps} />
          ) : (
            <GroupRows group={key} live={live !== null} lone={row !== null} steps={steps} />
          )}
        </div>
      ) : null}
      {entry.images.length === 0 ? null : <StepImages images={entry.images} />}
    </ItemRow>
  );
}
