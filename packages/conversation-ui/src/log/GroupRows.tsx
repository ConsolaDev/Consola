/**
 * The rows of a group, in a box of their own. A long group draws the rows near what its box shows,
 * with the ones the person opened and the one the keyboard is on, so each stays as they left it. A
 * step that stands alone is drawn here too, without a box: once others join it, its row is the same.
 */
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import type { Range } from '@tanstack/react-virtual';
import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';

import type { LiveStep } from '../timeline/entries.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { useLog } from './context.ts';
import { cutEdges } from './cutEdges.ts';
import { stepDoing } from './present.ts';
import { StepRow } from './StepRow.tsx';

/** How near its end, in pixels, a group's box still counts as at its end. */
const AT_END_PX = 4;
/** A group this much taller than its box shows whole: two rows are not worth a scroll. */
const SLACK_PX = 52;
/** A group of more rows than this draws only the rows near what its box shows. */
const DRAWN_WHOLE = 40;
const LINE_PX = 26;
const OVERSCAN_ROWS = 10;

const fromEnd = ({ scrollTop, scrollHeight, clientHeight }: HTMLElement): number =>
  scrollHeight - scrollTop - clientHeight;

export interface GroupRowsProps {
  /** The entry's key. */
  readonly group: string;
  readonly steps: readonly WorkStep[];
  /** Set while the agent is in it: its box opens at its end. */
  readonly live: LiveStep | null;
  /** Its one step's line is the entry's own. */
  readonly lone: boolean;
}

/**
 * Its box scrolls past `min(18rem, 50dvh)` plus what its opened rows show, and follows the rows
 * that come while it is at its end.
 */
export function GroupRows({ group, steps, live, lone }: GroupRowsProps) {
  const { state } = useLog();
  const box = useRef<HTMLUListElement>(null);
  const atEnd = useRef(live !== null);
  /** The row the keyboard is on. */
  const [focused, setFocused] = useState<string | null>(null);
  const windowed = steps.length > DRAWN_WHOLE;

  // oxlint-disable-next-line react/incompatible-library -- the virtualizer's own functions change with every measure, which the React Compiler cannot memoize, so this component stays uncompiled
  const virtualizer = useVirtualizer({
    count: windowed ? steps.length : 0,
    getScrollElement: () => box.current,
    estimateSize: () => LINE_PX,
    overscan: OVERSCAN_ROWS,
    getItemKey: (index) => steps[index]?.key ?? index,
    rangeExtractor: (range: Range) => {
      const near = new Set(defaultRangeExtractor(range));
      for (const [index, { key }] of steps.entries()) {
        if (key === focused || state.isOpen(key)) near.add(index);
      }
      return [...near].sort((one, other) => one - other);
    },
    // Its box is scrolled by an effect too, where React cannot draw at once.
    useFlushSync: false,
  });
  const height: CSSProperties & { readonly '--cui-log-rows'?: string } = windowed
    ? { '--cui-log-rows': `${virtualizer.getTotalSize()}px` }
    : {};

  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const before = state.scrolled.get(group);
    if (before !== undefined) {
      element.scrollTop = before;
      atEnd.current = fromEnd(element) <= AT_END_PX;
    }
  }, [state, group]);

  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || lone) return;
    const fit = () => {
      let opened = 0;
      for (const body of element.querySelectorAll<HTMLElement>('.cui-log-body')) {
        opened += body.offsetHeight;
      }
      element.style.setProperty('--cui-log-opened', `${opened}px`);
      element.style.setProperty('--cui-log-slack', '0px');
      const over = element.scrollHeight - element.clientHeight;
      if (over > 0 && over <= SLACK_PX) element.style.setProperty('--cui-log-slack', `${over}px`);
      if (atEnd.current && fromEnd(element) > 0) {
        element.scrollTop = element.scrollHeight;
        // Told at once, so the rows at its end are drawn with it.
        element.dispatchEvent(new Event('scroll'));
      }
    };
    fit();
    const observer = new ResizeObserver(fit);
    const observe = () => {
      for (const row of element.children) observer.observe(row);
    };
    observe();
    const rows = new MutationObserver(() => {
      observe();
      fit();
    });
    rows.observe(element, { childList: true });
    const unmark = cutEdges(element);
    return () => {
      unmark?.();
      observer.disconnect();
      rows.disconnect();
    };
  }, [lone]);

  const drawn = windowed
    ? virtualizer.getVirtualItems().map(({ index, start }) => ({ index, start }))
    : steps.map((_, index) => ({ index, start: null }));

  return (
    <ul
      aria-label={lone ? undefined : 'Steps'}
      className="cui-log-steps"
      data-lone={lone || undefined}
      data-windowed={windowed || undefined}
      onBlur={() => setFocused(null)}
      onFocus={({ target }) => {
        const row = target.closest<HTMLElement>('li[data-step]');
        setFocused(row?.dataset.step ?? null);
      }}
      onScroll={({ currentTarget }) => {
        if (lone) return;
        atEnd.current = fromEnd(currentTarget) <= AT_END_PX;
        // Left at its end, it opens at its end, however much came since.
        state.scrolled.set(
          group,
          atEnd.current ? Number.MAX_SAFE_INTEGER : currentTarget.scrollTop,
        );
      }}
      ref={box}
      role={lone ? 'none' : undefined}
      style={height}
    >
      {drawn.map(({ index, start }) => {
        const step = steps[index];
        if (step === undefined) return null;
        return (
          <li
            aria-posinset={start === null ? undefined : index + 1}
            aria-setsize={start === null ? undefined : steps.length}
            data-index={index}
            data-step={step.key}
            key={step.key}
            ref={start === null ? undefined : virtualizer.measureElement}
            role={lone ? 'none' : undefined}
            style={start === null ? undefined : { transform: `translateY(${start}px)` }}
          >
            <StepRow doing={stepDoing(step, live)} line={!lone} step={step} />
          </li>
        );
      })}
    </ul>
  );
}
