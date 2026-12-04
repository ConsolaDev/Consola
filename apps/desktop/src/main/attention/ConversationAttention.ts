import type { TerminalStatus } from '../../shared/terminalStatus';
import type { Workspace } from '../../shared/workspace';
import { findSessionById } from '../attention';
import type { ConversationFacts, ConversationStop } from '../machineHost/followerContract';

/**
 * A conversation's thread as main's attention reads it (42.38, CON-206): the facts main's
 * follower reads of each conversation on the machine host (`ConversationFollowers`), turned into
 * the inputs a terminal gives the same derivation.
 *
 * - **Status.** A running turn is `working`, a pending approval or question is
 *   `needs-attention`, a finished turn is `ready`, and a conversation main does not follow (not
 *   open on the host, or the host ended) is `exited`, as a terminal that is not running is.
 *   Each change goes to `emit` (`TurnActivity`, `SessionSource`, `UsageLimitService`), as a
 *   terminal's steady status does. The thread says exactly where its turn stands, so nothing is
 *   held back as `SteadyStatus` holds a screen's flicker; and since `SessionSource` hears the
 *   edge into `needs-attention` before anything derives, a new question wakes a snooze first,
 *   as a screen's or a hook's does.
 * - **Usage limits.** A turn that failed on a usage limit is a stop the thread recorded, once
 *   per run (`UsageLimitService.threadStopped`); when it resets is still asked of the harness's
 *   CLI, never read off the thread. A later turn ends it (`threadCleared`).
 * - **Failures.** Any other failed turn ends a snooze, as a CLI that quit on an error does.
 * - **History.** A stop or failure the thread recorded before main followed it (`since`) was
 *   main's to hear then, and is not heard again: a limit kept since is in `usage-limits.json`, and
 *   one whose reset has passed stays over.
 * - **The person.** A message the person sent, or a request they answered, ends a snooze as
 *   Enter in a terminal does (`personActed`). An agent's or an app's message never does.
 * - **An old question.** The thread keeps a question open across a restart, so a follower's
 *   first reading can be an edge into `needs-attention` for a question the person snoozed at.
 *   `askedAt` says when it was asked, and the snoozer wakes only for one asked after the snooze.
 * - **Names.** The first message and the host's generated title go to the namer, which writes
 *   them by compare-and-set.
 * - **The folder.** Where the session's thread works (its own worktree, or null for the session's
 *   folder) goes to `folder.moved` on the first reading and on every change, for a conversation on
 *   the machine host alone: main records it as the session's `agentCwd`
 *   (`WorkspaceService.recordAgentCwd`, still its one writer), so every git view follows the
 *   thread. A follower that stops says nothing of it: the record keeps where it last worked.
 */

export interface ConversationAttentionDeps {
  getWorkspaces(): Workspace[];
  /** A conversation's status changed: the receivers a terminal's steady status has. */
  emit(instanceId: string, status: TerminalStatus): void;
  usageLimits: {
    threadStopped(instanceId: string, stop: ConversationStop): void;
    threadCleared(instanceId: string): void;
  };
  snoozer: {
    turnFailed(sessionId: string, info: { at: number }): void;
    personActed(instanceId: string): void;
  };
  namer: {
    conversationChanged(
      sessionId: string,
      facts: Pick<ConversationFacts, 'firstMessage' | 'generatedTitle'>,
    ): void;
  };
  folder: {
    /** The conversation's thread works in `worktreePath` now, or (null) in the session's folder. */
    moved(sessionId: string, worktreePath: string | null): void;
  };
}

export class ConversationAttention {
  /** The facts of each conversation main follows now, by the session's `instanceId`. */
  private readonly byInstance = new Map<string, ConversationFacts>();
  /** Each followed session's `instanceId`, kept so a follower that stops outlives its record. */
  private readonly instanceOf = new Map<string, string>();

  constructor(private readonly deps: ConversationAttentionDeps) {}

  /** The conversation's status, or undefined when it is not a conversation main follows. */
  public status(instanceId: string): TerminalStatus | undefined {
    return this.byInstance.get(instanceId)?.status;
  }

  /**
   * When the question a followed conversation waits on was asked (epoch ms), or undefined when it
   * waits on none or is not a conversation main follows. The snoozer reads it as the question's
   * edge arrives, so a question asked before a snooze (one the host kept open while Consola or
   * the host restarted) does not end it.
   */
  public askedAt(instanceId: string): number | undefined {
    return this.byInstance.get(instanceId)?.askedAt ?? undefined;
  }

  /**
   * A follower read new facts of a session's conversation, or (null) stopped following it;
   * `since` is when main began following it.
   */
  public facts(sessionId: string, next: ConversationFacts | null, since = 0): void {
    if (next === null) {
      const instanceId = this.instanceOf.get(sessionId);
      if (instanceId === undefined) return;
      this.instanceOf.delete(sessionId);
      this.byInstance.delete(instanceId);
      this.deps.emit(instanceId, 'exited');
      return;
    }
    const located = findSessionById(this.deps.getWorkspaces(), sessionId);
    if (!located) return;
    const { instanceId } = located.session;
    const previous = this.byInstance.get(instanceId);
    this.instanceOf.set(sessionId, instanceId);
    this.byInstance.set(instanceId, next);

    // The person's act first: a question they answered ends a snooze before its edge is read.
    if (
      previous &&
      next.lastPersonActAt !== null &&
      next.lastPersonActAt > (previous.lastPersonActAt ?? Number.NEGATIVE_INFINITY)
    ) {
      this.deps.snoozer.personActed(instanceId);
    }
    if (previous?.status !== next.status) this.deps.emit(instanceId, next.status);

    /** A stop this reading adds: one the last reading did not hold, and not from before `since`. */
    const added = (stop: ConversationStop, before: ConversationStop | null | undefined) =>
      stop.runId !== before?.runId && (previous !== undefined || stop.at >= since);
    const { limitStop, failure } = next;
    if (limitStop && added(limitStop, previous?.limitStop)) {
      this.deps.usageLimits.threadStopped(instanceId, limitStop);
    } else if (!limitStop && previous?.limitStop) {
      this.deps.usageLimits.threadCleared(instanceId);
    }
    if (failure && added(failure, previous?.failure)) {
      this.deps.snoozer.turnFailed(sessionId, { at: failure.at });
    }
    if (
      located.session.onMachineHost === true &&
      (previous === undefined || previous.worktreePath !== next.worktreePath)
    ) {
      this.deps.folder.moved(sessionId, next.worktreePath);
    }
    if (
      next.firstMessage !== (previous?.firstMessage ?? null) ||
      next.generatedTitle !== (previous?.generatedTitle ?? null)
    ) {
      this.deps.namer.conversationChanged(sessionId, {
        firstMessage: next.firstMessage,
        generatedTitle: next.generatedTitle,
      });
    }
  }
}
