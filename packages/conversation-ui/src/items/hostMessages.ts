/**
 * Messages the host dispatched itself into a thread, by an id of its own (`HOST_MESSAGE_PREFIX`):
 * an agent run's prompt to its first agent, its reports of the agents that one dispatched, and a
 * person's follow-up it fenced. The thread records each as a user message, but no person in the
 * conversation wrote it, so the view never draws one as the person's own: it says Consola sent it,
 * or what the embedding app says it is (`HostMessagePresenter`).
 */
import { HOST_MESSAGE_PREFIX } from '../composer/facts.ts';

/** Who sent a host's message, when the app says nothing else of it. */
export const HOST_SENDER = 'Sent by Consola';

/** A message the host dispatched itself, as the app is asked about it. */
export interface HostMessage {
  /** The message's id (`consola-host:…`). */
  readonly messageId: string;
  /** Its text, as the thread holds it. */
  readonly text: string;
  /**
   * It opens the thread: no message comes before it. An agent run's first message is its prompt
   * (the host sends it before anything else), so an app can tell the prompt by this, never by its
   * words.
   */
  readonly first: boolean;
}

/** How the app has a host's message drawn. */
export interface HostMessagePresentation {
  /** Who or what it is from, over it, in place of "Sent by Consola" ("Mentioned in Slack"). */
  readonly sender: string;
  /**
   * What it stands for, drawn above it as plain text, never markup (a person's own words, or the
   * item it is about). Without it, nothing is drawn there.
   */
  readonly lead?: string | undefined;
  /**
   * The label of a fold that keeps the message's own text, closed until the person opens it
   * ("What the orchestrator was told"). Without it, the text is drawn as any message's is.
   */
  readonly fold?: string | undefined;
}

/** The app's answer for each host's message: how to draw it, or nothing for the view's own way. */
export type HostMessagePresenter = (message: HostMessage) => HostMessagePresentation | undefined;

/** Whether a message id is one the host dispatched itself. */
export const isHostMessageId = (messageId: string): boolean =>
  messageId.startsWith(HOST_MESSAGE_PREFIX);

/**
 * How a user message is drawn when the host sent it: the app's presentation, else "Sent by
 * Consola" over its text; `undefined` for a message the host did not send.
 */
export function hostPresentation(
  message: { readonly messageId: string; readonly text: string },
  firstMessageId: string | undefined,
  presenter: HostMessagePresenter | undefined,
): HostMessagePresentation | undefined {
  if (!isHostMessageId(message.messageId)) return undefined;
  const asked = presenter?.({
    messageId: message.messageId,
    text: message.text,
    first: message.messageId === firstMessageId,
  });
  return asked ?? { sender: HOST_SENDER };
}
