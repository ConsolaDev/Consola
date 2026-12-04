/**
 * What the message box holds, which an app may keep itself (`ConversationComposer`'s `draft` and
 * `onDraftChange`): the text, the files attached to it, and the last message sent from it that
 * the host has not confirmed, as the very command that was sent. An app that unmounts the view (the desktop does on every tab
 * switch) keeps both per session, so the text survives, and sending it again after a lost
 * confirmation (the 60-second timeout, a refusal) still sends the same command and ids.
 *
 * Every change is an updater (`DraftUpdate`), as React's `setState` takes one: a send that settles
 * after its view unmounted updates the draft the app holds then, not the one it held at the send.
 */
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from '@consola/conversation';
import type {
  AttachmentToUpload,
  StartThreadTurnInput,
} from '@consola/conversation-client/operations';

/**
 * A file attached to the message: the file itself, as the page holds it (a `File` is a `Blob` with
 * a name), what it is sent as, and the upload's id, made as it is attached and kept with it, so a
 * message sent again uploads nothing the host already stored.
 */
export interface ComposerAttachment {
  readonly uploadId: string;
  readonly file: Blob;
  readonly type: 'image' | 'file';
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

/** `attachment` as `conversation-client` uploads it: its bytes read a chunk at a time. */
export const toUpload = (attachment: ComposerAttachment): AttachmentToUpload => ({
  uploadId: attachment.uploadId,
  type: attachment.type,
  name: attachment.name,
  mimeType: attachment.mimeType,
  sizeBytes: attachment.sizeBytes,
  read: async (offset, length) =>
    new Uint8Array(await attachment.file.slice(offset, offset + length).arrayBuffer()),
});

/** A message the host has not confirmed: the command as it was sent, and why, once it failed. */
export interface UnconfirmedMessage {
  /** The text sent, trimmed: sending the box's text again while it is the same resends this. */
  readonly text: string;
  /** The uploads it carried, in order: the same text with other attachments is a new message. */
  readonly attachmentIds: readonly string[];
  readonly command: StartThreadTurnInput;
  /** What refused it, or null while it is on its way (or once the person typed since). */
  readonly reason: string | null;
  /**
   * The host did not send it into the running turn, which takes no more messages. It keeps that
   * answer by the command's id, so sending the text again makes a new message. Any other failure
   * may have been taken, and keeps its ids.
   */
  readonly steerRefused?: boolean | undefined;
  /** True from its send until the host took or refused it: the box is read-only meanwhile. */
  readonly onItsWay?: boolean;
}

export interface ComposerDraft {
  /** What the message box holds, as typed. */
  readonly text: string;
  /** The files attached to the message, in the order they were attached. */
  readonly attachments: readonly ComposerAttachment[];
  readonly unconfirmed: UnconfirmedMessage | null;
  /**
   * `/clear` armed it (CON-262, t3's fresh session): the next message is sent with
   * `freshContext: true`, so the harness starts a new context in the same thread.
   */
  readonly freshContext?: true;
}

export type DraftUpdate = (current: ComposerDraft) => ComposerDraft;

export const EMPTY_DRAFT: ComposerDraft = { text: '', attachments: [], unconfirmed: null };

/** Whether `draft` holds nothing: no text, no attachment and no message on its way. */
export const isEmptyDraft = (draft: ComposerDraft): boolean =>
  draft.text === '' &&
  draft.attachments.length === 0 &&
  draft.unconfirmed === null &&
  draft.freshContext !== true;

/** `/clear`, chosen or sent alone: the next message starts a fresh context (t3's arm). */
export const armedFresh: DraftUpdate = (current) => ({ ...current, freshContext: true });

/** The banner's undo: the next message goes on in the current context. */
export const disarmedFresh: DraftUpdate = (current) => {
  const { freshContext: _armed, ...rest } = current;
  return rest;
};

/** The last refusal is no longer said, once the person changed what they will send. */
const unsaid = (unconfirmed: UnconfirmedMessage | null) =>
  unconfirmed === null || unconfirmed.reason === null
    ? unconfirmed
    : { ...unconfirmed, reason: null };

/** The person typed: the text changes, and the last refusal is no longer said. */
export const typed =
  (text: string): DraftUpdate =>
  (current) => ({ ...current, text, unconfirmed: unsaid(current.unconfirmed) });

/** The person attached `attachments`: they join the message, after the ones already there. */
export const attached =
  (attachments: readonly ComposerAttachment[]): DraftUpdate =>
  (current) => ({
    ...current,
    attachments: [...current.attachments, ...attachments],
    unconfirmed: unsaid(current.unconfirmed),
  });

/** The person removed the attachment `uploadId` from the message. */
export const detached =
  (uploadId: string): DraftUpdate =>
  (current) => ({
    ...current,
    attachments: current.attachments.filter((attachment) => attachment.uploadId !== uploadId),
    unconfirmed: unsaid(current.unconfirmed),
  });

/** Whether `attachments` are the ones `unconfirmed` carried, in the same order. */
export const carriesAttachments = (
  unconfirmed: UnconfirmedMessage,
  attachments: readonly ComposerAttachment[],
): boolean =>
  unconfirmed.attachmentIds.length === attachments.length &&
  unconfirmed.attachmentIds.every((id, index) => attachments[index]?.uploadId === id);

/** `sending` is on its way. */
export const sent =
  (sending: UnconfirmedMessage): DraftUpdate =>
  (current) => ({ ...current, unconfirmed: { ...sending, reason: null, onItsWay: true } });

/**
 * Whether a message sent from `draft` is on its way: the host has neither taken nor refused it.
 * Its confirmation empties the box only of the very text sent, so an app that puts text into a
 * draft it holds keeps that text apart meanwhile, and adds it once this is false again.
 */
export const messageOnItsWay = (draft: ComposerDraft): boolean =>
  draft.unconfirmed?.onItsWay === true;

const isFor = (current: ComposerDraft, sending: UnconfirmedMessage) =>
  current.unconfirmed?.command.commandId === sending.command.commandId;

/**
 * The host took `sending`: the box empties, of its text unless the person has typed something
 * else since, and of the attachments it carried.
 */
export const confirmed =
  (sending: UnconfirmedMessage): DraftUpdate =>
  (current) => {
    if (!isFor(current, sending)) return current;
    const sentIds = new Set(sending.attachmentIds);
    return {
      text: current.text.trim() === sending.text ? '' : current.text,
      attachments: current.attachments.filter((attachment) => !sentIds.has(attachment.uploadId)),
      unconfirmed: null,
      // The arm a message carried is spent; one made while it was on its way is the next one's.
      ...(current.freshContext === true && sending.command.freshContext !== true
        ? { freshContext: true as const }
        : {}),
    };
  };

/** `sending` was not confirmed, for `reason`: it stays, to be sent again as it was. */
export const refused =
  (sending: UnconfirmedMessage, reason: string, steerRefused = false): DraftUpdate =>
  (current) =>
    isFor(current, sending) && current.unconfirmed !== null
      ? {
          ...current,
          unconfirmed: { ...current.unconfirmed, reason, steerRefused, onItsWay: false },
        }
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
