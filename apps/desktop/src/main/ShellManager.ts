import * as pty from 'node-pty';
import type { WebContents } from 'electron';
import { getLoginEnv } from './LoginEnvironment';
import { ScreenModel } from './ScreenModel';
import { readShellProcesses, runsOnlyShown } from './shellProcesses';
import { IPC_CHANNELS } from '../shared/constants';
import type { ShellCloseResult, ShellOptions, ShellProcess, ShellSnapshot } from '../shared/shell';

interface Shell {
  process: pty.IPty | null;
  screen: ScreenModel;
  cwd: string;
  sequence: number;
  owner: WebContents;
  subscriptions: Array<{ dispose(): void }>;
}

/**
 * Ordinary shells belong to sessions, independently of their agent PTYs: one
 * per Terminal tab of the session's side panel, keyed by the session's
 * `instanceId` and the tab's `terminalId`. A shell outlives every view of
 * it (hiding its tab, switching sessions, a window closing) and ends when
 * its tab closes (`close`) or its session goes (`destroy`).
 *
 * Input and resizes are taken only from the window that last attached, its
 * owner, which is the window its output is sent to; the caller lets only a
 * window that holds the session's workspace attach. Listing what runs in a
 * shell and closing it are taken from the owner, or from a window the caller
 * says holds the session's workspace, so a window the workspace moved to can
 * close a tab it has not shown yet.
 */
export class ShellManager {
  private sessions = new Map<string, Map<string, Shell>>();

  constructor(
    private readonly readProcesses: (shellPid: number) => Promise<ShellProcess[]> = (pid) =>
      readShellProcesses(pid),
  ) {}

  /** The process id of each of the session's shells that runs. */
  pids(instanceId: string): number[] {
    return [...(this.sessions.get(instanceId)?.values() ?? [])].flatMap((shell) =>
      shell.process ? [shell.process.pid] : [],
    );
  }

  async attach(options: ShellOptions, cwd: string, owner: WebContents): Promise<ShellSnapshot> {
    const { instanceId, terminalId, cols, rows } = options;
    this.validateSize(cols, rows);
    let shell = this.get(instanceId, terminalId);
    if (!shell) {
      const env: NodeJS.ProcessEnv = { ...getLoginEnv(), TERM: 'xterm-256color' };
      const binary =
        process.platform === 'win32' ? env.COMSPEC || 'powershell.exe' : env.SHELL || '/bin/bash';
      const child = pty.spawn(binary, process.platform === 'win32' ? [] : ['-il'], {
        name: 'xterm-256color',
        cwd,
        cols,
        rows,
        env,
      });
      shell = {
        process: child,
        screen: new ScreenModel(cols, rows),
        cwd,
        sequence: 0,
        owner,
        subscriptions: [],
      };
      this.set(instanceId, terminalId, shell);
      const current = shell;
      current.subscriptions.push(
        child.onData((data) => {
          // Send only after the mirror consumed these bytes. Snapshot and stream
          // sequence numbers then describe precisely the same output boundary.
          current.screen.write(data, () => {
            if (this.get(instanceId, terminalId) !== current) return;
            current.sequence++;
            this.send(current, IPC_CHANNELS.SHELL_DATA, {
              instanceId,
              terminalId,
              data,
              sequence: current.sequence,
            });
          });
        }),
      );
      current.subscriptions.push(
        child.onExit(({ exitCode }) => {
          current.process = null;
          this.send(current, IPC_CHANNELS.SHELL_EXIT, { instanceId, terminalId, exitCode });
        }),
      );
    }
    shell.owner = owner;
    const current = shell;
    return new Promise((resolve) => {
      current.screen.write('', () =>
        resolve({
          ...current.screen.snapshot(),
          sequence: current.sequence,
          exited: current.process === null,
          cwd: current.cwd,
        }),
      );
    });
  }

  input(instanceId: string, terminalId: string, data: string, owner: WebContents): void {
    const shell = this.get(instanceId, terminalId);
    if (shell?.owner === owner && typeof data === 'string') shell.process?.write(data);
  }

  resize(
    instanceId: string,
    terminalId: string,
    cols: number,
    rows: number,
    owner: WebContents,
  ): void {
    const shell = this.get(instanceId, terminalId);
    if (!shell || shell.owner !== owner) return;
    if (!this.validSize(cols, rows)) return;
    shell.process?.resize(cols, rows);
    shell.screen.resize(cols, rows);
  }

