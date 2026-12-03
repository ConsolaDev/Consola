/**
 * One line of the work log: an icon, a label, and on the right the time (on hover, and with the
 * keyboard on it) and an arrow. A line that opens is a button, whole.
 */
import type { ReactNode } from 'react';

import { ChevronIcon, LogIcon } from './icons.tsx';
import type { LogIconName } from './icons.tsx';
import { clockTime } from './present.ts';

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
  /** When it happened, as an ISO time. */
  readonly time?: string | undefined;
  /** Something is under way: the label shimmers. */
  readonly shimmer?: boolean | undefined;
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
  shimmer = false,
  above,
}: LogLineProps) {
  const clock = time === undefined ? '' : clockTime(time);
  const content = (
    <>
      {above}
      <span className="cui-log-content" data-failed={failed || undefined}>
        <LogIcon name={icon} />
        <span className="cui-log-words">
          <span className={shimmer ? 'cui-log-label cui-log-shimmer' : 'cui-log-label'}>
            {label}
          </span>
          {detail}
        </span>
        <span className="cui-log-end">
          {clock === '' ? null : (
            <time aria-hidden="true" className="cui-log-time" dateTime={time}>
              {clock}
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
      aria-description={clock === '' ? undefined : clock}
      aria-expanded={opened}
      className="cui-log-line"
      onClick={onToggle}
      type="button"
    >
      {content}
    </button>
  );
}
