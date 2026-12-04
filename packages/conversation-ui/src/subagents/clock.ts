/**
 * The time a subagent's row, its group and the bar count by: the work log's own clock
 * (`log/Elapsed.tsx`), so a subagent's view and its bar never say different times, and one timer
 * runs however many count.
 */
import { useSyncExternalStore } from 'react';

import { second, subscribeSeconds } from '../log/Elapsed.tsx';

const still = () => () => {};
const stopped = () => 0;
const read = () => second() * 1000;

/** The time now, by the second, while `counts`. */
export function useNow(counts: boolean): number {
  return useSyncExternalStore(counts ? subscribeSeconds : still, counts ? read : stopped);
}
