import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import { useEffect, useMemo, useState } from 'react';

import type { TimelineRow } from '../timeline/rows.ts';
import { doneAtOf, endsInAnswer, withSubagentTurns } from './runless.ts';
import type { DrawnThread } from './runless.ts';

/** How long a subagent that is done waits for its answer before it is drawn as it is. */
export const ANSWER_LANDS_MS = 4000;

const justNow = (at: number | null): boolean => at !== null && Date.now() - at < ANSWER_LANDS_MS;

/**
 * Whether a subagent is done and its answer has yet to come. Claude says it is done a moment
 * before the answer is in its thread, and folding the work then would leave nothing under it.
 */
function useAnswerLanding(doneAt: number | null, answered: boolean): boolean {
  const [seen, setSeen] = useState(doneAt);
  const [landing, setLanding] = useState(() => !answered && justNow(doneAt));
  if (seen !== doneAt) {
    setSeen(doneAt);
    setLanding(!answered && justNow(doneAt));
  } else if (landing && answered) setLanding(false);
  useEffect(() => {
    if (!landing) return;
    const timer = setTimeout(() => setLanding(false), ANSWER_LANDS_MS);
    return () => clearTimeout(timer);
  }, [landing]);
  return landing && !answered;
}

/** The thread as the timeline draws it (`withSubagentTurns`). */
export function useDrawnThread(
  projection: OrchestrationV2ThreadProjection | null,
  rows: readonly TimelineRow[],
  task: string | undefined,
): DrawnThread {
  const answered = useMemo(() => endsInAnswer(rows), [rows]);
  const landing = useAnswerLanding(doneAtOf(projection), answered);
  return useMemo(
    () => withSubagentTurns(projection, rows, { task, landing }),
    [projection, rows, task, landing],
  );
}
