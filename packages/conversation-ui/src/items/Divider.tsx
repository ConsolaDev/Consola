/**
 * A line across the conversation that says what happened to it (a compaction, a handoff, a fork, a
 * stop), as t3's chat draws one.
 */
import type { ReactNode } from 'react';

export interface DividerProps {
  readonly icon?: ReactNode;
  readonly label: string;
  /** More about it, quieter, after the label. */
  readonly detail?: string | undefined;
  readonly tone?: 'plain' | 'danger' | undefined;
  /** It is under way. */
  readonly active?: boolean | undefined;
}

export function Divider({ icon, label, detail, tone = 'plain', active = false }: DividerProps) {
  return (
    <div className="cui-msg-divider" data-active={active || undefined} data-tone={tone}>
      <span className="cui-msg-divider-words">
        {icon}
        <span className="cui-item-label">{label}</span>
        {detail === undefined ? null : <span className="cui-item-detail">{detail}</span>}
      </span>
    </div>
  );
}
