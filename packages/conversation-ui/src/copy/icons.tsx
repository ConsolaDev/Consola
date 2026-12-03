/**
 * The icons of code blocks, messages and the lines between them, drawn here as the composer's are
 * (`composer/icons.tsx`): hidden from a screen reader, in the colour of what they stand in.
 */
import type { ReactNode } from 'react';

function Icon({ children }: { readonly children: ReactNode }) {
  return (
    <svg aria-hidden="true" focusable="false" height="14" viewBox="0 0 16 16" width="14">
      {children}
    </svg>
  );
}

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  strokeWidth: 1.4,
} as const;

/** Copy: a sheet over another. */
export function CopyIcon() {
  return (
    <Icon>
      <rect {...stroke} height="8.5" rx="1.75" width="8.5" x="5.25" y="5.25" />
      <path {...stroke} d="M10.75 2.75H4a1.5 1.5 0 0 0-1.5 1.5v6.5" />
    </Icon>
  );
}

/** Done: a tick. */
export function CheckIcon() {
  return (
    <Icon>
      <path {...stroke} d="m3.25 8.5 3 3 6.5-7" strokeWidth={1.7} />
    </Icon>
  );
}

/** It did not work: a cross. */
export function CrossIcon() {
  return (
    <Icon>
      <path {...stroke} d="m4 4 8 8M12 4l-8 8" strokeWidth={1.7} />
    </Icon>
  );
}

/** Wrap lines: a line that turns back under itself. */
export function WrapIcon() {
  return (
    <Icon>
      <path
        {...stroke}
        d="M2.5 3.75h11M2.5 8h8.25a2.25 2.25 0 0 1 0 4.5H8M2.5 12.5h2.25M9.75 10.75 8 12.5l1.75 1.75"
      />
    </Icon>
  );
}

/** Compaction: two arrows meeting. */
export function CompactIcon() {
  return (
    <Icon>
      <path {...stroke} d="M13 3 9.25 6.75M9.25 3.75v3h3M3 13l3.75-3.75M6.75 12.25v-3h-3" />
    </Icon>
  );
}

/** A handoff: an arrow each way. */
export function HandoffIcon() {
  return (
    <Icon>
      <path
        {...stroke}
        d="M2.75 5.5h10M10.25 3l2.5 2.5-2.5 2.5M13.25 10.5h-10M5.75 8l-2.5 2.5L5.75 13"
      />
    </Icon>
  );
}

/** A fork: one line that becomes two. */
export function ForkIcon() {
  return (
    <Icon>
      <circle {...stroke} cx="4.25" cy="3.75" r="1.5" />
      <circle {...stroke} cx="11.75" cy="3.75" r="1.5" />
      <circle {...stroke} cx="8" cy="12.25" r="1.5" />
      <path
        {...stroke}
        d="M4.25 5.25v1.5A1.75 1.75 0 0 0 6 8.5h4a1.75 1.75 0 0 0 1.75-1.75v-1.5M8 8.5v2.25"
      />
    </Icon>
  );
}

/** A conversation started: a speech bubble. */
export function ConversationIcon() {
  return (
    <Icon>
      <path
        {...stroke}
        d="M13.5 7.75c0 2.5-2.45 4.5-5.5 4.5-.7 0-1.35-.1-1.97-.3L3 13.25l.75-2.3c-.8-.85-1.25-1.95-1.25-3.2 0-2.5 2.45-4.5 5.5-4.5s5.5 2 5.5 4.5Z"
      />
    </Icon>
  );
}

/** A stop: a square in a ring. */
export function StoppedIcon() {
  return (
    <Icon>
      <circle {...stroke} cx="8" cy="8" r="5.5" />
      <rect fill="currentColor" height="4" rx="0.75" width="4" x="6" y="6" />
    </Icon>
  );
}

/** A step not started: a ring. */
export function StepPendingIcon() {
  return (
    <Icon>
      <circle {...stroke} cx="8" cy="8" r="5.5" />
    </Icon>
  );
}

/** A step under way: a ring with a dot. */
export function StepRunningIcon() {
  return (
    <Icon>
      <circle {...stroke} cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" fill="currentColor" r="2" />
    </Icon>
  );
}

/** A step done: a ticked ring. */
export function StepDoneIcon() {
  return (
    <Icon>
      <circle {...stroke} cx="8" cy="8" r="5.5" />
      <path {...stroke} d="m5.5 8.25 1.75 1.75 3.25-3.75" />
    </Icon>
  );
}

/** It failed: an exclamation mark in a ring. */
export function AlertIcon() {
  return (
    <Icon>
      <circle {...stroke} cx="8" cy="8" r="5.5" />
      <path {...stroke} d="M8 5.25v3.25M8 10.6v.15" />
    </Icon>
  );
}

/** Something to know: a bell. */
export function BellIcon() {
  return (
    <Icon>
      <path
        {...stroke}
        d="M3.75 11.25h8.5c-.75-.75-1-1.75-1-3.25a3.25 3.25 0 0 0-6.5 0c0 1.5-.25 2.5-1 3.25ZM6.75 13.25a1.4 1.4 0 0 0 2.5 0"
      />
    </Icon>
  );
}
