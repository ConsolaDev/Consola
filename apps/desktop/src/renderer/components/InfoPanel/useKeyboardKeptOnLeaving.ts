import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';
import { keyboardToConversation } from '../SidePanel/keyboardAfterClose';

/**
 * Should the panel, or a row of it, leave the screen with the keyboard inside,
 * the keyboard goes to the conversation once that has rendered, never to the
 * body. A row that opens a tab can make the panel step aside for a narrow
 * window (`infoPanel/stepAside.ts`), taking the row just pressed with it. A
 * view the row opened that took the keyboard keeps it.
 */
export function useKeyboardKeptOnLeaving(panelRef: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const panel = panelRef.current;
    return () => {
      // Still in the document here: a layout effect's cleanup runs before
      // its elements are removed.
      if (!panel?.contains(document.activeElement)) return;
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) keyboardToConversation();
      });
    };
  }, [panelRef]);
}
