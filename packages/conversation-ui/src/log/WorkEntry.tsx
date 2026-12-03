/**
 * The steps between two things said, as the timeline draws them: one step, a group behind its
 * summary, or, while the agent is there, the step it is on under the thought it came from. Their
 * images stay under them, whether the group is open or not.
 */
import { summarizeSubagentStatuses } from '@consola/conversation-client/state/subagent-display';
import {
  liveThoughtLine,
  summarizeToolGroup,
} from '@consola/conversation-client/work-log/presentation';
import { useId, useLayoutEffect, useMemo, useRef } from 'react';

import { useConversationView } from '../context.ts';
import { ItemRow } from '../items/parts.tsx';
import { Markdown } from '../markdown/Markdown.tsx';
import { THINKING } from '../timeline/entries.ts';
import type { LiveStep, WorkEntry } from '../timeline/entries.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { useDisclosure, useLog } from './context.ts';
import { LogIcon } from './icons.tsx';
import { StepImages } from './Images.tsx';
import { LogLine } from './LogLine.tsx';
import { groupIcon, stepIcon, stepLabel } from './present.ts';
import { EditCountsView } from './StepBody.tsx';
import { StepRow } from './StepRow.tsx';

/** How near its end, in pixels, a group's box still counts as at its end. */
const AT_END_PX = 4;
/** A group this much taller than its box shows whole: two rows are not worth a scroll. */
const SLACK_PX = 52;

/** The text of a group's summary, and whether a step of it failed. */
function useSummary(entry: WorkEntry): { readonly label: string; readonly failed: boolean } {
  const { steps, subagents } = entry;
  return useMemo(() => {
    if (subagents) return { label: `${steps.length} subagents`, failed: false };
    const { summary, hasFailure } = summarizeToolGroup(steps.map((step) => step.entry));
    return { label: summary, failed: hasFailure };
  }, [steps, subagents]);
}

/**
 * A group's rows in a box of their own, which scrolls past `min(18rem, 50dvh)` plus what its opened
 * rows show. It follows the rows that come while it is at its end.
 */
function GroupRows({ entry }: { readonly entry: WorkEntry }) {
  const { steps, key, live } = entry;
  const { state } = useLog();
  const box = useRef<HTMLUListElement>(null);
  const atEnd = useRef(live !== null);

  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const before = state.scrolled.get(key);
    if (before !== undefined) {
      element.scrollTop = before;
      atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight <= AT_END_PX;
    }
    const fit = () => {
      let opened = 0;
      for (const body of element.querySelectorAll<HTMLElement>('.cui-log-body')) {
        opened += body.offsetHeight;
      }
      element.style.setProperty('--cui-log-opened', `${opened}px`);
      element.style.setProperty('--cui-log-slack', '0px');
      const over = element.scrollHeight - element.clientHeight;
      if (over > 0 && over <= SLACK_PX) element.style.setProperty('--cui-log-slack', `${over}px`);
      if (atEnd.current) element.scrollTop = element.scrollHeight;
    };
    fit();
    const observer = new ResizeObserver(fit);
    for (const row of element.children) observer.observe(row);
    const rows = new MutationObserver(() => {
      for (const row of element.children) observer.observe(row);
      fit();
    });
    rows.observe(element, { childList: true });
    return () => {
      observer.disconnect();
      rows.disconnect();
    };
  }, [state, key]);

  return (
    <ul
      aria-label="Steps"
      className="cui-log-steps"
      onScroll={({ currentTarget }) => {
        const { scrollTop, scrollHeight, clientHeight } = currentTarget;
        atEnd.current = scrollHeight - scrollTop - clientHeight <= AT_END_PX;
        // Left at its end, it opens at its end, however much came since.
        state.scrolled.set(key, atEnd.current ? Number.MAX_SAFE_INTEGER : scrollTop);
      }}
      ref={box}
    >
      {steps.map((step) => (
        <li key={step.key}>
          <StepRow step={step} />
        </li>
      ))}
    </ul>
  );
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

