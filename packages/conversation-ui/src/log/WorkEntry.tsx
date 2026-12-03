/**
 * The steps between two things said, as the timeline draws them: a heading for the finished ones
 * and a row for each step it does not sum up (`drawn.ts` says which). Every line is one element of
 * one list, so a press opens what it stands on in place, and nothing is made anew as steps come and
 * end. Their images stay under them, whether the group is open or not.
 */
import { summarizeSubagentStatuses } from '@consola/conversation-client/state/subagent-display';
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

import { useConversationView } from '../context.ts';
import { ItemRow } from '../items/parts.tsx';
import { THINKING } from '../timeline/entries.ts';
import type { LiveStep, WorkEntry } from '../timeline/entries.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { useDisclosure, useLog } from './context.ts';
import {
  drawGroup,
  HEADING,
  MORE,
  othersRunning,
  partsOf,
  THINKING_LINE,
  unseenLast,
} from './drawn.ts';
import type { DrawnGroup } from './drawn.ts';
import { DRAWN_WHOLE, GroupRows } from './GroupRows.tsx';
import { StepImages } from './Images.tsx';
import { LogLine } from './LogLine.tsx';
import type { LogLineProps } from './LogLine.tsx';
import { groupIcon, groupSummary, stepDoing, stepLabel } from './present.ts';
import { StepRow } from './StepRow.tsx';

/** What a heading says of the steps it sums up, the same closed and open. */
function headingLine(steps: readonly WorkStep[], subagents: boolean): LogLineProps {
  const { label, failed, declined } = groupSummary(steps);
  const [first] = steps;
  return {
    detail: subagents ? (
      <span className="cui-log-outcome">
        · {summarizeSubagentStatuses(steps.map((step) => step.item.status))}
      </span>
    ) : (
      <>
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
      </>
    ),
    icon: subagents ? 'bot' : groupIcon(steps),
    label: subagents ? `${steps.length} subagents` : label,
    time: first === undefined ? undefined : Date.parse(first.entry.createdAt),
  };
}

/** The agent thinks: the line that stands where its next step will. */
function ThinkingLine({
  after,
  live,
}: {
  readonly after: WorkStep | null;
  readonly live: LiveStep;
}) {
  const { workspaceRoot } = useConversationView();
  return (
    <LogLine
      detail={
        after === null ? null : (
          <span className="cui-log-outcome">· after {stepLabel(after, workspaceRoot)}</span>
        )
      }
      icon="brain"
      label={THINKING}
      mark="thinking"
      since={live.since}
    />
  );
}

/** What was drawn of a group, kept for as long as its thread is, and drawn again from it. */
function useDrawn(entry: WorkEntry, groupOpen: boolean, moreOpen: boolean): DrawnGroup {
  const { state } = useLog();
  const { key, steps } = entry;
  // Another row opened or closed.
  useSyncExternalStore(state.subscribe, () => state.openOf(steps));
  const drawn = drawGroup(state.drawn.get(key), {
    entry,
    groupOpen,
    moreOpen,
    isOpen: (row) => state.isOpen(row),
    focused: state.focused,
  });
  useLayoutEffect(() => {
    // What nobody opened, in a turn that is over, is drawn the same from nothing.
    if (entry.live === null && !groupOpen && drawn.openRows.size === 0) state.drawn.delete(key);
    else state.drawn.set(key, drawn);
  });
  return drawn;
}

/** The lines of a group that are no step's row. */
const OWN_LINES: ReadonlySet<string> = new Set([HEADING, MORE, THINKING_LINE]);

/** The rows of a list, whose roles say so only when there is more than one. */
const roleOf = (listed: boolean) => (listed ? undefined : 'none');

