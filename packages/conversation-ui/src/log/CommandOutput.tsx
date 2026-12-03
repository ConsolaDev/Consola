/**
 * A command's output in its opened row: what it printed, in its own colours, following its end
 * while the person is there. Drawn as text in spans, never as HTML.
 */
import {
  TERMINAL_PALETTES,
  terminalOutputSpans,
} from '@consola/conversation-client/shared/terminal-output';
import type { TerminalSpanStyle } from '@consola/conversation-client/shared/terminal-output';
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';

import { useConversationView } from '../context.ts';
import { stepRunsSince } from '../timeline/nodes.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { cutEdges } from './cutEdges.ts';
import { RunningFor } from './Elapsed.tsx';
import type { StepDoing } from './present.ts';
import { readable } from './readable.ts';
import { useCommandOutput } from './reads.ts';
import type { DetailState } from './reads.ts';

/** How near its end, in pixels, the output still counts as followed. */
const FOLLOW_SLACK_PX = 8;

/** What an opened row says when there is nothing kept to show. */
export const NOT_KEPT_WORDS = 'The output was not kept with the conversation.';

/** Reads what could not be read once more. */
export const TRY_AGAIN = 'Try again';

const colour = (light: string | undefined, dark: string | undefined): string | undefined =>
  light === undefined || dark === undefined ? undefined : `light-dark(${light}, ${dark})`;

/**
 * One span's look in both appearances: the page's own picks which one is drawn. A dimmed span is
 * dimmed by its colour, never by its opacity, as far as its words still stand out.
 */
function spanStyle(light: TerminalSpanStyle, dark: TerminalSpanStyle): CSSProperties {
  const { opacity, ...plain } = light;
  const dim = opacity !== undefined;
  const drawn = (style: TerminalSpanStyle, appearance: 'light' | 'dark') =>
    style.color === undefined
      ? undefined
      : readable(style.color, { appearance, background: style.backgroundColor, dim });
  const color =
    colour(drawn(light, 'light'), drawn(dark, 'dark')) ?? (dim ? 'var(--cui-log-dim)' : undefined);
  const backgroundColor = colour(light.backgroundColor, dark.backgroundColor);
  return {
    ...plain,
    ...(color === undefined ? {} : { color }),
    ...(backgroundColor === undefined ? {} : { backgroundColor }),
  };
}

function TerminalText({ text }: { readonly text: string }) {
  const [light, dark] = useMemo(
    () => [
      terminalOutputSpans(text, TERMINAL_PALETTES.light),
      terminalOutputSpans(text, TERMINAL_PALETTES.dark),
    ],
    [text],
  );
  return light.map((span, index) => {
    const other = dark[index]?.style;
    return span.style === null || other === null || other === undefined ? (
      span.text
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: the spans never reorder; each is its place in the text
      <span key={index} style={spanStyle(span.style, other)}>
        {span.text}
      </span>
    );
  });
}

/** What an opened row says of a step that never ended, in a turn that is over. */
const NOT_ENDED_WORDS = 'It has not ended.';

/** What a step that runs says in the place of what it has not printed or answered yet. */
export function RunningLine({
  step,
  prints = false,
}: {
  readonly step: WorkStep;
  /** What it prints is followed as it comes, and it has printed nothing. */
  readonly prints?: boolean | undefined;
}) {
  return (
    <div className="cui-log-note">
      <RunningFor from={stepRunsSince(step)} />
      {prints ? ' No output yet.' : null}
    </div>
  );
}

export interface ReadingLineProps {
  readonly step: WorkStep;
  readonly doing: StepDoing | null;
  readonly reading: DetailState;
  /** What to say when all was read and there is nothing. */
  readonly empty: ReactNode;
}

/** What stands in for text that is not there. A step that waits says so under what it shows. */
export function ReadingLine({ step, doing, reading, empty }: ReadingLineProps) {
  const { itemSource } = useConversationView();
  switch (reading.state) {
    case 'loading':
      return <div className="cui-log-note">Loading…</div>;
    case 'running':
      if (doing === 'waiting') return null;
      if (doing === 'running') {
        return <RunningLine prints={reading.followed === true} step={step} />;
      }
      return (
        <div className="cui-log-note">
          {reading.followed === true
            ? 'Running. No output yet.'
            : itemSource === undefined
              ? NOT_KEPT_WORDS
              : NOT_ENDED_WORDS}
        </div>
      );
    case 'gone':
      return <div className="cui-log-note">This is no longer available.</div>;
    case 'not-kept':
      return <div className="cui-log-note">{NOT_KEPT_WORDS}</div>;
    case 'failed':
      return (
        <div className="cui-log-note" data-tone="danger">
          Could not load this: {reading.reason}{' '}
          <button className="cui-log-retry" onClick={reading.retry} type="button">
            {TRY_AGAIN}
          </button>
        </div>
      );
    default:
      return empty === null ? null : <div className="cui-log-note">{empty}</div>;
  }
}

export interface CommandOutputProps {
  readonly step: WorkStep;
  readonly doing: StepDoing | null;
}

export function CommandOutput({ step, doing }: CommandOutputProps) {
  const { text, truncated, reading } = useCommandOutput(step);
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs after the text grew
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null && following.current) element.scrollTop = element.scrollHeight;
  }, [text]);

  const box = useCallback((element: HTMLDivElement | null) => {
    scroller.current = element;
    return cutEdges(element);
  }, []);

  const line = (empty: string | null) => (
    <ReadingLine doing={doing} empty={empty} reading={reading} step={step} />
  );
  if (text === '') return line('No output.');
  return (
    <>
      <div
        className="cui-log-output"
        onScroll={({ currentTarget }) => {
          const { scrollHeight, scrollTop, clientHeight } = currentTarget;
          following.current = scrollHeight - scrollTop - clientHeight <= FOLLOW_SLACK_PX;
        }}
        ref={box}
      >
        {truncated ? <div className="cui-log-cut">Earlier output is not shown</div> : null}
        <TerminalText text={text} />
        {reading.state === 'running' && doing !== 'waiting' ? (
          <div className="cui-log-cut">Running…</div>
        ) : null}
      </div>
      {/* What came before it failed stays. */}
      {reading.state === 'failed' ? line(null) : null}
    </>
  );
}
