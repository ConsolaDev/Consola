/**
 * Coming back from a subagent: its row in the parent's timeline is lit for a moment and takes the
 * keyboard, where the timeline was left.
 */
import type { ThreadId } from '@consola/conversation';
import { useCallback, useLayoutEffect, useRef } from 'react';
import type { AnimationEvent, FocusEvent, RefObject } from 'react';

import { useSubagents } from './context.ts';
import { afterFrames } from './frames.ts';

interface Returned<E extends HTMLElement> {
  readonly ref: RefObject<E | null>;
  readonly onFocus: (event: FocusEvent<E>) => void;
  readonly onAnimationEnd: (event: AnimationEvent<E>) => void;
}

/** What a row does when the person comes back from one of `threadIds`. */
export function useReturned<E extends HTMLElement>(
  ...threadIds: ReadonlyArray<ThreadId | null>
): Returned<E> {
  const { returning, arrived } = useSubagents();
  const ref = useRef<E>(null);
  const arriving = useRef(false);
  const here = returning !== null && threadIds.includes(returning);

  useLayoutEffect(() => {
    const row = ref.current;
    if (!here || row === null) return;
    arriving.current = true;
    row.focus({ preventScroll: true });
    arriving.current = false;
    row.scrollIntoView({ block: 'nearest' });
    // Off and on again, so a row lit twice shows it twice.
    row.removeAttribute('data-lit');
    row.setAttribute('data-lit', '');
    arrived();
    // The rows above it are measured in the frames that follow, which moves it.
    afterFrames(2, () => {
      if (row.ownerDocument.activeElement === row) row.scrollIntoView({ block: 'nearest' });
    });
  }, [here, arrived]);

  return {
    ref,
    // The keyboard put there for the person opens no hover card: only their own move does.
    onFocus: useCallback((event: FocusEvent<E>) => {
      if (arriving.current) event.preventDefault();
    }, []),
    onAnimationEnd: useCallback(({ currentTarget, target }: AnimationEvent<E>) => {
      if (target === currentTarget) currentTarget.removeAttribute('data-lit');
    }, []),
  };
}
