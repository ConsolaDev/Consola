import { CircleAlert, Info, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import './NoticeCard.css';

/** What a notice is: something to weigh first, something wrong, or just worth knowing. */
export type NoticeTone = 'caution' | 'bad' | 'plain';

const ICONS = { caution: TriangleAlert, bad: CircleAlert, plain: Info };

/** A card with a coloured left edge: a short title, then what to know. */
export function NoticeCard({
  tone,
  title,
  role,
  children,
}: {
  tone: NoticeTone;
  title: string;
  /** `alert` or `status` for one that appears while the page is open. */
  role?: 'alert' | 'status';
  children: ReactNode;
}) {
  const Icon = ICONS[tone];
  return (
    <div className="detail-notice" data-tone={tone} role={role}>
      <p className="detail-notice-title">
        <Icon size={14} aria-hidden="true" />
        {title}
      </p>
      <div className="detail-notice-body">{children}</div>
    </div>
  );
}
