import type { CloudSessionPass } from './cloudSession';
import {
  appsNotKeptWords,
  cutOffWords,
  RECORD_NOT_KEPT_WORDS,
  RECORD_NOT_SAVED_WORDS,
  RECORD_READING_WORDS,
  RECORD_SAVING_WORDS,
  RECORD_UNREADABLE_WORDS,
  recordReadRetryingWords,
  SHOWS_WHAT_WAS_SEEN_WORDS,
} from './cloudSessionMessages';

/*
 * A session's chat, as the page reads it: where its host is reached while it runs, how the
 * connection to it stands, the models the person may pick for the next message, where its images
 * may load from, and, once the session has ended, where the record of its conversation stands.
 * The connection and the record's reads are `services/sessionChat.ts`'s; the view is
 * `@consola/conversation-ui`'s, which `ui/SessionChat.tsx` mounts.
 */

/**
 * The origins a conversation's images may load from: none. An agent's answer can name any image,
 * and fetching one can carry data out in its address, so the view draws each as a link instead
 * (`@consola/conversation-ui`, "Images load only from allowed origins"). The page's content
 * security policy lists the same origins (`contentSecurity.ts`).
 */
export const CONVERSATION_IMAGE_ORIGINS: readonly string[] = [];

/**
 * Whether the chat takes the pass's address as the session gateway's (`apps/session-gateway`),
 * so the client refuses one that does not name this very session before it sends a pass. The API
 * says where the address leads (`via`), and the page never reads it from the address. Only its
 * `host`, a session host's own address with no gateway in front, drops that check: anything else
 * keeps it, so the check fails closed.
 */
export function throughGateway(pass: Pick<CloudSessionPass, 'via'>): boolean {
  return pass.via !== 'host';
}

/**
 * How the chat's connection to the session's host stands: its first attempt under way, up, the
 * last attempt failed and another follows by itself (`retrying`), or stopped until the person
 * tries again (`blocked`: the host refused the pass, or its address). `words` are the client's
 * sentence for the failure, which names the host by the page's label, never its address. `none`:
 * there is no host to reach any more, as the session has ended, and its conversation is read
 * from its record.
 */
export type ChatConnection =
  | { kind: 'connecting' }
  | { kind: 'connected' }
  | { kind: 'retrying'; words: string }
  | { kind: 'blocked'; words: string }
  | { kind: 'none' };

/** Why a sealed record is not whole (`@consola/runner-protocol`'s cut-off reasons). */
export type RecordCutOff = 'copy-fell-behind' | 'too-large' | 'unfinished';

/**
 * Where an ended session's record stands, as the chat's client says it
 * (`conversation-client`'s `ConversationRecordState`, read as far as the page words it). The
 * client's state is handed in as it is, so a kind or a cut-off reason it gains that this does not
 * name fails the typecheck until the page words it.
 */
export type RecordStanding =
  /** The session runs: its host is the source. */
  | { readonly kind: 'not-read' }
  /** Ended, and the record is read again until it is sealed: its last answer and failure. */
  | {
      readonly kind: 'waiting';
      readonly answer: 'none' | 'copying' | null;
      readonly error: string | null;
    }
  /** The reads stopped and the record was never sealed: no part kept (`none`), or half. */
  | { readonly kind: 'never-kept'; readonly answer: 'none' | 'copying' }
  /** The reads stopped, the last one with no answer. */
  | { readonly kind: 'unavailable'; readonly error: string }
  /** Sealed, but it cannot be read; the reason names a field, never what it held. */
  | { readonly kind: 'unreadable'; readonly reason: string }
  /** Sealed and read: whole (`cutOff` null) or not, and the app views it left out. */
  | {
      readonly kind: 'sealed';
      readonly cutOff: RecordCutOff | null;
      readonly droppedAppDocuments: readonly unknown[];
    };

/**
 * Where an ended session's record stands, as far as its MCP app documents go: sealed, with the
 * entries of the documents it keeps beside it (42.46, CON-214), or not yet. The client's state is
 * handed in as it is.
 */
export type KeptDocumentsStanding =
  | { readonly kind: Exclude<RecordStanding['kind'], 'sealed'> }
  | {
      readonly kind: 'sealed';
      readonly appDocuments: ReadonlyArray<{ readonly attachmentId: string }>;
    };

