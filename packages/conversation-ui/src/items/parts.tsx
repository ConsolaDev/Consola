/** The pieces every item's row is made of, in Consola's look (Radix Themes and its tokens). */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { Badge } from '@radix-ui/themes';
import type { ReactNode } from 'react';

import { ChevronIcon } from '../log/icons.tsx';

export type ItemStatus = OrchestrationV2TurnItem['status'];

/** How a row reads at a glance: plain, a piece of work, a question for the person, a problem. */
export type ItemTone = 'plain' | 'work' | 'request' | 'warning' | 'danger';

export interface ItemRowProps {
  /** The item's kind, as the wire names it (`data-item-kind`). */
  readonly kind: string;
  readonly status?: ItemStatus | undefined;
  readonly tone?: ItemTone;
  readonly children: ReactNode;
}

/** One row of the timeline: what each item's view draws inside. */
export function ItemRow({ kind, status, tone = 'plain', children }: ItemRowProps) {
  return (
    <div className={`cui-item cui-tone-${tone}`} data-item-kind={kind} data-item-status={status}>
      {children}
    </div>
  );
}

const STATUS_LABELS: Partial<Record<ItemStatus, { label: string; color: BadgeColor }>> = {
  pending: { label: 'Pending', color: 'gray' },
  running: { label: 'Running', color: 'blue' },
  waiting: { label: 'Waiting', color: 'amber' },
  failed: { label: 'Failed', color: 'red' },
  cancelled: { label: 'Cancelled', color: 'gray' },
  interrupted: { label: 'Stopped', color: 'gray' },
};

type BadgeColor = 'gray' | 'blue' | 'amber' | 'red' | 'green';

/** A status worth saying: nothing for a finished or idle item. */
export function StatusBadge({ status }: { readonly status: ItemStatus }) {
  const shown = STATUS_LABELS[status];
  if (shown === undefined) return null;
  return (
    <Badge className="cui-status" color={shown.color} size="1" variant="soft">
      {shown.label}
    </Badge>
  );
}

/** A label of the app's own, with a colour: `Approved`, `Waiting for you`. */
export function Tag({
  color,
  children,
}: {
  readonly color: BadgeColor;
  readonly children: ReactNode;
}) {
  return (
    <Badge className="cui-status" color={color} size="1" variant="soft">
      {children}
    </Badge>
  );
}

/** The first line of a row: what the item is, then its status. */
export function ItemHeader({
  label,
  status,
  detail,
  children,
}: {
  readonly label: ReactNode;
  readonly status?: ItemStatus | undefined;
  /** A short, muted fact after the label: an exit code, a count. */
  readonly detail?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="cui-item-header">
      <span className="cui-item-label">{label}</span>
      {detail === undefined || detail === null ? null : (
        <span className="cui-item-detail">{detail}</span>
      )}
      {status === undefined ? null : <StatusBadge status={status} />}
      {children}
    </div>
  );
}

/** Folded content, open on the person's click (the browser's own `<details>`). */
export function Disclosure({
  summary,
  children,
  unfolded = false,
}: {
  readonly summary: ReactNode;
  readonly children: ReactNode;
  /** Whether it starts open. */
  readonly unfolded?: boolean;
}) {
  return (
    <details className="cui-disclosure" open={unfolded}>
      <summary>
        {summary}
        <ChevronIcon />
      </summary>
      <div className="cui-disclosure-body">{children}</div>
    </details>
  );
}

/** The most of one text a row draws; the rest is said, not drawn. */
export const MAX_TEXT_CHARS = 40_000;

/** Untrusted text kept as it is: a command's output, a diff, a tool's input. */
export function Preformatted({
  text,
  className,
}: {
  readonly text: string;
  readonly className?: string;
}) {
  const cut = text.length > MAX_TEXT_CHARS;
  return (
    <pre className={className === undefined ? 'cui-pre' : `cui-pre ${className}`}>
      {cut ? text.slice(0, MAX_TEXT_CHARS) : text}
      {cut ? (
        <span className="cui-cut">{`\n… ${(text.length - MAX_TEXT_CHARS).toLocaleString('en')} more characters not shown`}</span>
      ) : null}
    </pre>
  );
}

/** A count with its noun: `1 file`, `3 files`. */
export const count = (n: number, one: string, many: string): string =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** A file size as people read one. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
