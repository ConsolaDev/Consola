/**
 * Puts text on the person's clipboard, when they press a button that says so. This is the one
 * file of the package that reaches the clipboard, and it only writes to it (the boundary test).
 */
import { useCallback, useEffect, useRef, useState } from 'react';

/** How long a button says what it copied. */
export const COPIED_MS = 1200;

export type CopyState = 'idle' | 'copied' | 'failed';

export interface Copy {
  readonly state: CopyState;
  /** Copies what `text` answers. Answers whether it is on the clipboard; never throws. */
  readonly copy: (text: () => string) => Promise<boolean>;
}

async function write(text: () => string): Promise<boolean> {
  try {
    // A page the browser does not trust with the clipboard has none.
    await navigator.clipboard.writeText(text());
    return true;
  } catch {
    return false;
  }
}

export function useCopy(): Copy {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drawn = useRef(true);

  useEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  const copy = useCallback(async (text: () => string) => {
    const copied = await write(text);
    if (!drawn.current) return copied;
    clearTimeout(timer.current);
    setState(copied ? 'copied' : 'failed');
    timer.current = setTimeout(() => setState('idle'), COPIED_MS);
    return copied;
  }, []);

  return { state, copy };
}
