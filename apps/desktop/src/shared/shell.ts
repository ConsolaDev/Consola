import type { ScreenReplay } from './types';

/**
 * A session's shells, one per Terminal tab in its side panel. Main keys each
 * by the session's `instanceId` and the tab's `terminalId`, which the
 * renderer takes from the tab (its number: `terminal:2` is `'2'`).
 */
export interface ShellOptions {
  instanceId: string;
  terminalId: string;
  cols: number;
  rows: number;
}

export interface ShellSnapshot extends ScreenReplay {
  sequence: number;
  exited: boolean;
  cwd: string;
}

export interface ShellData {
  instanceId: string;
  terminalId: string;
  data: string;
  sequence: number;
}

export interface ShellExit {
  instanceId: string;
  terminalId: string;
  exitCode: number;
}

/** A process running in a shell besides the shell itself, as the close question lists it. */
export interface ShellProcess {
  pid: number;
  /** The executable's file name: `sleep`, `node`. */
  name: string;
  /** Its whole command line. */
  command: string;
}

/**
 * What closing a shell came to: it ended, or it was left running because
 * what runs in it is no longer what the person was shown, which it lists.
 */
export type ShellCloseResult = { closed: true } | { closed: false; processes: ShellProcess[] };

/** What a terminal id may be: short, and nothing but letters, digits, `-` and `_`. */
export function isTerminalId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

export interface ShellAPI {
  attach(options: ShellOptions): Promise<ShellSnapshot>;
  restart(options: ShellOptions): Promise<ShellSnapshot>;
  input(instanceId: string, terminalId: string, data: string): void;
  resize(instanceId: string, terminalId: string, cols: number, rows: number): void;
  /** What runs in the shell besides itself; nothing for a shell not running. */
  processes(instanceId: string, terminalId: string): Promise<ShellProcess[]>;
  /**
   * Ends the shell, whatever runs in it when `expected` is null (the person
   * asked not to be asked), else only while what runs in it is exactly the
   * pids in `expected`, the ones the person was shown. Otherwise it keeps
   * running and the answer lists what runs now, to ask again.
   */
  close(
    instanceId: string,
    terminalId: string,
    expected: readonly number[] | null,
  ): Promise<ShellCloseResult>;
  onData(callback: (message: ShellData) => void): () => void;
  onExit(callback: (message: ShellExit) => void): () => void;
}
