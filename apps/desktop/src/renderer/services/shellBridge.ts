import type {
  ShellCloseResult,
  ShellData,
  ShellExit,
  ShellOptions,
  ShellProcess,
  ShellSnapshot,
} from '../../shared/shell';

/**
 * A session's shells, one per Terminal tab of its side panel: the one place
 * the renderer reaches `window.shellAPI`. Main keeps each shell by the
 * session's instance id and the tab's terminal id, and checks each message
 * against the window that sent it.
 */
export const shellBridge = {
  /** Attaches a view: spawns the shell the first time, else repaints what main kept. */
  attach(options: ShellOptions): Promise<ShellSnapshot> {
    return window.shellAPI.attach(options);
  },
  /** Starts a shell again after it exited; never ends one that runs. */
  restart(options: ShellOptions): Promise<ShellSnapshot> {
    return window.shellAPI.restart(options);
  },
  input(instanceId: string, terminalId: string, data: string): void {
    window.shellAPI.input(instanceId, terminalId, data);
  },
  resize(instanceId: string, terminalId: string, cols: number, rows: number): void {
    window.shellAPI.resize(instanceId, terminalId, cols, rows);
  },
  /** What runs in the shell besides itself; nothing for a shell not running. */
  processes(instanceId: string, terminalId: string): Promise<ShellProcess[]> {
    return window.shellAPI.processes(instanceId, terminalId);
  },
  /**
   * Ends the shell as its tab closes: whatever runs, with `expected` null,
   * else only while everything that runs is one of the commands the person
   * was shown (`commandOf`).
   */
  close(
    instanceId: string,
    terminalId: string,
    expected: readonly string[] | null,
  ): Promise<ShellCloseResult> {
    return window.shellAPI.close(instanceId, terminalId, expected);
  },
  onData(callback: (message: ShellData) => void): () => void {
    return window.shellAPI.onData(callback);
  },
  onExit(callback: (message: ShellExit) => void): () => void {
    return window.shellAPI.onExit(callback);
  },
};
