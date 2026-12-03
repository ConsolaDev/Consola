import type { Attention } from '../../shared/attention';

/** The most rows the Subagents section draws before "Show all". */
export const SUBAGENT_ROWS = 6;
/** How many that do not run any more it draws beside those that do, when there are more. */
const LATEST_ROWS = 3;

/**
 * The subagents a glance draws, in the order they are listed (the newest turn's first): all of a
 * short list, else every one at work and the latest few others.
 */
export function glanceOf<T>(list: readonly T[], isActive: (row: T) => boolean): readonly T[] {
  if (list.length <= SUBAGENT_ROWS) return list;
  const active = list.filter(isActive).length;
  let others = Math.max(LATEST_ROWS, SUBAGENT_ROWS - active);
  const shown = list.filter((row) => {
    if (isActive(row)) return true;
    others -= 1;
    return others >= 0;
  });
  // "Show all" for a single row would take that row's place.
  return list.length - shown.length < 2 ? list : shown;
}

/** The heading's note: how many run, or nothing. */
export const runningNote = (running: number): string | undefined =>
  running === 0 ? undefined : `${running} running`;

/** A session's word, as a subagent's row says one; nothing while it rests. */
const SESSION_WORDS: Partial<Record<Attention, string>> = {
  working: 'Working',
  'needs-attention': 'Waiting',
};

export const sessionWord = (attention: Attention | undefined): string =>
  (attention && SESSION_WORDS[attention]) ?? 'Idle';
