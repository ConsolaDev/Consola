import { RunId } from '@consola/conversation';
import type { ModelSelection, OrchestrationV2ThreadProjection } from '@consola/conversation';
import { describe, expect, it, vi } from 'vitest';
import type { SessionConversation } from '../../services/sessionConversation';
import { CANNOT_SEND_AGAIN, sendAgain } from './sendAgain';

const RUN = RunId.make('run-1');

/** A thread with one failed run and its message, as far as sending it again reads one. */
function threadWith(createdBy: 'user' | 'agent'): OrchestrationV2ThreadProjection {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only what resendCommand reads
  return {
    thread: { id: 'thread-1' },
    runs: [{ id: RUN, userMessageId: 'message-1' }],
    messages: [
      { id: 'message-1', role: 'user', createdBy, text: 'Fix the catalog page', attachments: [] },
    ],
  } as unknown as OrchestrationV2ThreadProjection;
}

function conversation(projection: OrchestrationV2ThreadProjection | null) {
  const runCommand = vi.fn<SessionConversation['runCommand']>(async () => ({ sequence: 1 }));
  const held = {
    view: () => ({ conversation: projection === null ? null : { stream: { projection } } }),
    runCommand,
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the view's projection is read
  return { runCommand, held: held as unknown as Pick<SessionConversation, 'view' | 'runCommand'> };
}

describe('sending a failed message again', () => {
  it("sends the run's own message as a new one, on the thread's model", async () => {
    const { held, runCommand } = conversation(threadWith('user'));
    await sendAgain(held, RUN, undefined);
    expect(runCommand).toHaveBeenCalledTimes(1);
    const [command] = runCommand.mock.calls[0];
    expect(command).toMatchObject({
      type: 'send-message',
      input: { threadId: 'thread-1', message: { text: 'Fix the catalog page' } },
    });
    expect(command).not.toHaveProperty('input.modelSelection');
    expect(command).not.toHaveProperty('input.message.messageId', 'message-1');
  });

  it('goes to the model the person picked for the next message', async () => {
    const { held, runCommand } = conversation(threadWith('user'));
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- passed through as it is
    const picked = { instanceId: 'harness-personal', model: 'opus' } as unknown as ModelSelection;
    await sendAgain(held, RUN, picked);
    expect(runCommand.mock.calls[0][0]).toHaveProperty('input.modelSelection', picked);
  });

  it('says so, and sends nothing, when the message is not the person’s or not there', async () => {
    for (const projection of [threadWith('agent'), null]) {
      const { held, runCommand } = conversation(projection);
      await expect(sendAgain(held, RUN, undefined)).rejects.toThrow(CANNOT_SEND_AGAIN);
      expect(runCommand).not.toHaveBeenCalled();
    }
  });

  it('fails with what refused it', async () => {
    const { held, runCommand } = conversation(threadWith('user'));
    runCommand.mockRejectedValue(new Error('The conversation has ended.'));
    await expect(sendAgain(held, RUN, undefined)).rejects.toThrow('The conversation has ended.');
  });
});
