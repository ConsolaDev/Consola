/**
 * The commands of t3's chat RPC that one Consola session runs, on either program: a message, a
 * stop, an answer, the model, and the queue behind a turn (resuming the queue a stop held, or one
 * run of it, sending a queued message into the turn under way, and removing one). Everything else
 * t3 can do to a thread (fork, rollback, archive, rename, editing a queued message) is the
 * product's, not this host's. The session host offers these alone (`OpenPolicy.commands`).
 */
export const OFFERED_COMMANDS: ReadonlySet<string> = new Set([
  'message.dispatch',
  'queue.resume',
  'queued-message.promote-to-steer',
  'queued-run.cancel',
  'queued-run.start',
  'run.interrupt',
  'runtime-request.respond',
  'thread.model-selection.set',
]);

/**
 * The machine host's commands: the session's (`OFFERED_COMMANDS`), and the person's change of a
 * running thread's access mode (`thread.runtime-mode.set`), which the desktop's switcher sends.
 * Only the person's choice there moves a thread's mode once it opened; the host never moves it.
 * The session host does not offer it: a cloud session's mode is not set in its chat, and an
 * agent run's is part of its design.
 */
export const MACHINE_HOST_COMMANDS: ReadonlySet<string> = new Set([
  ...OFFERED_COMMANDS,
  'thread.runtime-mode.set',
]);

/**
 * What a session that offers side chats adds to its program's list (CON-262): forking the
 * session's thread into a side chat (`thread.fork`, `decideSideChatFork`) and deleting one that
 * holds nothing yet (`thread.delete`, `decideSideChatDelete`), which is how `/side` and `/btw`
 * start one and clean up after a start that failed. Every other command a client sends a side
 * chat is one of the program's own list, as for the session's thread.
 */
export const SIDE_CHAT_COMMANDS: ReadonlySet<string> = new Set(['thread.fork', 'thread.delete']);

/** What of a client's `thread.fork` decides whether it starts a side chat (`decideSideChatFork`). */
export interface SideChatFork {
  readonly sourceThreadId: string;
  readonly targetThreadId: string;
  readonly sourcePoint: { readonly type: string };
  readonly sideChat?: boolean | undefined;
}

/**
 * Whether a client's `thread.fork` starts a side chat of the session's own thread
 * (`sessionThreadId`), as t3's `/side` forks one (`forkSideChat`): `sideChat: true`, from the
 * session's thread, at its last settled point (`latest_stable`), into a thread whose id is not
 * one the host keeps for its own. Any other fork (another thread's, a plain fork that would be
 * listed as a thread of its own, one from a run or a checkpoint) is not offered: the answer says
 * why, in words.
 */
export function decideSideChatFork(fork: SideChatFork, sessionThreadId: string): 'run' | string {
  if (fork.sideChat !== true) return 'This host forks a thread only into a side chat.';
  if (fork.sourceThreadId !== sessionThreadId) {
    return 'This host starts side chats of its session’s own thread alone.';
  }
  if (fork.sourcePoint.type !== 'latest_stable') {
    return 'A side chat starts from the thread’s last settled point.';
  }
  if (fork.targetThreadId.startsWith(HOST_ID_PREFIX)) {
    return `This host keeps ids that start with ${HOST_ID_PREFIX} for its own threads.`;
  }
  return 'run';
}

/**
 * Whether a client's `thread.delete` may run: only `onlyIfUnused`, which t3 checks under the
 * thread's lock, so a side chat that got a message or a run since the client looked stays. Which
 * thread it names (a side chat of the session, never the session's own) is checked against the
 * record (`ThreadHandle.dispatch`).
 */
export function decideSideChatDelete(command: {
  readonly onlyIfUnused?: boolean | undefined;
}): 'run' | string {
  return command.onlyIfUnused === true
    ? 'run'
    : 'This host deletes only a side chat that holds no message yet.';
}

/** Whether a client's command is one `offered` (a program's list: the session host's by default). */
export function decideCommand(
  type: string,
  offered: ReadonlySet<string> = OFFERED_COMMANDS,
): 'run' | 'not-offered' {
  return offered.has(type) ? 'run' : 'not-offered';
}

