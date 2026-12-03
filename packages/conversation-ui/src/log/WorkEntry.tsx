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
import { stepRunsSince } from '../timeline/nodes.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { useDisclosure } from './context.ts';
import { GroupRows } from './GroupRows.tsx';
import { LogIcon } from './icons.tsx';
import { StepImages } from './Images.tsx';
import { LogLine } from './LogLine.tsx';
import type { LogLineProps } from './LogLine.tsx';
import {
  groupIcon,
  groupSummary,
  openedGroupLine,
  stepDoing,
  stepIcon,
  stepLabel,
  stepOpens,
} from './present.ts';
import type { GroupSummary } from './present.ts';
import { EditCountsView } from './StepBody.tsx';
import { stepLine, Waiting } from './StepRow.tsx';

/** The text of a group's line, and how many of its steps failed. Subagents say how each went. */
function summaryOf({ steps, subagents }: WorkEntry): GroupSummary {
  return subagents
    ? { label: `${steps.length} subagents`, failed: 0, declined: 0 }
    : groupSummary(steps);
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

interface LineOptions {
  readonly opened: boolean;
  readonly workspaceRoot: string | undefined;
}

/** What runs or waits beside the step a line names. */
function Beside({ entry, live }: { readonly entry: WorkEntry; readonly live: LiveStep }) {
  const running = live.running.filter((step) => !isThought(step)).length;
  const waiting = entry.steps.filter((step) => stepDoing(step, live) === 'waiting').length;
  const [runs, waits] = live.doing === 'running' ? [running - 1, waiting] : [running, waiting - 1];
  return (
    <>
      {runs > 0 ? <span className="cui-log-beside"> +{runs} more running</span> : null}
      {waits > 0 ? (
        <span className="cui-log-waiting">
          {live.doing === 'running' ? ` · ${waits} waiting for you` : ` +${waits} more`}
        </span>
      ) : null}
    </>
  );
}

/** The line of a closed group the agent is in: what it is doing, under the thought it came from. */
function liveLine(entry: WorkEntry, live: LiveStep, options: LineOptions): LogLineProps {
  const { step, thought, doing } = live;
  const words =
    thought === null || thought.item.type !== 'reasoning' ? '' : liveThoughtLine(thought.item.text);
  const above = words === '' ? undefined : <ThoughtLine text={words} />;
  if (step === null || doing === 'thinking') {
    const last = entry.steps.at(-1);
    return {
      above,
      detail:
        last === undefined || isThought(last) ? null : (
          <span className="cui-log-outcome">· after {stepLabel(last, options.workspaceRoot)}</span>
        ),
      icon: 'brain',
      label: THINKING,
      mark: 'thinking',
      opened: options.opened,
      since: live.since,
    };
  }
  return {
    above,
    detail: (
      <>
        {doing === 'waiting' ? <Waiting step={step} /> : null}
        <EditCountsView step={step} />
        <Beside entry={entry} live={live} />
      </>
    ),
    icon: stepIcon(step),
    label: stepLabel(step, options.workspaceRoot),
    mark: doing,
    opened: options.opened,
    since: doing === 'running' ? stepRunsSince(step) : null,
    time: Date.parse(step.entry.createdAt),
  };
}

/**
 * The line of an opened group the agent is in: how many steps it holds and what they do. It is
 * still, since its rows say which; while none of them does anything, it says that the agent thinks.
 */
function openedLine({ steps }: WorkEntry, live: LiveStep): LogLineProps {
  const thinks = live.doing === 'thinking' && (live.running.length === 0 || steps.every(isThought));
  return {
    icon: groupIcon(steps),
    label: steps.every(isThought) ? THINKING : openedGroupLine(steps, live),
    mark: thinks ? 'thinking' : undefined,
    opened: true,
    since: thinks ? live.since : null,
    still: true,
  };
}

/** The line of a step that stands alone: its own, or what the agent does after it. */
function loneLine(entry: WorkEntry, step: WorkStep, options: LineOptions): LogLineProps {
  const { live } = entry;
  const { opened, workspaceRoot } = options;
  const own = stepLine(step, { shown: opened, workspaceRoot, doing: stepDoing(step, live) });
  if (live === null || live.doing !== 'thinking') return own;
  if (!opened) return liveLine(entry, live, options);
  // Opened, it says what it opens, and that the agent thinks on.
  return isThought(step)
    ? { ...own, label: THINKING, mark: 'thinking', since: live.since }
    : {
        ...own,
        detail: (
          <>
            {own.detail}
            <span className="cui-log-outcome">· thinking</span>
          </>
        ),
      };
}

/** Since when subagents that run have run: since the first of them that still does. */
const subagentsSince = ({ running }: LiveStep): number | null =>
  running.length === 0 ? null : Math.min(...running.map(stepRunsSince));

/** The line of a group the agent has left, and of subagents: what its steps were. */
function groupLine(
  entry: WorkEntry,
  { label, failed, declined }: GroupSummary,
  opened: boolean,
): LogLineProps {
  const { steps, subagents, live } = entry;
  const [first] = steps;
  // Opened, its rows say which of them run.
  const marked = subagents && live !== null && !opened ? live : null;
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
        {declined === 0 ? null : (
          <span className="cui-log-outcome" data-kept="">
            · {declined} declined
          </span>
        )}
        {marked?.doing === 'waiting' && marked.step !== null ? (
          <Waiting step={marked.step} />
        ) : null}
      </>
    ),
    icon: subagents ? 'bot' : groupIcon(steps),
    label,
    mark: marked === null ? undefined : marked.doing,
    opened,
    since: marked === null ? null : subagentsSince(marked),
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
      ? loneLine(entry, row, { opened, workspaceRoot })
      : inIt !== null
        ? opened
          ? openedLine(entry, inIt)
          : liveLine(entry, inIt, { opened, workspaceRoot })
        : groupLine(entry, summary ?? summaryOf(entry), opened);
  return (
    <ItemRow kind={lone === null ? 'work' : lone.item.type}>
      <LogLine {...line} controls={id} onToggle={opens ? toggle : undefined} />
      {opened ? (
        <div className="cui-log-group" data-lone={row !== null || undefined} id={id}>
          {row === null && steps.every(isThought) ? (
            <Thoughts steps={steps} />
          ) : (
            <GroupRows group={key} live={live} lone={row !== null} steps={steps} />
          )}
        </div>
      ) : null}
      {entry.images.length === 0 ? null : <StepImages images={entry.images} />}
    </ItemRow>
  );
}
