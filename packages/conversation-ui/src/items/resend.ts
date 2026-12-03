/**
 * Sending a failed run's message again: the command that does, read from the thread's projection.
 * It is a new message with ids of its own (the first one is in the thread, and stays), carrying
 * what the person sent: its text, its context and its attachments, which the host already stores.
 */
import type { ComposerCommand } from '@consola/conversation-client/operations';
import type { OrchestrationV2ThreadProjection, RunId } from '@consola/conversation';

import { newCommandId, newMessageId } from '../composer/ids.ts';
import { isHostMessageId } from './hostMessages.ts';

type SendMessage = Extract<ComposerCommand, { readonly type: 'send-message' }>;

/**
 * The command that sends `runId`'s own message again, or null when there is none to send: the run
 * or its message is not in the projection, or the message is not the person's (the host's, an
 * agent's, an MCP app's), which only its sender may say again.
 */
export function resendCommand(
  projection: OrchestrationV2ThreadProjection,
  runId: RunId,
): SendMessage | null {
  const run = projection.runs.find((candidate) => candidate.id === runId);
  if (run === undefined) return null;
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  if (
    message === undefined ||
    message.role !== 'user' ||
    message.createdBy !== 'user' ||
    message.context?.app !== undefined ||
    isHostMessageId(message.id) ||
    (message.text.trim() === '' && message.attachments.length === 0)
  ) {
    return null;
  }
  return {
    type: 'send-message',
    input: {
      threadId: projection.thread.id,
      commandId: newCommandId(),
      message: {
        messageId: newMessageId(),
        role: 'user',
        text: message.text,
        attachments: message.attachments,
        ...(message.context === undefined ? {} : { context: message.context }),
      },
      dispatchMode: 'start',
    },
  };
}
