/**
 * The composer's fixtures: a thread with a run in some state, the runtime requests a turn waits
 * on, a queued message, and a runner that records each command and answers as a test says.
 */
import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
} from '@consola/conversation';
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import type { ComposerCommand } from '@consola/conversation-client/operations';

import { FIXTURE_AT, FIXTURE_THREAD, ITEM_FIXTURES, projectionOf } from './items.ts';

export const RUN_ID = RunId.make('run-sprocket-1');

/** The thread's first run, in `status`. */
export const runOf = (status: OrchestrationV2Run['status'], id = RUN_ID): OrchestrationV2Run => ({
  id,
  threadId: FIXTURE_THREAD,
  ordinal: 1,
  providerInstanceId: ProviderInstanceId.make('claude'),
  modelSelection: { instanceId: ProviderInstanceId.make('claude'), model: 'claude-sonnet-4-6' },
  providerThreadId: null,
  userMessageId: MessageId.make('message-sprocket-1'),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: FIXTURE_AT,
  startedAt: FIXTURE_AT,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
});

/** The provider's request `id`, in `status`, answerable as `capability` says. */
export const runtimeRequestOf = (
  id: string,
  status: OrchestrationV2RuntimeRequest['status'] = 'pending',
  capability: OrchestrationV2RuntimeRequest['responseCapability'] = {
    type: 'live',
    providerSessionId: ProviderSessionId.make('provider-session-sprocket'),
  },
): OrchestrationV2RuntimeRequest => ({
  id: RuntimeRequestId.make(id),
  nodeId: NodeId.make('node-sprocket-1'),
  providerTurnId: null,
  nativeRequestRef: null,
  kind: 'command',
  status,
  responseCapability: capability,
  createdAt: FIXTURE_AT,
  resolvedAt: null,
});

/** A message the person queued, as the host holds one: a queued run and its message. */
export interface QueuedFixture {
  readonly run: OrchestrationV2Run;
  readonly message: OrchestrationV2ConversationMessage;
}

/**
 * A message of `text` waiting for the running turn to end: the queued run `id` (the `ordinal`th of
 * the thread, held by a stop when `held`) and its message. Like the host's, it has no turn item
 * until its turn starts.
 */
export const queuedMessage = (
  id: string,
  ordinal: number,
  text: string,
  held = false,
): QueuedFixture => {
  const runId = RunId.make(id);
  const messageId = MessageId.make(`message-${id}`);
  return {
    run: {
      ...runOf('queued', runId),
      ordinal,
      userMessageId: messageId,
      startedAt: null,
      ...(held ? { queueHeld: true } : {}),
    },
    message: {
      id: messageId,
      threadId: FIXTURE_THREAD,
      runId,
      nodeId: null,
      role: 'user',
      text,
      attachments: [],
      streaming: false,
      createdAt: FIXTURE_AT,
      updatedAt: FIXTURE_AT,
      createdBy: 'user',
      creationSource: 'web',
    },
  };
};

export const APPROVAL = ITEM_FIXTURES.approval_request;
export const QUESTIONS = ITEM_FIXTURES.user_input_request;

/** The thread holding `items`, with `runs`, the provider's `requests` and the `queued` messages. */
export function threadWith(
  items: readonly OrchestrationV2TurnItem[],
  {
    runs = [],
    requests = [],
    queued = [],
  }: {
    readonly runs?: readonly OrchestrationV2Run[];
    readonly requests?: readonly OrchestrationV2RuntimeRequest[];
    readonly queued?: readonly QueuedFixture[];
  } = {},
): OrchestrationV2ThreadProjection {
  return {
    ...projectionOf(items),
    runs: [...runs, ...queued.map((message) => message.run)],
    runtimeRequests: [...requests],
    messages: queued.map((message) => message.message),
  };
}

/**
 * The thread whose first turn runs on a provider that takes messages in it, with `queued` behind:
 * a running run, its provider turn and the session's capabilities, each as `change` says.
 */
export function runningThread(
  queued: readonly QueuedFixture[],
  change: {
    readonly items?: readonly OrchestrationV2TurnItem[] | undefined;
    readonly runStatus?: OrchestrationV2Run['status'] | undefined;
    /** `none`: the run reads as running, and its CLI has not started the turn yet. */
    readonly turnStatus?: 'running' | 'completed' | 'none' | undefined;
    readonly steers?: boolean | undefined;
    readonly steersDuringCompaction?: boolean | undefined;
  } = {},
): OrchestrationV2ThreadProjection {
  const attemptId = RunAttemptId.make('attempt-sprocket-1');
  const providerThreadId = ProviderThreadId.make('provider-thread-sprocket');
  const sessionId = ProviderSessionId.make('provider-session-sprocket');
  const run = {
    ...runOf(change.runStatus ?? 'running'),
    activeAttemptId: attemptId,
    providerThreadId,
  };
  const items = (change.items ?? []).map((item) => ({ ...item, runId: RUN_ID }));
  // Only what the composer reads of each: a whole session, thread and turn would say no more.
  const partial = (value: unknown) => value as never;
  return {
    ...threadWith(items, { runs: [run], queued }),
    providerThreads: [
      partial({ id: providerThreadId, appThreadId: FIXTURE_THREAD, providerSessionId: sessionId }),
    ],
    providerSessions: [
      partial({
        id: sessionId,
        status: 'running',
        capabilities: {
          turns: {
            supportsInterrupt: true,
            supportsActiveSteering: change.steers ?? true,
            supportsSteeringByInterruptRestart: false,
            activeSteeringDuringCompaction: change.steersDuringCompaction ?? false,
          },
        },
      }),
    ],
    providerTurns:
      change.turnStatus === 'none'
        ? []
        : [
            partial({
              runAttemptId: attemptId,
              providerThreadId,
              status: change.turnStatus ?? 'running',
            }),
          ],
  };
}

/** A runner that records every command, and answers each as `answer` says (by default, taken). */
export function recordingRunner(
  answer: (command: ComposerCommand) => Promise<{ readonly sequence: number }> = async () => ({
    sequence: 1,
  }),
) {
  const commands: ComposerCommand[] = [];
  const run = (command: ComposerCommand): Promise<{ readonly sequence: number }> => {
    commands.push(command);
    return answer(command);
  };
  return { commands, run };
}

/** The provider's own thread, which says whose agent runs the fixtures' thread: Claude's. */
export const CLAUDE_THREAD: OrchestrationV2ProviderThread = {
  id: ProviderThreadId.make('provider-thread-sprocket'),
  driver: ProviderDriverKind.make('claudeAgent'),
  providerInstanceId: ProviderInstanceId.make('claude'),
  providerSessionId: null,
  appThreadId: FIXTURE_THREAD,
  ownerNodeId: null,
  nativeThreadRef: null,
  nativeConversationHeadRef: null,
  status: 'idle',
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  pendingBackgroundTasks: [],
  contextUsage: null,
  nativeMetadata: null,
  goal: null,
  createdAt: FIXTURE_AT,
  updatedAt: FIXTURE_AT,
};

/** The person's message, as the thread holds it apart from its item. */
export const messageOf = (
  id: string,
  text: string,
  over: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage => ({
  id: MessageId.make(id),
  threadId: FIXTURE_THREAD,
  runId: RUN_ID,
  nodeId: null,
  role: 'user',
  text,
  attachments: [],
  streaming: false,
  createdAt: FIXTURE_AT,
  updatedAt: FIXTURE_AT,
  createdBy: 'user',
  creationSource: 'web',
  ...over,
});