/** What a change of a thread's access mode (`thread.runtime-mode.set`) is checked by. */
export interface RuntimeModeChange {
  /** A run of the thread owns its provider turn now: preparing, starting, running or waiting. */
  readonly turnActive: boolean;
  /**
   * A live provider session of the thread cannot change its mode in place
   * (`supportsRuntimeModeSwitchInSession` false, as Claude's): the orchestrator ends it, and the
   * next turn starts the CLI again, in the new mode, on the same conversation.
   */
  readonly endsSession: boolean;
}

/**
 * Whether a client may change a thread's access mode now. A harness that changes it in place
 * (Codex) takes it at any time: the turn under way keeps the mode it started in, and the next
 * turn runs in the new one. One that cannot (Claude) has its session ended by the change, which
 * would end a turn under way with it, so the change waits for the turn to end.
 */
export function decideRuntimeModeChange(change: RuntimeModeChange): 'run' | 'would-end-turn' {
  return change.turnActive && change.endsSession ? 'would-end-turn' : 'run';
}

/** The host's words for a change of mode refused while a turn runs (`decideRuntimeModeChange`). */
export const RUNTIME_MODE_WAITS_FOR_TURN =
  'This harness restarts its session to change the access mode, which would end the turn under way. Change it once the turn ends, or stop the turn first.';

/** What of a client's command can name a provider instance: any of t3's commands is one. */
export type InstanceNaming = {
  readonly type: string;
  readonly modelSelection?: unknown;
  readonly providerInstanceId?: unknown;
};

/**
 * The provider instance a client's command names that is not the thread's own (`own`), or null.
 * A thread runs on the instance it opened on, and nothing a client sends moves it: t3 takes a
 * `modelSelection` (a message's, or `thread.model-selection.set`'s) that names another instance as
 * a provider switch, which would carry the conversation onto that instance's settings (on the
 * machine host, from `nofolder-<id>`, which loads nothing of the folder, to `harness-<id>`, which
 * loads it). Another model on the thread's own instance is the person's to pick.
 */
export function otherInstanceNamed(command: InstanceNaming, own: string): string | null {
  const named: unknown[] = [];
  const selection = command.modelSelection;
  if (selection !== undefined) {
    named.push(
      typeof selection === 'object' && selection !== null && 'instanceId' in selection
        ? selection.instanceId
        : selection,
    );
  }
  if (command.providerInstanceId !== undefined) named.push(command.providerInstanceId);
  for (const instanceId of named) {
    if (instanceId !== own) return typeof instanceId === 'string' ? instanceId : String(instanceId);
  }
  return null;
}

/**
 * The prefix of every command and message id an agent run's host dispatches itself
 * (`session/runtime/agentRun.ts`): its prompt, its reports, a person's follow-up, and its
 * dispatched agents' threads, briefs, follow-ups and cancels. t3 runs a command id once, whatever thread it
 * names, so a client that took one of these ids first would make the host's own command read as
 * already run, or as a conflict. t3's client makes its ids from UUIDs, so it never names one.
 */
export const HOST_ID_PREFIX = 'consola-host:';

/** The id of a command the host dispatches itself into `threadId`, for `key`. */
export const hostCommandId = (threadId: string, key: string): string =>
  `${HOST_ID_PREFIX}command:${threadId}:${key}`;

/** The id of a message the host dispatches itself into `threadId`, for `key`. */
export const hostMessageId = (threadId: string, key: string): string =>
  `${HOST_ID_PREFIX}message:${threadId}:${key}`;

/**
 * Whether a client's command takes an id the host keeps for its own (`HOST_ID_PREFIX`), as its
 * command id or its message's: such a command is refused, whatever its type.
 */
export function claimsHostId(command: {
  readonly commandId: string;
  readonly messageId?: string | undefined;
}): boolean {
  return (
    command.commandId.startsWith(HOST_ID_PREFIX) ||
    (command.messageId?.startsWith(HOST_ID_PREFIX) ?? false)
  );
}

