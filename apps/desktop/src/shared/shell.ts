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
 * something runs in it that the person was not shown, and it lists what
 * runs now.
 */
export type ShellCloseResult = { closed: true } | { closed: false; processes: ShellProcess[] };

/** The most commands a close sends as what the person was shown. */
export const SHOWN_COMMANDS_MAX = 1000;

/** The longest a shown command may be: `commandOf` cuts each to this. */
export const SHOWN_COMMAND_MAX_LENGTH = 4096;

/**
 * What a process runs, as a close compares it with what the person was
 * shown: its command line, or its name should that be blank, cut to
 * `SHOWN_COMMAND_MAX_LENGTH`. Pids are never compared: a loop's `sleep 1`
 * comes back with a new pid every second, and is still what the person saw.
 */
export function commandOf(process: ShellProcess): string {
  const command = process.command.trim() === '' ? process.name : process.command;
  return command.slice(0, SHOWN_COMMAND_MAX_LENGTH);
}

/** What a close's shown commands may be: an array of at most so many strings, each at most so long. */
export function isShownCommands(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > SHOWN_COMMANDS_MAX) return false;
  // `Array.from` reads a hole as undefined, which is no string; `every` alone would skip it.
  return Array.from(value as readonly unknown[]).every(
    (each) => typeof each === 'string' && each.length <= SHOWN_COMMAND_MAX_LENGTH,
  );
}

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
   * Ends the shell, whatever runs in it when `expected` is null, else only
   * while everything that runs in it runs one of the commands in `expected`
   * (`commandOf`), the ones the person was shown. Otherwise it keeps running
   * and the answer lists what runs now, to ask once more.
   */
  close(
    instanceId: string,
    terminalId: string,
    expected: readonly string[] | null,
  ): Promise<ShellCloseResult>;
  onData(callback: (message: ShellData) => void): () => void;
  onExit(callback: (message: ShellExit) => void): () => void;
}
