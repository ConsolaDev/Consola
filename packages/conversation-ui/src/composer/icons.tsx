/**
 * The composer's icons, drawn here rather than taken from an icon library (the package depends
 * on the view libraries alone). Each is decoration: the button around it carries its name, so
 * every icon is hidden from a screen reader and drawn in `currentColor`, the button's own colour.
 */
import type { ReactNode } from 'react';

/** A 16-pixel icon, hidden from a screen reader. */
export function Icon({ children }: { readonly children: ReactNode }) {
  return (
    <svg aria-hidden="true" focusable="false" height="16" viewBox="0 0 16 16" width="16">
      {children}
    </svg>
  );
}

export const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

/** Attach: a paperclip, leaning right. */
export function PaperclipIcon() {
  return (
    <Icon>
      <path
        {...stroke}
        d="M4.5 13.5V5a3.5 3.5 0 0 1 7 0v7a1.75 1.75 0 0 1-3.5 0V5.75"
        strokeWidth={1.35}
        transform="rotate(40 8 7.6)"
      />
    </Icon>
  );
}

/** Send: an arrow up. */
export function ArrowUpIcon() {
  return (
    <Icon>
      <path {...stroke} d="M8 13V3M3.75 7.25 8 3l4.25 4.25" strokeWidth={1.8} />
    </Icon>
  );
}

/** Remove: a cross. */
export function CrossIcon() {
  return (
    <Icon>
      <path {...stroke} d="m4.75 4.75 6.5 6.5M11.25 4.75l-6.5 6.5" strokeWidth={1.5} />
    </Icon>
  );
}

/** Queue: lines of a list, and one more added. */
export function QueueIcon() {
  return (
    <Icon>
      <path
        {...stroke}
        d="M2.75 4h8.5M2.75 8h8.5M2.75 12h4.5M11.5 9.75v4.5M9.25 12h4.5"
        strokeWidth={1.6}
      />
    </Icon>
  );
}

/** Stop: a square. */
export function StopIcon() {
  return (
    <Icon>
      <rect fill="currentColor" height="7" rx="1.5" width="7" x="4.5" y="4.5" />
    </Icon>
  );
}

/**
 * A usage limit: a gauge read to the full, its needle laid against the end of its dial. The needle
 * is its own group (`cui-gauge-needle`), so the banner can let it settle there as it appears.
 */
export function GaugeFullIcon() {
  return (
    <Icon>
      <path {...stroke} d="M2.5 11.5a5.5 5.5 0 0 1 11 0" opacity={0.4} strokeWidth={1.4} />
      <path {...stroke} d="M11.4 7.6a5.5 5.5 0 0 1 2.1 3.9" strokeWidth={1.6} />
      <g className="cui-gauge-needle">
        <path {...stroke} d="M8 11.5 12.6 9.3" strokeWidth={1.5} />
      </g>
      <circle cx="8" cy="11.5" fill="currentColor" r="1.25" />
    </Icon>
  );
}
