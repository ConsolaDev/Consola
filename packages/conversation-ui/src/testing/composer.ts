/**
 * The composer's fixtures: a thread with a run in some state, the runtime requests a turn waits
 * on, a queued message, and a runner that records each command and answers as a test says.
 */
import {
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
} from '@consola/conversation';
import type {
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import type { ComposerCommand } from '@consola/conversation-client/operations';

import type { ItemOf } from '../items/messages.tsx';
import {
  FIXTURE_AT,
  FIXTURE_THREAD,
  ITEM_FIXTURES,
  itemBase,
  projectionOf,
  userMessage,
} from './items.ts';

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

/** A message of `text` waiting for the running turn to end. */
export const queuedMessage = (
  id: string,
  ordinal: number,
  text: string,
): ItemOf<'user_message'> => ({
  ...userMessage(id, ordinal, text),
  ...itemBase(id, ordinal, 'pending'),
  type: 'user_message',
  inputIntent: 'queued_turn',
});

export const APPROVAL = ITEM_FIXTURES.approval_request;
export const QUESTIONS = ITEM_FIXTURES.user_input_request;

/** The thread holding `items`, with `runs` and the provider's `requests`. */
export function threadWith(
  items: readonly OrchestrationV2TurnItem[],
  {
    runs = [],
    requests = [],
  }: {
    readonly runs?: readonly OrchestrationV2Run[];
    readonly requests?: readonly OrchestrationV2RuntimeRequest[];
  } = {},
): OrchestrationV2ThreadProjection {
  return { ...projectionOf(items), runs: [...runs], runtimeRequests: [...requests] };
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
