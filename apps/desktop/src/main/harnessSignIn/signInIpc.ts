import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import * as os from 'node:os';
import { BrowserWindow, app } from 'electron';
import type { WebContents } from 'electron';
import { IPC_CHANNELS } from '../../shared/constants';
import type { Harness } from '../../shared/harness';
import type {
  ConversationSignInAnswer,
  ConversationSignInChange,
  HarnessSignInState,
} from '../../shared/harnessSignIn';
import type { Workspace } from '../../shared/workspace';
import { harnessCapabilitiesCache } from '../HarnessCapabilitiesCache';
import { getLoginEnv } from '../LoginEnvironment';
import { getDriver } from '../drivers';
import { guardedIpc } from '../guardedIpc';
import { consolaWindows, getWorkspaceFor } from '../window-manager';
import { ConversationSignIn } from './ConversationSignIn';
import type { SignInWindow } from './ConversationSignIn';
import { HarnessSignIn } from './HarnessSignIn';
import type { SignInProcess } from './HarnessSignIn';

/**
 * The Electron side of signing a conversation's harness in: the calls a window makes, each
 * registered through `guardedIpc`, and the push to the windows with a conversation on that
 * harness. Every launch resolves its binary through the driver, so a test run, whose drivers are
 * guarded (`guardTestLaunches`), starts only a stub the test named.
 */
export function setupConversationSignIn(records: {
  workspaces: { getAll(): Workspace[] };
  harnesses: { getAll(): Harness[] };
  terminalRunning(instanceId: string): boolean;
}): { dispose(): void } {
  const signIn = new HarnessSignIn({
    spawn: spawnSignIn,
    end: endSignIn,
    loginEnv: getLoginEnv,
    homedir: os.homedir,
    forgetCapabilities: (driver, config) => harnessCapabilitiesCache.forget(driver, config),
    log: (line) => console.warn(`[sign-in] ${line}`),
  });
  const conversations = new ConversationSignIn({
    signIn,
    workspaces: () => records.workspaces.getAll(),
    harness: (id) => records.harnesses.getAll().find((harness) => harness.id === id),
    driver: getDriver,
    terminalRunning: records.terminalRunning,
  });

  guardedIpc.handle(
    IPC_CHANNELS.CONVERSATION_SIGN_IN,
    (event, sessionId: unknown, runId: unknown): ConversationSignInAnswer =>
      conversations.start(windowOf(event.sender), sessionId, runId),
  );
  guardedIpc.handle(IPC_CHANNELS.CONVERSATION_CANCEL_SIGN_IN, (event, sessionId: unknown): void =>
    conversations.cancel(windowOf(event.sender), sessionId),
  );
  guardedIpc.handle(
    IPC_CHANNELS.CONVERSATION_SIGN_IN_STATE,
    (event, sessionId: unknown): HarnessSignInState =>
      conversations.state(windowOf(event.sender), sessionId),
  );
  const stopPushing = conversations.onChange((workspaceId, sessionIds, state) => {
    const change: ConversationSignInChange = { sessionIds, state };
    for (const window of consolaWindows()) {
      if (window.isDestroyed() || getWorkspaceFor(window) !== workspaceId) continue;
      window.webContents.send(IPC_CHANNELS.CONVERSATION_SIGN_IN_CHANGED, change);
    }
  });
  app.on('will-quit', () => signIn.stopAll());

  return {
    dispose: () => {
      stopPushing();
      signIn.stopAll();
      guardedIpc.removeHandler(IPC_CHANNELS.CONVERSATION_SIGN_IN);
      guardedIpc.removeHandler(IPC_CHANNELS.CONVERSATION_CANCEL_SIGN_IN);
      guardedIpc.removeHandler(IPC_CHANNELS.CONVERSATION_SIGN_IN_STATE);
    },
  };
}

function windowOf(contents: WebContents): SignInWindow {
  return {
    workspaceId: () => {
      if (contents.isDestroyed()) return undefined;
      const window = BrowserWindow.fromWebContents(contents);
      return window ? getWorkspaceFor(window) : undefined;
    },
  };
}

/** The command in a process group of its own, so ending it ends whatever it started too. */
function spawnSignIn(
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

function endSignIn(child: SignInProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  const { pid } = child as ChildProcess;
  if (pid === undefined) return;
  try {
    if (process.platform === 'win32') (child as ChildProcess).kill(signal);
    else process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}
