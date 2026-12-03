/**
 * One line of the work log: an icon, a label, and on the right the time (on hover, and with the
 * keyboard on it) and an arrow. A line that opens is a button, whole.
 */
import type { ReactNode } from 'react';

import { useSaidAt } from '../items/times.ts';
import { RanFor } from './Elapsed.tsx';
import { ChevronIcon, LogIcon, RunningRing } from './icons.tsx';
import type { LogIconName } from './icons.tsx';

export interface LogLineProps {
  readonly icon: LogIconName;
  readonly label: ReactNode;
  /** After the label: a count, how it went. */
  readonly detail?: ReactNode;
  readonly failed?: boolean | undefined;
  /** Set on a line that opens. */
  readonly opened?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
  /** The id of what it opens, while that is drawn. */
  readonly controls?: string | undefined;
  /** When it happened, in epoch milliseconds. */
  readonly time?: number | undefined;
  /**
   * What it is doing now, drawn in its icon's place: a ring for a step that runs or an agent that
   * thinks, a raised hand for one that waits for the person.
   */
  readonly mark?: 'running' | 'thinking' | 'waiting' | undefined;
  /** Since when, in epoch milliseconds: how long that is shows at the right, in its time's place. */
  readonly since?: number | null | undefined;
  /** A marked line that is still: the rows under it say what runs. */
  readonly still?: boolean | undefined;
  /** A line of its own above this one, in the same button. */
  readonly above?: ReactNode;
}

export function LogLine({
  icon,
  label,
  detail,
  failed = false,
  opened = false,
  onToggle,
  controls,
  time,
  mark,
  since = null,
  still = false,
  above,
}: LogLineProps) {
  const said = useSaidAt(time);
  const active = mark === 'running' || mark === 'thinking';
  const content = (
    <>
      {above}
      <span className="cui-log-content" data-failed={failed || undefined} data-mark={mark}>
        {active ? <RunningRing /> : <LogIcon name={mark === 'waiting' ? 'waiting' : icon} />}
        <span className="cui-log-words">
          {mark === 'running' ? <span className="cui-visually-hidden">Running: </span> : null}
          <span className={active && !still ? 'cui-log-label cui-log-shimmer' : 'cui-log-label'}>
            {label}
          </span>
          {detail}
        </span>
        <span className="cui-log-end">
          {since === null ? null : <RanFor from={since} />}
          {said === null || since !== null ? null : (
            <time aria-hidden="true" className="cui-log-time" dateTime={said.iso} title={said.full}>
              {said.label}
            </time>
          )}
          {onToggle === undefined ? null : <ChevronIcon />}
        </span>
      </span>
    </>
  );
  if (onToggle === undefined) return <div className="cui-log-line">{content}</div>;
  return (
    <button
      aria-controls={opened ? controls : undefined}
      aria-description={said?.label}
      aria-expanded={opened}
      className="cui-log-line"
      onClick={onToggle}
      type="button"
    >
      {content}
    </button>
  );
}
