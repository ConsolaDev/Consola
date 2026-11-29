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

/** A session's first label on the session gateway: its id, a dash and the API's 20-hex tag. */
const GATEWAY_LABEL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{20}$/;

/**
 * Whether the address a pass names is the session gateway's (`<session id>-<tag>.sessions.…`,
 * `apps/session-gateway`), rather than a sandbox's own. The API's pass answer does not say, so the
 * page reads it from the address: a first label that names a session as the gateway does, under
 * at least one more. The client then checks that the label names this very session, and refuses
 * any other before a pass is sent. A sandbox's own address (`127.0.0.1:<port>` in development, a
 * provider's `<port>-<id>.<domain>`) never has such a label.
 */
export function isGatewayAddress(hostUrl: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(hostUrl).hostname;
  } catch {
    return false;
  }
  const [first, ...rest] = hostname.split('.');
  return rest.length > 0 && first !== undefined && GATEWAY_LABEL.test(first);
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

/** A model the next message may run on: one the session's harness offers, by its slug. */
export type ModelChoice = { slug: string; name: string };

/**
 * The model the picker shows: the person's pick while the harness still offers it, else the
 * thread's own, else none (the thread has not loaded, or its model is not one offered).
 */
export function shownModel(
  choices: readonly ModelChoice[],
  picked: string | null,
  threadModel: string | null,
): string | null {
  const offered = (slug: string | null) => slug !== null && choices.some((c) => c.slug === slug);
  if (offered(picked)) return picked;
  if (offered(threadModel)) return threadModel;
  return null;
}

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