/**
 * What a client's command on one queued run (`queued-run.cancel`, `queued-run.start`,
 * `queued-message.promote-to-steer`) is checked by.
 */
export interface QueuedRunMessage {
  /** The id of the message the run carries (the run's `userMessageId`). */
  readonly messageId: string;
  /** The message is a subagent's report the orchestrator queued (t3's `delegatedCompletion`). */
  readonly delegatedCompletion: boolean;
  /** The message is a provider's notification, such as a background task's wake. */
  readonly notification: boolean;
}

/**
 * Whether a client may remove, start or send into a running turn one queued run: only one that
 * carries a person's own message. A message the host dispatched itself (`HOST_ID_PREFIX`: an agent run's report of a
 * dispatched agent, or a person's follow-up it fenced), a subagent's report and a provider's
 * notification are the orchestrator's to read. Removed, what it was told would come never does
 * (the host marks a report delivered as it queues it); started, it runs out of its order. Letting
 * the whole queue go (`queue.resume`) touches none of them but to release a stop's hold, which is
 * what the host wants of its own queued messages too, so it is not checked.
 */
export function decideQueuedRun(message: QueuedRunMessage): 'run' | 'not-the-persons' {
  return message.messageId.startsWith(HOST_ID_PREFIX) ||
    message.delegatedCompletion ||
    message.notification
    ? 'not-the-persons'
    : 'run';
}

/** What a refusal of t3's that names a control Consola does not offer reads as instead. */
export const USAGE_LIMIT_HOLDS_QUEUE =
  'This thread stopped on a usage limit, so its queue cannot run yet.';

/** What t3's refusal of a removal of a run that has left the queue reads as instead. */
export const NO_LONGER_QUEUED = 'That message is no longer queued.';

/** What a refusal to join a turn that has ended, is stopping or takes no message reads as. */
export const TURN_TAKES_NO_MESSAGE = 'The current turn can take no more messages.';

/** What a refusal to send a queued message into a turn that waits on the person reads as. */
export const TURN_WAITS_ON_PERSON =
  'The agent is waiting for your answer. Answer it first, or the message is sent after this turn.';

/** What decides whether a turn waits on the person (`waitsOnPerson`). */
export interface PendingRequest {
  readonly status: string;
  readonly responseCapability: { readonly type: string };
}

/**
 * Whether a turn waits on the person: the provider holds a request open for an answer (`live`).
 * A request answered by a message (Codex's asynchronous questions, one recovered after a restart)
 * stops no turn, so a message may still join one.
 */
export function waitsOnPerson(requests: readonly PendingRequest[]): boolean {
  return requests.some(
    (request) => request.status === 'pending' && request.responseCapability.type === 'live',
  );
}

/** The orchestrator's refusals of a message into a turn that took none: the turn is not the one to join. */
const CANNOT_JOIN_TURN = [
  /^Target run \S+ (?:was not found|has no root node|is \S+ and cannot be steered)\.$/,
  /^Provider thread \S+ has no active provider session for steering\.$/,
  /^No running provider turn found for active run \S+\.$/,
  /^Provider session \S+ is not active\.$/,
  /^Wait for (?:context compaction|sign-out) to finish before steering the thread\.$/,
  /cannot redirect an active run\. Stop it first, then send the message\.$/,
];

/**
 * The words a client is answered with for t3's refusal `orchestrationWords` of one of the queue's commands:
 * t3's own, but where they name what Consola's composer does not offer (t3's Continue, for a thread
 * a usage limit stopped) or an internal id (a run's, for a message that has just left the queue).
 */
export function hostRefusalWords(orchestrationWords: string): string {
  if (orchestrationWords === 'Continue the limited thread before resuming its queue.') {
    return USAGE_LIMIT_HOLDS_QUEUE;
  }
  if (/^(?:Run|Queued run) \S+ is not queued\.$/.test(orchestrationWords)) return NO_LONGER_QUEUED;
  if (CANNOT_JOIN_TURN.some((words) => words.test(orchestrationWords))) {
    return TURN_TAKES_NO_MESSAGE;
  }
  return orchestrationWords;
}
