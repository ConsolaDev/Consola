/**
 * What the message box holds, which an app may keep itself (`ConversationComposer`'s `draft` and
 * `onDraftChange`): the text, and the last message sent from it that the host has not confirmed,
 * as the very command that was sent. An app that unmounts the view (the desktop does on every tab
 * switch) keeps both per session, so the text survives, and sending it again after a lost
 * confirmation (the 60-second timeout, a refusal) still sends the same command and ids.
 *
 * Every change is an updater (`DraftUpdate`), as React's `setState` takes one: a send that settles
 * after its view unmounted updates the draft the app holds then, not the one it held at the send.
 */
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from '@consola/conversation';
import type { StartThreadTurnInput } from '@consola/conversation-client/operations';

/** A message the host has not confirmed: the command as it was sent, and why, once it failed. */
export interface UnconfirmedMessage {
  /** The text sent, trimmed: sending the box's text again while it is the same resends this. */
  readonly text: string;
  readonly command: StartThreadTurnInput;
  /** What refused it, or null while it is on its way (or once the person typed since). */
  readonly reason: string | null;
}

export interface ComposerDraft {
  /** What the message box holds, as typed. */
  readonly text: string;
  readonly unconfirmed: UnconfirmedMessage | null;
}

export type DraftUpdate = (current: ComposerDraft) => ComposerDraft;

export const EMPTY_DRAFT: ComposerDraft = { text: '', unconfirmed: null };

/** The person typed: the text changes, and the last refusal is no longer said. */
export const typed =
  (text: string): DraftUpdate =>
  (current) => ({
    text,
    unconfirmed:
      current.unconfirmed === null || current.unconfirmed.reason === null
        ? current.unconfirmed
        : { ...current.unconfirmed, reason: null },
  });

/** `sending` is on its way. */
export const sent =
  (sending: UnconfirmedMessage): DraftUpdate =>
  (current) => ({ ...current, unconfirmed: { ...sending, reason: null } });

const isFor = (current: ComposerDraft, sending: UnconfirmedMessage) =>
  current.unconfirmed?.command.commandId === sending.command.commandId;

/** The host took `sending`: the box empties, unless the person has typed something else since. */
export const confirmed =
  (sending: UnconfirmedMessage): DraftUpdate =>
  (current) =>
    isFor(current, sending)
      ? { text: current.text.trim() === sending.text ? '' : current.text, unconfirmed: null }
      : current;

/** `sending` was not confirmed, for `reason`: it stays, to be sent again as it was. */
export const refused =
  (sending: UnconfirmedMessage, reason: string): DraftUpdate =>
  (current) =>
    isFor(current, sending) && current.unconfirmed !== null
      ? { ...current, unconfirmed: { ...current.unconfirmed, reason } }
      : current;

/**
 * Why `text` (trimmed) cannot be sent at its length, or null when it can: t3's limit on a
 * message (`PROVIDER_SEND_TURN_MAX_INPUT_CHARS`), said before anything is sent, rather than a
 * socket frame too large for the host and a lost connection.
 */
export function tooLong(text: string): string | null {
  const excess = text.length - PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
  if (excess <= 0) return null;
  const limit = PROVIDER_SEND_TURN_MAX_INPUT_CHARS.toLocaleString('en-US');
  const over = excess.toLocaleString('en-US');
  return `This message is too long to send: it is ${over} ${excess === 1 ? 'character' : 'characters'} over the ${limit}-character limit. Shorten it, or split it into several messages.`;
}
