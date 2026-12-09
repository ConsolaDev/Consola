import { useEffect } from 'react';

/** A react-resizable-panels separator: it has both. */
const SEPARATOR = '[role="separator"][data-separator]';

/**
 * Leave the keyboard where it was when a pointer resizes panels.
 *
 * react-resizable-panels focuses a separator as soon as a pointer presses it.
 * Left alone, a drag would take the keyboard from the conversation, so the
 * next keys would move the separator or do nothing. And a focus that script
 * moves away from a text field counts as keyboard focus, so the separator
 * would keep its focus ring until something else took the keyboard. When the
 * press ends, the keyboard goes back to where it was, or leaves the separator
 * if it was nowhere. A separator reached by Tab or F6 keeps it.
 *
 * Listens in the window's capture phase, ahead of the library's listeners
 * on the document, so it reads the keyboard's place before the library
 * focuses anything.
 */
export function useKeyboardKeptThroughResize(): void {
  useEffect(() => {
    let before: Element | null = null;

    const handlePointerDown = () => {
      before = document.activeElement;
    };

    const handlePointerUp = () => {
      const pressed = document.activeElement;
      const was = before;
      before = null;
      if (!(pressed instanceof HTMLElement) || pressed === was || !pressed.matches(SEPARATOR)) {
        return;
      }
      if (was instanceof HTMLElement && was !== document.body && was.isConnected) {
        was.focus({ preventScroll: true });
      } else {
        pressed.blur();
      }
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('pointerup', handlePointerUp, true);
    window.addEventListener('pointercancel', handlePointerUp, true);

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('pointerup', handlePointerUp, true);
      window.removeEventListener('pointercancel', handlePointerUp, true);
    };
  }, []);
}
