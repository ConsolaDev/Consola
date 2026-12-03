/**
 * Where the person is in the conversation, in the timeline's left margin: a bar for each message,
 * as long as its turn is big, lit while its turn is in view. Pointing at it swells the bars
 * nearest and previews the message, a press goes there, and Previous and Next above and below it
 * go a turn at a time. It behaves as t3's timeline minimap does; the look is Consola's.
 */
import { useContext, useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent, RefObject } from 'react';

import { ConversationViewContext } from '../context.ts';
import { markTitle, placeOf, plainLine, positionBars } from './positions.ts';
import type { PositionMark } from './positions.ts';

/** How many bars either side of the pointed one swell with it. */
const SWELL_REACH = 3;

function StepButton({
  direction,
  onClick,
  disabled,
}: {
  readonly direction: 'previous' | 'next';
  readonly onClick: () => void;
  readonly disabled: boolean;
}) {
  const label = direction === 'previous' ? 'Previous turn' : 'Next turn';
  return (
    <button
      aria-label={label}
      className="cui-rail-step"
      data-direction={direction}
      disabled={disabled}
      onClick={onClick}
      onMouseDown={(event) => event.preventDefault()}
      title={label}
      type="button"
    >
      <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 16 16" width="16">
        <path
          d={direction === 'previous' ? 'm4 10 4-4 4 4' : 'm4 6 4 4 4-4'}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.5"
        />
      </svg>
    </button>
  );
}

export function PositionRail({
  marks,
  from,
  to,
  current,
  atEnd,
  onJump,
  scroller,
}: {
  readonly marks: readonly PositionMark[];
  /** The first and the last mark in view. */
  readonly from: number;
  readonly to: number;
  /** The mark Previous and Next go from. */
  readonly current: number;
  readonly atEnd: boolean;
  readonly onJump: (mark: PositionMark) => void;
  readonly scroller: RefObject<HTMLElement | null>;
}) {
  const { firstMessageId, hostMessages } = useContext(ConversationViewContext);
  const [active, setActive] = useState<number | null>(null);
  const rail = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const element = rail.current;
    if (element === null) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const end = marks.length - 1;
  const clamp = (index: number) => Math.max(0, Math.min(end, index));
  const shownIndex = active === null ? null : clamp(active);
  const shown = shownIndex === null ? undefined : marks[shownIndex];
  const bars = positionBars(marks, height);
  const activeBar = shownIndex === null ? -1 : bars.findIndex((bar) => bar.last >= shownIndex);
  const title = (mark: PositionMark) => markTitle(mark, firstMessageId, hostMessages);
  const named = shown ?? marks[clamp(current)];
  const label = named === undefined ? '' : title(named);
  const jump = (index: number) => {
    const mark = marks[index];
    if (mark !== undefined) onJump(mark);
  };
  const markAt = (event: MouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return clamp(Math.round(((event.clientY - box.top) / Math.max(1, box.height)) * end));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Escape') {
      if (active === null) return;
      setActive(null);
      event.stopPropagation();
    } else if (event.key === 'Enter' || event.key === ' ') {
      jump(shownIndex ?? current);
    } else {
      const base = shownIndex ?? current;
      const targets: Partial<Record<string, number>> = {
        ArrowUp: base - 1,
        ArrowDown: base + 1,
        Home: 0,
        End: end,
      };
      const target = targets[event.key];
      if (target === undefined) return;
      setActive(clamp(target));
    }
    event.preventDefault();
  };
  const place = shownIndex === null ? 0 : placeOf(shownIndex, marks.length) * 100;

  return (
    <div className="cui-rail-layer">
      <div
        className="cui-rail"
        onWheel={(event) => {
          if (!event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
            scroller.current?.scrollBy({ top: event.deltaY });
          }
        }}
        ref={rail}
        style={{ '--cui-rail-count': marks.length } as CSSProperties}
      >
        <StepButton
          direction="previous"
          disabled={current <= 0}
          onClick={() => jump(current - 1)}
        />
        <button
          aria-label={`Jump to message: ${label}`}
          className="cui-rail-strip"
          onBlur={() => setActive(null)}
          onClick={(event) => jump(markAt(event))}
          onFocus={() => setActive((index) => index ?? current)}
          onKeyDown={onKeyDown}
          // The keyboard stays where it is: in the composer, most often.
          onMouseDown={(event) => event.preventDefault()}
          onMouseLeave={() => setActive(null)}
          // A drag that began elsewhere (text being selected) previews nothing.
          onMouseMove={(event) => {
            if (event.buttons === 0) setActive(markAt(event));
          }}
          type="button"
        >
          {bars.map((bar, index) => {
            const swell =
              activeBar < 0 ? 0 : Math.max(0, 1 - Math.abs(index - activeBar) / (SWELL_REACH + 1));
            return (
              <span
                className="cui-rail-bar"
                data-in-view={bar.last >= from && bar.first <= to ? '' : undefined}
                data-pointed={index === activeBar ? '' : undefined}
                data-running={bar.running ? '' : undefined}
                key={bar.first}
                style={
                  {
                    top: `${placeOf(index, bars.length) * 100}%`,
                    '--cui-bar-length': Math.max(0.3 + 0.3 * bar.weight, swell),
                  } as CSSProperties
                }
              />
            );
          })}
        </button>
        {shown === undefined ? null : (
          <div
            aria-hidden="true"
            className="cui-rail-preview"
            // Opens towards the middle, so it stays within the pane at either end.
            style={{ top: `${place}%`, translate: `0 -${place}%` }}
          >
            <div className="cui-rail-question">{title(shown)}</div>
            {shown.answer === undefined ? null : (
              <div className="cui-rail-answer">{plainLine(shown.answer.text)}</div>
            )}
          </div>
        )}
        <StepButton
          direction="next"
          disabled={atEnd || current >= end}
          onClick={() => jump(current + 1)}
        />
      </div>
    </div>
  );
}
