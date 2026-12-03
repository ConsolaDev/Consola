import { launchFieldsFor } from '../../shared/harness';
import type { Harness } from '../../shared/harness';
import type { ConversationSignInAnswer, HarnessSignInState } from '../../shared/harnessSignIn';
import { SIGNED_OUT } from '../../shared/harnessSignIn';
import type { Session, Workspace } from '../../shared/workspace';
import { signature } from '../HarnessCapabilitiesCache';
import { toHarnessConfig } from '../drivers/HarnessDriver';
import type { HarnessConfig, HarnessDriver } from '../drivers/HarnessDriver';
import { conversationRefusal } from '../machineHost/ConversationService';
import type { HarnessSignIn } from './HarnessSignIn';

/**
 * A conversation's way to sign its harness in (`HarnessSignIn`), as a window may ask for it.
 *
 * Signing in runs a binary as the person, so, as with an open of the conversation, the window
 * names a session (and the run that failed) and nothing else. Main finds the session in its own
 * records, checks the window holds its workspace and that it is a conversation, and builds the
 * command from the harness record the session runs on.
 */

/** The longest run id a window may name. */
const RUN_ID_MAX = 200;

/** A window, as far as this asks of it. */
export interface SignInWindow {
  workspaceId(): string | null | undefined;
}

export interface ConversationSignInDeps {
  signIn: Pick<HarnessSignIn, 'start' | 'cancel' | 'state' | 'onChange'>;
  workspaces(): Workspace[];
  /** The harness record with this id, archived ones included. */
  harness(harnessId: string): Harness | undefined;
  driver(driverId: Harness['driverId']): HarnessDriver;
  terminalRunning(instanceId: string): boolean;
}

interface Found {
  driver: HarnessDriver;
  config: HarnessConfig;
}

export class ConversationSignIn {
  constructor(private readonly deps: ConversationSignInDeps) {}

  public start(window: SignInWindow, sessionId: unknown, runId: unknown): ConversationSignInAnswer {
    if (typeof runId !== 'string' || runId === '' || runId.length > RUN_ID_MAX) {
      return { status: 'refused', reason: 'A sign-in names the run that failed.' };
    }
    const found = this.find(window, sessionId);
    if ('reason' in found) return { status: 'refused', reason: found.reason };
    const problem = this.deps.signIn.start(found.driver, found.config, runId);
    return problem === null ? { status: 'started' } : { status: 'refused', reason: problem };
  }

  public cancel(window: SignInWindow, sessionId: unknown): void {
    const found = this.find(window, sessionId);
    if (!('reason' in found)) this.deps.signIn.cancel(found.driver, found.config);
  }

  public state(window: SignInWindow, sessionId: unknown): HarnessSignInState {
    const found = this.find(window, sessionId);
    return 'reason' in found ? SIGNED_OUT : this.deps.signIn.state(found.driver, found.config);
  }

  /**
   * Hears each change, with the conversations on that harness in each workspace that has one:
   * what a window of that workspace is told. Answers the way to stop.
   */
  public onChange(
    listener: (workspaceId: string, sessionIds: string[], state: HarnessSignInState) => void,
  ): () => void {
    return this.deps.signIn.onChange((key, state) => {
      for (const workspace of this.deps.workspaces()) {
        const sessionIds = workspace.sessions
          .filter((session) => session.onMachineHost && this.keyOf(session) === key)
          .map((session) => session.id);
        if (sessionIds.length > 0) listener(workspace.id, sessionIds, state);
      }
    });
  }

  private keyOf(session: Session): string | null {
    const harness = this.deps.harness(session.harnessId);
    return harness ? signature(harness.driverId, configOf(harness)) : null;
  }

  private find(window: SignInWindow, sessionId: unknown): Found | { reason: string } {
    const located =
      typeof sessionId === 'string'
        ? this.deps
            .workspaces()
            .flatMap((workspace) => workspace.sessions.map((session) => ({ workspace, session })))
            .find(({ session }) => session.id === sessionId)
        : undefined;
    if (!located) return { reason: 'There is no such session.' };
    const { workspace, session } = located;
    if (window.workspaceId() !== workspace.id) {
      return { reason: "That session is not in this window's workspace." };
    }
    const harness = this.deps.harness(session.harnessId);
    const refusal = conversationRefusal(
      session,
      harness,
      this.deps.terminalRunning(session.instanceId),
    );
    if (refusal !== null) return { reason: refusal };
    if (!harness) return { reason: "This session's harness is gone." };
    return { driver: this.deps.driver(harness.driverId), config: configOf(harness) };
  }
}

/** The harness as a terminal launch of it reads its record. */
function configOf(harness: Harness): HarnessConfig {
  return toHarnessConfig(launchFieldsFor(harness));
}