export function WorkEntryView({ entry }: { readonly entry: WorkEntry }) {
  const { state } = useLog();
  const { key, steps, live, subagents } = entry;
  const [groupOpen, toggleGroup] = useDisclosure(key);
  const [moreOpen, toggleMore] = useDisclosure(`${key}:more`);
  const drawn = useDrawn(entry, groupOpen, moreOpen);
  const { rows, headed } = drawn;
  const parts = partsOf(drawn);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const [only] = steps;
  const lone = steps.length === 1 && only !== undefined ? only : null;
  const drawnSteps = rows.filter((row) => !OWN_LINES.has(row));
  const total = drawnSteps.length;
  const listed = total > 1;
  // A long box draws some of its rows, so each row says its place among all of them.
  const placed = parts.some((part) => part.kind === 'box' && part.steps.length > DRAWN_WHOLE);
  const placeOf = (step: WorkStep | undefined) =>
    step === undefined ? 1 : drawnSteps.indexOf(step.key) + 1;
  const heading = useMemo(() => headingLine(headed, subagents), [headed, subagents]);
  // What its own lines open: the finished steps, and those that run beyond the latest few.
  const folds = new Set(moreOpen ? [...headed, ...othersRunning(entry)] : headed);

  // A row the keyboard was on that folded away hands it to the heading, which now says it.
  useLayoutEffect(() => {
    const { focused } = state;
    if (focused === null || rows.includes(focused)) return;
    if (!steps.some((step) => step.key === focused)) return;
    state.focused = null;
    const { current } = list;
    const at = current?.ownerDocument.activeElement ?? null;
    // Only where nothing else has taken it.
    if (at === null || at === current?.ownerDocument.body) {
      const line = current?.querySelector('[data-line="heading"] > button');
      const next = line ?? current?.querySelector('button');
      if (next instanceof HTMLElement) next.focus({ preventScroll: true });
    }
  }, [state, rows, steps]);

  const onFocus = useCallback(
    ({ target }: { readonly target: EventTarget }) => {
      const row = target instanceof Element ? target.closest<HTMLElement>('li[data-step]') : null;
      state.focused = row?.dataset.step ?? null;
    },
    [state],
  );
  const onBlur = useCallback(() => {
    state.focused = null;
  }, [state]);

  const lineOf = (line: string): ReactNode => {
    switch (line) {
      case HEADING:
        return <LogLine {...heading} controls={id} onToggle={toggleGroup} opened={groupOpen} />;
      case MORE:
        return (
          <LogLine
            controls={id}
            icon="step-running"
            label={`+${othersRunning(entry).length} more running`}
            onToggle={toggleMore}
            opened={moreOpen}
          />
        );
      default:
        return live === null ? null : <ThinkingLine after={unseenLast(drawn)} live={live} />;
    }
  };

  return (
    <ItemRow kind={lone === null ? 'work' : lone.item.type}>
      <ul
        aria-label={listed ? 'Steps' : undefined}
        className="cui-log-rows"
        id={id}
        onBlur={onBlur}
        onFocus={onFocus}
        ref={list}
        role={roleOf(listed)}
      >
        {parts.map((part) => {
          switch (part.kind) {
            case 'line':
              return (
                <li data-line={part.line} key={part.line} role="none">
                  {lineOf(part.line)}
                </li>
              );
            case 'box':
              return (
                <li data-folds="" key={part.key} role="none">
                  <GroupRows
                    closed={!groupOpen}
                    first={placeOf(part.steps[0])}
                    group={`${key}/${part.key}`}
                    live={live}
                    steps={part.steps}
                    total={total}
                  />
                </li>
              );
            default:
              return (
                <li
                  aria-posinset={placed ? placeOf(part.step) : undefined}
                  aria-setsize={placed ? total : undefined}
                  data-folds={folds.has(part.step) ? '' : undefined}
                  data-step={part.step.key}
                  key={part.step.key}
                  role={roleOf(listed)}
                >
                  <StepRow doing={stepDoing(part.step, live)} step={part.step} />
                </li>
              );
          }
        })}
      </ul>
      {entry.images.length === 0 ? null : <StepImages images={entry.images} />}
    </ItemRow>
  );
}
