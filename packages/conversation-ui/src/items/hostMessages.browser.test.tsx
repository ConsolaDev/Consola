/**
 * A message the host dispatched itself is never drawn as the person's own: it says Consola sent
 * it, or what the embedding app says it is, with the app's lead as text and the message's own text
 * folded; the app is told which one opens the thread.
 */
import { MessageId } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import { HOST_MESSAGE_PREFIX } from '../composer/facts.ts';
import { assistantMessage, projectionOf, userMessage } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import type { HostMessage } from './hostMessages.ts';

const hostMessage = (id: string, ordinal: number, text: string) => ({
  ...userMessage(id, ordinal, text),
  messageId: MessageId.make(`${HOST_MESSAGE_PREFIX}message:thread-1:${id}`),
});

const PROMPT = hostMessage('agent-run-prompt', 0, '# Your role\n\nYou are the orchestrator.');
const ANSWER = assistantMessage('answer', 1, 'Today is Tuesday.');
const REPORT = hostMessage('report-1', 2, 'Report from agent `review`: no findings.');
const PERSON = userMessage('person', 3, 'Thanks!');

const rowOf = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll<HTMLElement>('.cui-user-message')].find((row) =>
    row.textContent?.includes(text),
  );

describe("a host's messages", () => {
  it('say Consola sent them, and a person’s message names no sender', async () => {
    const { container } = await render(
      <ConversationTimeline projection={projectionOf([PROMPT, ANSWER, REPORT, PERSON])} />,
    );
    await frames();
    const prompt = rowOf(container, 'You are the orchestrator.');
    expect(prompt?.dataset.sender).toBe('host');
    expect(prompt?.querySelector('.cui-item-detail')?.textContent).toBe('Sent by Consola');
    expect(rowOf(container, 'no findings')?.dataset.sender).toBe('host');
    const person = rowOf(container, 'Thanks!');
    expect(person?.dataset.sender).toBeUndefined();
    expect(person?.querySelector('.cui-item-detail')).toBeNull();
  });

  it('are drawn as the app says, the first one told it opens the thread', async () => {
    const asked: HostMessage[] = [];
    const { container } = await render(
      <ConversationTimeline
        hostMessages={(message) => {
          asked.push(message);
          return message.first
            ? {
                sender: 'Mentioned in Slack',
                lead: '<b>hi!</b> What day is today?',
                fold: 'What the orchestrator was told',
              }
            : undefined;
        }}
        projection={projectionOf([PROMPT, ANSWER, REPORT, PERSON])}
      />,
    );
    await frames();
    expect(asked.map((message) => [message.messageId, message.first])).toEqual(
      expect.arrayContaining([
        [PROMPT.messageId, true],
        [REPORT.messageId, false],
      ]),
    );
    // The person's own message is never asked about.
    expect(asked.some((message) => message.messageId === PERSON.messageId)).toBe(false);

    const prompt = rowOf(container, 'What day is today?');
    expect(prompt?.querySelector('.cui-item-detail')?.textContent).toBe('Mentioned in Slack');
    // The lead is text, never markup.
    const lead = prompt?.querySelector('.cui-message-lead');
    expect(lead?.textContent).toBe('<b>hi!</b> What day is today?');
    expect(lead?.querySelector('b')).toBeNull();
    // The message's own text stays reachable, folded.
    const fold = prompt?.querySelector('details');
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector('summary')?.textContent).toBe('What the orchestrator was told');
    expect(fold?.textContent).toContain('You are the orchestrator.');

    // A host's message the app says nothing of keeps the view's own way.
    const report = rowOf(container, 'no findings');
    expect(report?.querySelector('.cui-item-detail')?.textContent).toBe('Sent by Consola');
    expect(report?.querySelector('details')).toBeNull();
  });
});
