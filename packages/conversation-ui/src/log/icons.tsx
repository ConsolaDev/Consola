/**
 * The conversation's icons (the work log's lines, messages, code blocks and the lines between them),
 * drawn here rather than taken from an icon library (the package depends on
 * the view libraries alone). Each is decoration beside words that say the same, so every icon is
 * hidden from a screen reader and drawn in `currentColor`.
 */
import type { ReactNode } from 'react';

export type LogIconName =
  | 'alert'
  | 'bell'
  | 'bot'
  | 'brain'
  | 'browser'
  | 'check'
  | 'code'
  | 'compact'
  | 'computer'
  | 'copy'
  | 'cross'
  | 'device'
  | 'eye'
  | 'fork'
  | 'globe'
  | 'hammer'
  | 'handoff'
  | 'image'
  | 'message'
  | 'pen'
  | 'pull-request'
  | 'search'
  | 'step-done'
  | 'step-pending'
  | 'step-running'
  | 'stopped'
  | 'terminal'
  | 'thread'
  | 'todo'
  | 'waiting'
  | 'wrap'
  | 'wrench'
  | 'zap';

const ICONS: Readonly<Record<LogIconName, ReactNode>> = {
  alert: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 5v3.25M8 10.9v.1" />
    </>
  ),
  bell: (
    <path d="M3.75 11.25h8.5c-.75-.75-1-1.75-1-3.25a3.25 3.25 0 0 0-6.5 0c0 1.5-.25 2.5-1 3.25ZM6.75 13.25a1.4 1.4 0 0 0 2.5 0" />
  ),
  bot: (
    <>
      <rect height="7" rx="1.75" width="10.5" x="2.75" y="5.75" />
      <path d="M8 5.75V3.25M6 8.75v1M10 8.75v1" />
    </>
  ),
  brain: (
    <path d="M8 3.9v8.6M8 4C7.5 2.5 4.8 2.4 4.4 4.5 2.6 4.9 2.2 7.2 3.5 8.2c-1.1 1.2-.5 3.4 1.4 3.6.6 1.8 2.7 1.7 3.1.4M8 4c.5-1.5 3.2-1.6 3.6.5 1.8.4 2.2 2.7.9 3.7 1.1 1.2.5 3.4-1.4 3.6-.6 1.8-2.7 1.7-3.1.4" />
  ),
  browser: (
    <>
      <rect height="10.5" rx="1.75" width="11.5" x="2.25" y="2.75" />
      <path d="M2.25 6h11.5M4.75 4.4h.01" />
    </>
  ),
  check: <path d="m3.5 8.5 3 3 6-7" />,
  code: <path d="m5.25 4.75-3 3.25 3 3.25M10.75 4.75l3 3.25-3 3.25" />,
  compact: <path d="M13 3 9.25 6.75M9.25 3.75v3h3M3 13l3.75-3.75M6.75 12.25v-3h-3" />,
  computer: (
    <>
      <rect height="7.5" rx="1.25" width="11.5" x="2.25" y="3" />
      <path d="M8 10.5v2.5M5.5 13h5" />
    </>
  ),
  copy: (
    <>
      <rect height="8.5" rx="1.75" width="8.5" x="5.25" y="5.25" />
      <path d="M10.75 2.75H4a1.5 1.5 0 0 0-1.5 1.5v6.5" />
    </>
  ),
  cross: <path d="m4 4 8 8M12 4l-8 8" />,
  device: (
    <>
      <rect height="11.5" rx="1.5" width="6.5" x="4.75" y="2.25" />
      <path d="M7.25 11.5h1.5" />
    </>
  ),
  eye: (
    <>
      <path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8Z" />
      <circle cx="8" cy="8" r="1.75" />
    </>
  ),
  fork: (
    <>
      <circle cx="4.25" cy="3.75" r="1.5" />
      <circle cx="11.75" cy="3.75" r="1.5" />
      <circle cx="8" cy="12.25" r="1.5" />
      <path d="M4.25 5.25v1.5A1.75 1.75 0 0 0 6 8.5h4a1.75 1.75 0 0 0 1.75-1.75v-1.5M8 8.5v2.25" />
    </>
  ),
  globe: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M2.25 8h11.5M8 2.25c3.2 3.4 3.2 8.1 0 11.5M8 2.25c-3.2 3.4-3.2 8.1 0 11.5" />
    </>
  ),
  hammer: (
    <>
      <path d="m8.9 7.1-5.6 5.6" />
      <path d="m7.5 3.6 2.2-1.35 4 4-1.35 2.2-1.6-.45-2.8-2.8-.45-1.6Z" />
    </>
  ),
  handoff: <path d="M2.75 5.5h10M10.25 3l2.5 2.5-2.5 2.5M13.25 10.5h-10M5.75 8l-2.5 2.5L5.75 13" />,
  image: (
    <>
      <rect height="10" rx="1.75" width="11.5" x="2.25" y="3" />
      <path d="m2.5 11 3-3 2.5 2.5 1.75-1.75 3.5 3.25M10.75 6h.01" />
    </>
  ),
  message: (
    <path d="M13.5 7.75a5.25 4.75 0 0 1-7.6 4.2L3 12.75l.85-2.3A4.5 4.5 0 0 1 3 7.75a5.25 4.75 0 0 1 10.5 0Z" />
  ),
  pen: <path d="m10.6 3.1 2.3 2.3-7 7-3.1.8.8-3.1zM9 4.7 11.3 7" />,
  'pull-request': (
    <>
      <circle cx="4.5" cy="4" r="1.5" />
      <circle cx="4.5" cy="12" r="1.5" />
      <circle cx="11.5" cy="12" r="1.5" />
      <path d="M4.5 5.5v5M11.5 10.5V6a1.5 1.5 0 0 0-1.5-1.5H7.75M9.25 3l-1.5 1.5L9.25 6" />
    </>
  ),
  search: (
    <>
      <circle cx="7.1" cy="7.1" r="4.35" />
      <path d="m10.3 10.3 3.2 3.2" />
    </>
  ),
  'step-done': (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="m5.5 8.25 1.75 1.75 3.25-3.75" />
    </>
  ),
  'step-pending': <circle cx="8" cy="8" r="5.75" />,
  'step-running': (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <circle cx="8" cy="8" fill="currentColor" r="1.5" />
    </>
  ),
  stopped: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <rect fill="currentColor" height="2.5" width="2.5" x="6.75" y="6.75" />
    </>
  ),
  terminal: <path d="m3 11.75 3.5-3.75L3 4.25M8.5 12.25H13" />,
  thread: <path d="M3 4.25h10M3 8h6.5M3 11.75h10" />,
  todo: <path d="m2.5 4.5 1 1L5.25 3.5M2.5 10.5l1 1 1.75-2M8 4.75h5.5M8 10.75h5.5" />,
  // A raised hand: it is the person's turn.
  waiting: (
    <path d="M4.7 9.1V4.6a1.05 1.05 0 0 1 2.1 0v2.9V3.3a1.05 1.05 0 0 1 2.1 0v4.2V4.1a1.05 1.05 0 0 1 2.1 0v3.6V6a1.05 1.05 0 0 1 2.1 0v3.6a4.2 4.2 0 0 1-4.2 4.15h-.7c-1.5 0-2.4-.5-3.25-1.45L2.8 9.9a1.02 1.02 0 0 1 1.5-1.4l.4.6" />
  ),
  wrap: (
    <path d="M2.5 3.75h11M2.5 8h8.25a2.25 2.25 0 0 1 0 4.5H8M2.5 12.5h2.25M9.75 10.75 8 12.5l1.75 1.75" />
  ),
  wrench: (
    <path d="M10.2 5.8 12.6 3.4a3.1 3.1 0 0 0-4.2 4l-5 5 .1 1 1 .1 5-5a3.1 3.1 0 0 0 4-4.2l-2.4 2.4-1-.1z" />
  ),
  zap: <path d="M8.75 2.25 3.5 9h4l-.75 4.75L12.5 7h-4z" />,
};

