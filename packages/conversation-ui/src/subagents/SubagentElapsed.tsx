import { useNow } from './clock.ts';
import { elapsedWords, isSubagentActive, subagentElapsedMs } from './status.ts';
import type { SubagentTiming } from './status.ts';

export interface SubagentElapsedProps {
  /** The subagent's status and times: its record in the thread (`projection.subagents`) is one. */
  readonly agent: SubagentTiming;
  /** A host runs the thread, so the time of one that works counts up. */
  readonly live?: boolean | undefined;
}

const DIGITS = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } as const;

/** How long a subagent has run (`1m 05s`), counting while it works; nothing when it has no times. */
export function SubagentElapsed({ agent, live = true }: SubagentElapsedProps) {
  const now = useNow(live && isSubagentActive(agent.status));
  const elapsed = subagentElapsedMs(agent, now, live);
  return elapsed === null ? null : <span style={DIGITS}>{elapsedWords(elapsed)}</span>;
}
