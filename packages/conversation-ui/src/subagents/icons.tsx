/** The few glyphs a subagent's row, view and bar draw, hidden from a screen reader. */
import type { ReactNode } from 'react';

function Glyph({
  className,
  size,
  width = 1.5,
  children,
}: {
  readonly className?: string | undefined;
  readonly size: number;
  readonly width?: number;
  readonly children: ReactNode;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      focusable="false"
      height={size}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={width}
      viewBox="0 0 16 16"
      width={size}
    >
      {children}
    </svg>
  );
}

/** Back up to the parent. */
export const ArrowUpLeftIcon = () => (
  <Glyph size={14}>
    <path d="M11.5 11.5l-7-7M4.5 10V4.5H10" />
  </Glyph>
);

/** A subagent. */
export const AgentIcon = () => (
  <Glyph size={14} width={1.4}>
    <rect height="7" rx="1.75" width="10.5" x="2.75" y="5.75" />
    <path d="M8 5.75V3.25M6 8.75v1M10 8.75v1" />
  </Glyph>
);

/** A subagent's task. */
export const TaskIcon = () => (
  <Glyph size={16} width={1.4}>
    <path d="M13.5 7.75a5.25 4.75 0 0 1-7.6 4.2L3 12.75l.85-2.3A4.5 4.5 0 0 1 3 7.75a5.25 4.75 0 0 1 10.5 0Z" />
  </Glyph>
);