function OpenGroup({ entry }: { readonly entry: WorkEntry }) {
  return entry.steps.every(isThought) ? (
    <Thoughts steps={entry.steps} />
  ) : (
    <GroupRows entry={entry} />
  );
}

/** The thought the agent's step came from, on the line above it. */
function ThoughtLine({ text }: { readonly text: string }) {
  return (
    <span className="cui-log-thought">
      <LogIcon name="brain" />
      <span className="cui-log-thought-words">{text}</span>
    </span>
  );
}

function LiveEntry({ entry, live }: { readonly entry: WorkEntry; readonly live: LiveStep }) {
  const { workspaceRoot } = useConversationView();
  const [opened, toggle] = useDisclosure(entry.key);
  const id = useId();
  const { step, thought } = live;
  const words =
    thought === null || opened || thought.item.type !== 'reasoning'
      ? ''
      : liveThoughtLine(thought.item.text);
  // A thought that is said on the line above is not said twice.
  const thinks = step === null || (words !== '' && step.key === thought?.key);
  return (
    <>
      <LogLine
        above={words === '' ? undefined : <ThoughtLine text={words} />}
        controls={id}
        detail={thinks || step === null ? null : <EditCountsView step={step} />}
        icon={thinks || step === null ? 'brain' : stepIcon(step)}
        label={thinks || step === null ? THINKING : stepLabel(step, workspaceRoot)}
        onToggle={toggle}
        opened={opened}
        shimmer
        time={step === null ? undefined : Date.parse(step.entry.createdAt)}
      />
      {opened ? (
        <div className="cui-log-group" id={id}>
          <OpenGroup entry={entry} />
        </div>
      ) : null}
    </>
  );
}

function GroupEntry({ entry }: { readonly entry: WorkEntry }) {
  const [opened, toggle] = useDisclosure(entry.key);
  const id = useId();
  const { label, failed } = useSummary(entry);
  const [first] = entry.steps;
  return (
    <>
      <LogLine
        controls={id}
        detail={
          <>
            {entry.subagents ? (
              <span className="cui-log-outcome">
                · {summarizeSubagentStatuses(entry.steps.map((step) => step.item.status))}
              </span>
            ) : null}
            {failed ? <span className="cui-visually-hidden">, a step failed</span> : null}
          </>
        }
        icon={entry.subagents ? 'bot' : groupIcon(entry.steps)}
        label={label}
        onToggle={toggle}
        opened={opened}
        shimmer={entry.subagents && entry.live !== null}
        time={first === undefined ? undefined : Date.parse(first.entry.createdAt)}
      />
      {opened ? (
        <div className="cui-log-group" id={id}>
          <OpenGroup entry={entry} />
        </div>
      ) : null}
    </>
  );
}

/** A group's own key, which a lone step opens with, so it stays open once another step joins it. */
function useGroupKeys(key: string): readonly string[] {
  return useMemo(() => [key], [key]);
}

export function WorkEntryView({ entry }: { readonly entry: WorkEntry }) {
  const { steps, live } = entry;
  const groupKeys = useGroupKeys(entry.key);
  const [only] = steps;
  const lone = steps.length === 1 && only !== undefined ? only : null;
  // One step is a row of its own, but for one that failed while the agent goes on.
  const row = lone !== null && live?.step !== null ? lone : null;
  return (
    <ItemRow kind={lone === null ? 'work' : lone.item.type}>
      {row !== null ? (
        <StepRow opensWith={groupKeys} shimmer={live !== null} step={row} />
      ) : live === null || entry.subagents ? (
        <GroupEntry entry={entry} />
      ) : (
        <LiveEntry entry={entry} live={live} />
      )}
      {entry.images.length === 0 ? null : <StepImages images={entry.images} />}
    </ItemRow>
  );
}
