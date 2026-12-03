import type { RunId } from '@consola/conversation';
import { resendCommand } from '@consola/conversation-ui';
import type { SessionConversation } from '../../services/sessionConversation';

/** What Resend message says of a message that is not the person's, or no longer in the thread. */
export const CANNOT_SEND_AGAIN = "That message can't be sent again from here.";

/** Sends a failed run's own message again, on the model the next message would go to. */
export async function sendAgain(
  conversation: Pick<SessionConversation, 'view' | 'runCommand'>,
  runId: RunId,
  modelSelection: ReturnType<SessionConversation['modelSelection']>,
): Promise<void> {
  // Read at the press: the thread may have moved on since the row was drawn.
  const projection = conversation.view().conversation?.stream.projection ?? null;
  const command = projection === null ? null : resendCommand(projection, runId);
  if (command === null) throw new Error(CANNOT_SEND_AGAIN);
  await conversation.runCommand({
    ...command,
    input: {
      ...command.input,
      ...(modelSelection === undefined ? {} : { modelSelection }),
    },
  });
}