/** An icon 16 pixels square. */
export function LogIcon({ name }: { readonly name: LogIconName }) {
  return (
    <svg
      aria-hidden="true"
      className="cui-log-icon"
      fill="none"
      focusable="false"
      height="16"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.4"
      viewBox="0 0 16 16"
      width="16"
    >
      {ICONS[name]}
    </svg>
  );
}

/**
 * The ring in the icon's place of what runs. It spins; with reduced motion it is whole and still,
 * around a dot, so nothing rests on the motion alone.
 */
export function RunningRing() {
  return (
    <svg
      aria-hidden="true"
      className="cui-log-ring"
      fill="none"
      focusable="false"
      height="16"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="1.75"
      viewBox="0 0 16 16"
      width="16"
    >
      <circle className="cui-log-ring-track" cx="8" cy="8" r="5.75" />
      <path className="cui-log-ring-arc" d="M8 2.25a5.75 5.75 0 0 1 5.75 5.75" />
      <circle
        className="cui-log-ring-dot"
        cx="8"
        cy="8"
        fill="currentColor"
        r="2.25"
        stroke="none"
      />
    </svg>
  );
}

/** The arrow of a row that opens: right while it is closed, down while it is open (CSS turns it). */
export function ChevronIcon() {
  return (
    <svg
      aria-hidden="true"
      className="cui-log-chevron"
      fill="none"
      focusable="false"
      height="16"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      viewBox="0 0 16 16"
      width="16"
    >
      <path d="m6 4 4 4-4 4" />
    </svg>
  );
}
