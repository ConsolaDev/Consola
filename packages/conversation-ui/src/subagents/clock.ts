/**
 * One clock for every time that counts: a row's, its group's and the bar's, so they all tick
 * together, and one timer runs however many there are.
 */
import { useSyncExternalStore } from 'react';

const TICK_MS = 1000;

const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const each of listeners) each();
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

const still = () => () => {};
const stopped = () => 0;
// Until the timer runs, the second that has begun.
const read = () => (timer === undefined ? Math.floor(Date.now() / TICK_MS) * TICK_MS : now);

/** The time now, by the second, while `counts`. */
export function useNow(counts: boolean): number {
  return useSyncExternalStore(counts ? subscribe : still, counts ? read : stopped);
}
