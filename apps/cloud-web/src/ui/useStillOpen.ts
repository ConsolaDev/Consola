import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Asks whether what called it is still on the page. Something a drawer or a dialog started may end
 * after the person closed it, and must not then send them anywhere.
 */
export function useStillOpen(): () => boolean {
  const open = useRef(false);
  useLayoutEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return useCallback(() => open.current, []);
}