  /** Restart is only offered after exit, so it never kills a running command. */
  restart(options: ShellOptions, cwd: string, owner: WebContents): Promise<ShellSnapshot> {
    const shell = this.get(options.instanceId, options.terminalId);
    if (shell && !shell.process) this.end(options.instanceId, options.terminalId);
    return this.attach(options, cwd, owner);
  }

  /**
   * What runs in a shell besides the shell itself. A shell that was never
   * started, or has exited, runs nothing.
   */
  async processes(
    instanceId: string,
    terminalId: string,
    caller: WebContents,
    callerHoldsSession: boolean,
  ): Promise<ShellProcess[]> {
    const shell = this.get(instanceId, terminalId);
    if (!shell?.process) return [];
    this.checkCaller(shell, caller, callerHoldsSession);
    return this.readProcesses(shell.process.pid);
  }

  /**
   * Ends a shell as its tab closes. With `expected` null it ends whatever
   * runs in it; otherwise only while everything that runs in it besides
   * itself runs one of the commands in `expected`, the ones the person was
   * shown (none, for a close that asked nothing). Commands are compared,
   * never pids (`runsOnlyShown`): what ended since does not count, and a
   * loop's next `sleep 1` is the `sleep 1` the person saw. When something
   * runs that they were not shown, the shell keeps running and the answer
   * lists what runs now, so the person can be asked once more; their Close
   * to that comes with null (`closeTabs.ts`), so a close is refused at most
   * once. A shell that is not there, never started or already ended, is
   * closed.
   * When what runs cannot be read (`ps` timed out, say), nothing is ended
   * and the close fails, in words the window shows: the tab stays.
   *
   * Ending kills the shell's process, as a terminal window closing does: the
   * shell and the processes of its terminal are sent SIGHUP.
   */
  async close(
    instanceId: string,
    terminalId: string,
    expected: readonly string[] | null,
    caller: WebContents,
    callerHoldsSession: boolean,
  ): Promise<ShellCloseResult> {
    const shell = this.get(instanceId, terminalId);
    if (!shell) return { closed: true };
    this.checkCaller(shell, caller, callerHoldsSession);
    if (expected !== null && shell.process) {
      let running: ShellProcess[];
      try {
        running = await this.readProcesses(shell.process.pid);
      } catch (error) {
        console.warn('Could not read what runs in a shell:', error);
        throw new Error('Consola could not see what is running in the terminal.');
      }
      if (!runsOnlyShown(running, expected)) return { closed: false, processes: running };
    }
    // Another close, or the session going, may have ended it while `ps` ran.
    if (this.get(instanceId, terminalId) === shell) this.end(instanceId, terminalId);
    return { closed: true };
  }

  /** Ends every shell of the session: for a session that is going. */
  destroy(instanceId: string): void {
    for (const terminalId of [...(this.sessions.get(instanceId)?.keys() ?? [])]) {
      this.end(instanceId, terminalId);
    }
  }

  destroyAll(): void {
    for (const instanceId of [...this.sessions.keys()]) this.destroy(instanceId);
  }

  private get(instanceId: string, terminalId: string): Shell | undefined {
    return this.sessions.get(instanceId)?.get(terminalId);
  }

  private set(instanceId: string, terminalId: string, shell: Shell): void {
    const shells = this.sessions.get(instanceId) ?? new Map<string, Shell>();
    shells.set(terminalId, shell);
    this.sessions.set(instanceId, shells);
  }

  private end(instanceId: string, terminalId: string): void {
    const shells = this.sessions.get(instanceId);
    const shell = shells?.get(terminalId);
    if (!shells || !shell) return;
    shells.delete(terminalId);
    if (shells.size === 0) this.sessions.delete(instanceId);
    shell.subscriptions.forEach((subscription) => subscription.dispose());
    shell.process?.kill();
    shell.screen.dispose();
  }

  private checkCaller(shell: Shell, caller: WebContents, callerHoldsSession: boolean): void {
    if (!callerHoldsSession && shell.owner !== caller) {
      throw new Error('This window does not show that session.');
    }
  }

  private send(shell: Shell, channel: string, payload: unknown): void {
    if (!shell.owner.isDestroyed()) shell.owner.send(channel, payload);
  }

  private validSize(cols: number, rows: number): boolean {
    return (
      Number.isInteger(cols) &&
      Number.isInteger(rows) &&
      cols > 0 &&
      rows > 0 &&
      cols <= 1000 &&
      rows <= 1000
    );
  }

  private validateSize(cols: number, rows: number): void {
    if (!this.validSize(cols, rows)) throw new Error('Invalid terminal dimensions.');
  }
}
