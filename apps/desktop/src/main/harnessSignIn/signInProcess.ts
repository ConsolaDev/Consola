import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type { SignInProcess } from './HarnessSignIn';

/** The command in a process group of its own, so ending it ends whatever it started too. */
export function spawnSignIn(
  binary: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): SignInProcess {
  return spawn(binary, [...args], {
    ...options,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
}

/** Ends the command and everything in its group. Nothing, once it is gone. */
export function endSignIn(child: SignInProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  const { pid } = child as ChildProcess;
  if (pid === undefined) return;
  try {
    if (process.platform === 'win32') (child as ChildProcess).kill(signal);
    else process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}
