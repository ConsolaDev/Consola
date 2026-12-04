import { create } from 'zustand';
import type { ShellProcess } from '../../shared/shell';

/** A terminal about to close with something running in it, as the question lists it. */
export interface BusyTerminal {
  tab: string;
  /** Its tab's title: Terminal, Terminal 2. */
  title: string;
  /** What runs in it besides its shell; null when main could not read it. */
  processes: ShellProcess[] | null;
}

/** The person's answer: close or not, and whether to stop asking, which counts only with close. */
export interface CloseAnswer {
  close: boolean;
  dontAskAgain: boolean;
}

export interface CloseQuestion {
  terminals: BusyTerminal[];
  /** Where the keyboard was when the person asked to close: Cancel gives it back there. */
  restore: Element | null;
  answer(answer: CloseAnswer): void;
}

interface TerminalCloseState {
  /** The question on screen, or null. One at a time. */
  question: CloseQuestion | null;
}

/**
 * The question closing busy terminals asks (`CloseTerminalDialog`), held
 * here so the close path can wait for its answer and the dialog, mounted
 * once at the layout's root, can draw it.
 */
export const useTerminalCloseStore = create<TerminalCloseState>(() => ({ question: null }));

/**
 * Asks the person whether to close `terminals`, and answers once they do. A
 * question already on screen is the one to answer: a second ask while it is
 * up answers itself no, so nothing closes behind it.
 */
export function askToCloseTerminals(
  terminals: BusyTerminal[],
  restore: Element | null,
): Promise<CloseAnswer> {
  if (useTerminalCloseStore.getState().question) {
    return Promise.resolve({ close: false, dontAskAgain: false });
  }
  return new Promise((resolve) => {
    const question: CloseQuestion = {
      terminals,
      restore,
      answer: (answer) => {
        if (useTerminalCloseStore.getState().question === question) {
          useTerminalCloseStore.setState({ question: null });
        }
        resolve(answer);
      },
    };
    useTerminalCloseStore.setState({ question });
  });
}

/** Whether a close question is on screen: ⌘W leaves everything alone while it is. */
export function closeQuestionShown(): boolean {
  return useTerminalCloseStore.getState().question !== null;
}
