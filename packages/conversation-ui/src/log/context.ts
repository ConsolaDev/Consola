import { createContext, useCallback, useContext, useState, useSyncExternalStore } from 'react';

import { LogState } from './logState.ts';

export interface LogContextValue {
  readonly state: LogState;
  /**
   * Called as the person opens or closes something, before it changes: the list then stays where
   * it is rather than follow the end away from what they pressed.
   */
  readonly hold: () => void;
}

/** The work log around a row. A row drawn alone keeps its own state. */
export const LogContext = createContext<LogContextValue | null>(null);

const nothing = () => {};

export function useLog(): LogContextValue {
  const around = useContext(LogContext);
  const [own] = useState<LogContextValue>(() => ({ state: new LogState(), hold: nothing }));
  return around ?? own;
}

/** Whether `key` is open, and the press that opens or closes it, with `others` beside it. */
export function useDisclosure(
  key: string,
  others: readonly string[] = [],
): readonly [boolean, () => void] {
  const { state, hold } = useLog();
  const opened = useSyncExternalStore(state.subscribe, () => state.isOpen(key));
  const toggle = useCallback(() => {
    hold();
    state.setOpen([key, ...others], !state.isOpen(key));
  }, [state, hold, key, others]);
  return [opened, toggle];
}
