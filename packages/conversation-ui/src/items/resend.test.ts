import { RunId } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import { HOST_MESSAGE_PREFIX } from '../composer/facts.ts';
import { messageOf, RUN_ID, runOf } from '../testing/composer.ts';
import { FIXTURE_THREAD, projectionOf } from '../testing/items.ts';
import { resendCommand } from './resend.ts';

const MESSAGE = 'message-sprocket-1';

const thread = (message: ReturnType<typeof messageOf> | null) => ({
  ...projectionOf([]),
  runs: [{ ...runOf('failed'), ...(message === null ? {} : { userMessageId: message.id }) }],
  messages: message === null ? [] : [message],
});

describe('resendCommand', () => {
  it("sends the run's own message again as a new one, with what the host already stores", () => {
    const attachments = [
      { type: 'file', id: 'log', name: 'run.log', mimeType: 'text/plain', sizeBytes: 12 },
    ] as const;
    const context = { version: 1, records: [] } as const;
    const command = resendCommand(
      thread(messageOf(MESSAGE, 'Fix it.', { attachments, context })),
      RUN_ID,
    );
    expect(command).toMatchObject({
      type: 'send-message',
      input: {
        threadId: FIXTURE_THREAD,
        dispatchMode: 'start',
        message: { role: 'user', text: 'Fix it.', attachments, context },
      },
    });
    expect(command?.input.message.messageId).not.toBe(MESSAGE);
    const again = resendCommand(thread(messageOf(MESSAGE, 'Fix it.')), RUN_ID);
    expect(again?.input.commandId).not.toBe(command?.input.commandId);
  });

  it('sends nothing when there is no message to send', () => {
    expect(resendCommand(thread(null), RUN_ID)).toBeNull();
    expect(
      resendCommand(thread(messageOf(MESSAGE, 'Fix it.')), RunId.make('run-other')),
    ).toBeNull();
    expect(resendCommand(thread(messageOf(MESSAGE, '  ')), RUN_ID)).toBeNull();
  });

  it.each([
    ['an agent', messageOf(MESSAGE, 'Report.', { createdBy: 'agent' })],
    ['the host', messageOf(`${HOST_MESSAGE_PREFIX}prompt`, 'You are the orchestrator.')],
    [
      'an MCP app',
      messageOf(MESSAGE, 'From the app.', {
        context: { version: 1, app: { server: 'sprocket', appId: 'board' }, records: [] },
      } as never),
    ],
  ])('never sends again what %s said', (_who, message) => {
    expect(resendCommand(thread(message), RUN_ID)).toBeNull();
  });
});
