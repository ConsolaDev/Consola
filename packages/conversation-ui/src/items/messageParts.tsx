/**
 * What a message and a plan share: a long text folded, and the line under it with its time and a
 * copy button, shown on hover or with the keyboard in it (always on a touch screen).
 */
import { createContext, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FocusEvent, ReactNode } from 'react';

import { CopyAction } from '../copy/IconAction.tsx';
import { saidAt } from './times.ts';

/**
 * Whether a finished answer draws its line (its copy button and time). The list that draws the
 * rows sets it, so only a turn's last answer has one; without it, every finished answer has.
 */
export const ShowMessageMetaContext = createContext(true);

/** A message this tall is folded (t3's twice eleven lines' height, in pixels). */
export const FOLD_FROM_PX = 352;

/** Content that folds once it is `FOLD_FROM_PX` tall, with a button that opens and folds it. */
export function Folded({
  more,
  less,
  children,
}: {
  readonly more: string;
  readonly less: string;
  readonly children: ReactNode;
}) {
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [unfolded, setUnfolded] = useState(false);

  // Measured before it is drawn, so a long message never shows whole for a moment.
  useLayoutEffect(() => {
    const element = content.current;
    if (element === null) return;
    const measure = () => setTall(element.offsetHeight >= FOLD_FROM_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const folded = tall && !unfolded;
  /** The keyboard going to something the fold hides opens it. */
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (!folded || event.target === event.currentTarget) return;
    const hidden =
      event.target.getBoundingClientRect().bottom >
      event.currentTarget.getBoundingClientRect().bottom;
    if (hidden) setUnfolded(true);
  };
  return (
    <div className="cui-msg-fold">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it acts on nothing; it only sees where the keyboard went */}
      <div className="cui-msg-fold-body" data-folded={folded} id={id} onFocus={onFocus}>
        <div ref={content}>{children}</div>
      </div>
      {tall ? (
        <button
          aria-controls={id}
          aria-expanded={unfolded}
          className="cui-msg-fold-button"
          onClick={() => setUnfolded(!unfolded)}
          type="button"
        >
          {unfolded ? less : more}
        </button>
      ) : null}
    </div>
  );
}

/** When something was said: the time, its day too when it was not today, the date as its tooltip. */
export function MessageTime({ at }: { readonly at: number }) {
  const [drawnAt] = useState(() => Date.now());
  const said = saidAt(at, drawnAt);
  return said === null ? null : (
    <time className="cui-msg-time" dateTime={said.iso} title={said.full}>
      {said.label}
    </time>
  );
}

/** The line under a message: its copy button and its time, in the order given. */
export function MessageMeta({
  at,
  text,
  label,
  end = false,
}: {
  readonly at: number | null;
  /** What the button copies, made when it is pressed; without it, there is no button. */
  readonly text: (() => string) | undefined;
  readonly label: string;
  /** At the right, with the time first: a person's own message. */
  readonly end?: boolean;
}) {
  const copy = text === undefined ? null : <CopyAction label={label} text={text} />;
  const time = at === null ? null : <MessageTime at={at} />;
  return (
    <div className="cui-msg-meta" data-end={end || undefined}>
      {end ? time : copy}
      {end ? copy : time}
    </div>
  );
}
