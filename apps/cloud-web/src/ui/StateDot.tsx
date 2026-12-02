import type { ReactNode } from 'react';
import './StateDot.css';

/**
 * How something stands: `good` (connected, installed), `news` (an update), `waits` (a person has to
 * do something), `bad` (it does not work) or `quiet` (nothing yet).
 */
export type StateTone = 'good' | 'news' | 'waits' | 'bad' | 'quiet';

/** A coloured dot and the words it stands for, which say it without the colour. */
export function StateDot({ tone, children }: { tone: StateTone; children: ReactNode }) {
  return (
    <span className="state-dot" data-tone={tone}>
      {children}
    </span>
  );
}
