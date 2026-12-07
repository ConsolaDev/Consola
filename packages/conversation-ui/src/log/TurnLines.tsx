/**
 * The lines about a turn as a whole: "Working for 4m 12s" while it runs, the line it folds to once
 * it is over, and "Thinking" while nothing else is under way.
 */
import { ItemRow } from '../items/parts.tsx';
import type { FoldEntry, ThinkingEntry, WorkingEntry } from '../timeline/entries.ts';
import { useLog } from './context.ts';
import { Elapsed } from './Elapsed.tsx';
import { ChevronIcon } from './icons.tsx';
import { LogLine } from './LogLine.tsx';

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
      <LogLine icon="brain" label={entry.label} mark="thinking" />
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
            state.setFold(entry.foldId, !entry.open, entry.kept);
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
