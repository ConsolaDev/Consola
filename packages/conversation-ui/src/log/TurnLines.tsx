/**
 * The lines about a turn as a whole: "Working for 4m 12s" while it runs, the line it folds to once
 * it is over, and "Thinking" while nothing else is under way.
 */
import { formatDuration } from '@consola/conversation-client/shared/duration';
import { useEffect, useState } from 'react';

import { ItemRow } from '../items/parts.tsx';
import type { FoldEntry, ThinkingEntry, WorkingEntry } from '../timeline/entries.ts';
import { useLog } from './context.ts';
import { ChevronIcon } from './icons.tsx';
import { LogLine } from './LogLine.tsx';

/** Whole seconds, then minutes and seconds. */
export function workedFor(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return seconds < 60 ? `${seconds}s` : formatDuration(seconds * 1000);
}

/** The time since `from`, by the second. It draws itself again, and nothing around it. */
function Elapsed({ from }: { readonly from: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="cui-log-elapsed">{workedFor(now - from)}</span>;
}

export function WorkingView({ entry }: { readonly entry: WorkingEntry }) {
  return (
    <ItemRow kind="working">
      <div className="cui-log-turn">
        <span>
          Working for <Elapsed from={entry.startedAt} />
        </span>
      </div>
    </ItemRow>
  );
}

export function ThinkingView({ entry }: { readonly entry: ThinkingEntry }) {
  return (
    <ItemRow kind="thinking">
      <LogLine icon="brain" label={entry.label} shimmer />
    </ItemRow>
  );
}

export function FoldView({ entry }: { readonly entry: FoldEntry }) {
  const { state, hold } = useLog();
  return (
    <ItemRow kind={entry.kind}>
      <div className="cui-log-turn">
        <button
          aria-expanded={entry.open}
          className="cui-log-turn-button"
          onClick={() => {
            hold();
            state.setFold(entry.foldId, !entry.open);
          }}
          type="button"
        >
          {entry.label}
          <ChevronIcon />
        </button>
      </div>
    </ItemRow>
  );
}
