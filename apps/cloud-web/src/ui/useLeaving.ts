import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { onStillHere } from '../services/mcpSignInAddress';
import type { StillHere } from '../services/mcpSignInAddress';

/**
 * Answers what to call as the person leaves for a sign-in page. `stayed` is told once if they turn out
 * to be here after all, so what waited for them to go can be used again.
 */
export function useLeaving(stayed: (why: StillHere) => void): () => void {
  const latest = useRef(stayed);
  useLayoutEffect(() => {
    latest.current = stayed;
  });
  const stop = useRef<() => void>(() => {});
  useEffect(() => () => stop.current(), []);
  return useCallback(() => {
    stop.current();
    stop.current = onStillHere((why) => latest.current(why));
  }, []);
}
