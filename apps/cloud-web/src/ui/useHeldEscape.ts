import { useEffect } from 'react';
import { holdEscape } from '../services/keyboard';

/** Keeps Escape from doing anything while something under way has still to say how it ended. */
export function useHeldEscape(held: boolean): void {
  useEffect(() => (held ? holdEscape() : undefined), [held]);
}