/**
 * The attachment ids of the MCP app documents a sealed record keeps (42.45, CON-213), the only
 * ones the API gives an address for, as one string: equal for equal lists, so the view makes its
 * app host anew only when they change, once, as the record seals. Null before it is sealed. A
 * U+0000 parts them, since no kept id holds one (the record's reader refuses it).
 */
export function keptAppDocumentsOf(record: KeptDocumentsStanding | undefined): string | null {
  if (record?.kind !== 'sealed') return null;
  return record.appDocuments.map((entry) => entry.attachmentId).join(KEPT_SEPARATOR);
}

/** The ids `keptAppDocumentsOf` put together, apart again: none before the record is sealed. */
export function keptAppDocumentIds(kept: string | null): ReadonlySet<string> {
  return new Set(kept === null || kept === '' ? [] : kept.split(KEPT_SEPARATOR));
}

const KEPT_SEPARATOR = '\u0000';

/**
 * What a chat has of its conversation, which the run's page lays itself out by: a conversation
 * to show (`shown`); one on its way (`coming`), so the page holds the chat's place for it rather
 * than draw the run's request and outcome, which it would replace a moment later; or none for now
 * (`not-coming`), so the page says what it knows of the run around the chat.
 */
export type ConversationShowing = 'shown' | 'coming' | 'not-coming';

/**
 * Whether a chat's conversation shows, is on its way or is not, from whether it has one to show
 * and where an ended session's record stands. It is on its way while nothing has been read yet (a
 * running session's host, or a record not read yet) and while the record's first read waits for
 * its answer. A record the API is still saving, a read that failed and is tried again, and one
 * that will never show are not: they can take minutes, or for ever.
 */
export function conversationShowingOf(
  shown: boolean,
  record: RecordStanding | undefined,
): ConversationShowing {
  if (shown) return 'shown';
  if (record === undefined || record.kind === 'not-read') return 'coming';
  if (record.kind === 'waiting' && record.answer === null && record.error === null) return 'coming';
  return 'not-coming';
}

/**
 * What the page says above an ended session's conversation of where its record stands: a line
 * while it is read (`reading`), one that says the record is not all there or not there at all
 * (`problem`, with Try again when reading again could change it), or a note that what shows is
 * not the whole conversation (`note`). Null when there is nothing to say: the session runs, or
 * its whole record shows.
 */
export type RecordNotice = {
  readonly tone: 'reading' | 'note' | 'problem';
  readonly words: string;
  /** Whether reading the record again (`readRecordNow`) could change what it says. */
  readonly retry: boolean;
  /** The reason Consola or the reader gave for a record it cannot read: a field, not its text. */
  readonly detail: string | null;
};

/**
 * The notice for where an ended session's record stands. `shown` says where what the page shows
 * came from (`ConversationState.projectionFrom`): a page that followed the session live keeps
 * what it saw until a record holds as much, so a record that never came, or came cut short of it,
 * leaves the live view on screen, and the words say so.
 */
export function recordNoticeOf(
  record: RecordStanding,
  shown: 'host' | 'record' | null,
): RecordNotice | null {
  const seenLive = shown === 'host';
  const withSeen = (words: string) => (seenLive ? `${words} ${SHOWS_WHAT_WAS_SEEN_WORDS}` : words);
  const notice = (
    tone: RecordNotice['tone'],
    words: string,
    retry = false,
    detail: string | null = null,
  ): RecordNotice => ({ tone, words, retry, detail });
  switch (record.kind) {
    case 'not-read':
      return null;
    case 'waiting':
      if (record.error !== null) return notice('reading', recordReadRetryingWords(record.error));
      return notice('reading', record.answer === null ? RECORD_READING_WORDS : RECORD_SAVING_WORDS);
    case 'never-kept':
      return notice(
        'problem',
        withSeen(record.answer === 'none' ? RECORD_NOT_KEPT_WORDS : RECORD_NOT_SAVED_WORDS),
        true,
      );
    case 'unavailable':
      return notice('problem', withSeen(record.error), true);
    case 'unreadable':
      return notice('problem', withSeen(RECORD_UNREADABLE_WORDS), false, record.reason);
    case 'sealed': {
      const parts = [
        record.cutOff === null ? null : cutOffWords(record.cutOff, seenLive),
        record.droppedAppDocuments.length === 0
          ? null
          : appsNotKeptWords(record.droppedAppDocuments.length),
      ].filter((part) => part !== null);
      return parts.length === 0 ? null : notice('note', parts.join(' '));
    }
  }
}
