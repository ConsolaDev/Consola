import {
  isId,
  isRecord,
  isStorableText,
  isWholeNumber,
  read,
  refused,
  utf8Length,
} from './read.js';
import type { ReadResult } from './read.js';

/**
 * The frame of an ended session's record: what is kept of a cloud session's conversation once its
 * sandbox has gone. The record is one JSON object. Its `events` are the conversation's items,
 * which only a package that reads items opens (`@consola/conversation/conversationRecord`, which
 * builds on this file); every other field is the frame, defined here, so the sides that never
 * open an item (the runner, the cloud app, the session gateway) read, write and assemble a record
 * with nothing but this package. The frame holds ids, times, hashes, a policy's domains and a
 * reason: no item and no text of the conversation.
 *
 * Who writes each field:
 *
 * - the head (`format`, `version`, `threadId`, `startedAt`): the session's host, as it starts
 *   copying the record out (`conversationRecordHead`);
 * - `events`: the host, each as the session stores it;
 * - `appDocuments`: the host, each MCP app document as the session saves it;
 * - the end (`endedAt`, `cutOff`): whoever seals the record, never the host
 *   (`conversationRecordEnd`): the runner when the session ends, for whatever reason, crash
 *   included, or the cloud app for a record no runner sealed. A host that crashed writes no end,
 *   and its record still has one.
 *
 * `sealConversationRecord` puts the parts together, in the order they become known.
 */

/** What a record's `format` says: this JSON is a conversation's record. */
export const CONVERSATION_RECORD_FORMAT = 'consola.conversation-record';

/**
 * The record's version, which this package writes and its readers read. A field added as
 * optional, which a reader that does not know it can leave out without misreading the rest,
 * keeps the version, and every reader leaves out fields it does not know. A change a reader of
 * this version could misread is a new version, and a reader keeps reading every version it ever
 * read, since a record is kept long after its host has gone. Readers deploy first.
 */
export const CONVERSATION_RECORD_VERSION = 1;

/**
 * Why a record is not whole, when it is not (`cutOff`). The sealer decides:
 *
 * - `copy-fell-behind`: the host said it could not copy out every event as fast as the session
 *   stored them, and left some out rather than hold up a turn;
 * - `too-large`: the record reached its size cap, and what followed was not kept;
 * - `unfinished`: the session ended before its host said the record was done (a crash, the
 *   sandbox's lifetime), so its last events may be missing.
 *
 * A new reason joins every reader before any writer uses it.
 */
export const CONVERSATION_RECORD_CUT_OFF_REASONS = [
  'copy-fell-behind',
  'too-large',
  'unfinished',
] as const;
export type ConversationRecordCutOff = (typeof CONVERSATION_RECORD_CUT_OFF_REASONS)[number];

/** The longest thread id, or MCP app document id, a record names. */
export const CONVERSATION_RECORD_ID_MAX = 256;

/**
 * The largest MCP app document a record names, in bytes, as the session saves it. t3 caps the
 * tool's document at 5 MiB (`MCP_APP_MAX_HTML_BYTES`) and saves it with the policy written into
 * it (`injectMcpAppCsp`: a doctype and a meta tag, about 66 KB when every list of domains is
 * full), so the cap leaves 72 KiB for that. `@consola/conversation`'s tests hold the largest
 * document t3 can save to it.
 */
export const CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES = 5 * 1024 * 1024 + 72 * 1024;

/** The lists of domains an MCP app's content security policy holds, as t3 reads them. */
export const APP_DOCUMENT_POLICY_KEYS = [
  'connectDomains',
  'resourceDomains',
  'frameDomains',
  'baseUriDomains',
] as const;

/** At most this many domains in one list, each at most this long, as t3 reads a policy. */
export const APP_DOCUMENT_POLICY_DOMAINS_MAX = 32;
export const APP_DOCUMENT_POLICY_DOMAIN_MAX = 256;

/** A scheme-qualified origin, its host optionally a subdomain wildcard, as t3 accepts one. */
const POLICY_DOMAIN = /^(?:https?|wss?):\/\/(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?$/i;

/** An MCP app's content security policy, as the tool declared it (t3's `McpAppCsp`). */
export type ConversationRecordAppDocumentPolicy = {
  readonly [Key in (typeof APP_DOCUMENT_POLICY_KEYS)[number]]?: readonly string[];
};

/**
 * An MCP app's saved document (`ui://`), as a record names it. Its bytes are not in the record:
 * they travel beside it (chunks named by `sha256`, printed once for every entry of the same bytes)
 * and are kept beside it as a blob named by `sha256`, once a record however many entries name it,
 * so a document never has to fit in a part of the record, and whoever serves it checks it against
 * the hash (42.46, CON-214).
 *
 * - `attachmentId`: the id the tool item's MCP app reference names;
 * - `sha256` and `bytes`: the saved document's digest in lowercase hex, and its length;
 * - `csp`: the policy the tool declared, which whoever serves the document sends with it.
 */
export type ConversationRecordAppDocument = {
  readonly attachmentId: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly csp?: ConversationRecordAppDocumentPolicy;
};

/**
 * The most of an MCP app document's text one chunk carries, in bytes of UTF-8: 512 KiB. JSON's
 * escapes grow a line by six bytes a character at worst (a control character), so a chunk's line
 * stays within `CONVERSATION_RECORD_LINE_MAX_BYTES`, and its batch within
 * `CONVERSATION_RECORD_BATCH_MAX_BYTES`.
 */
export const CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES = 512 * 1024;

/** The most chunks one document takes: its cap over a chunk's, rounded up. */
export const CONVERSATION_RECORD_APP_DOCUMENT_CHUNKS_MAX = Math.ceil(
  CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES / CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES,
);

/**
 * A piece of an MCP app document's bytes. The bytes travel beside the record's entries, never in
 * the record (42.46, CON-214): the host prints a document's chunks after its entry, and the cell
 * keeps the document beside the record once it has checked it against its entry.
 *
 * - `sha256`: the document's digest, as its entry names it (two entries of the same bytes share
 *   their chunks);
 * - `index`: the chunk's place, from 0, the chunks of a document coming in that order;
 * - `text`: a piece of the document's text. Joined in order, the chunks are the document's text,
 *   whose UTF-8 is the saved document's bytes: a document is HTML, saved as text, so no chunk
 *   needs an encoding of its own.
 */
export type ConversationRecordAppDocumentChunk = {
  readonly sha256: string;
  readonly index: number;
  readonly text: string;
};

/** What the host writes as it starts copying the record out. */
export type ConversationRecordHead = {
  readonly format: typeof CONVERSATION_RECORD_FORMAT;
  readonly version: typeof CONVERSATION_RECORD_VERSION;
  /** Which conversation it is: the thread's id, which on a host is the session's. */
  readonly threadId: string;
  /** When the session started: a UTC time in ISO form. */
  readonly startedAt: string;
};

/** What the sealer writes: when the session ended, and whether the record is whole. */
export type ConversationRecordEnd = {
  /** A UTC time in ISO form. */
  readonly endedAt: string;
  /** Null for a whole record; otherwise why it is not. */
  readonly cutOff: ConversationRecordCutOff | null;
};

/** A whole record, as written: its frame, and its events as JSON values the frame never opens. */
export type ConversationRecordJson = ConversationRecordHead & {
  readonly events: readonly unknown[];
  readonly appDocuments: readonly ConversationRecordAppDocument[];
} & ConversationRecordEnd;

/** A document a reader left out of a record, and why: the tool then shows as a plain row. */
export type DroppedAppDocument = { readonly index: number; readonly reason: string };

/** A record's frame as its reader gives it, and the documents it left out. */
export type ConversationRecordFrame = ConversationRecordJson & {
  readonly droppedAppDocuments: readonly DroppedAppDocument[];
};

const ISO_UTC =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?Z$/;

const isIsoUtc = (value: unknown): value is string =>
  typeof value === 'string' && ISO_UTC.test(value);

const isRecordId = (value: unknown): value is string =>
  isId(value) && value.length <= CONVERSATION_RECORD_ID_MAX && value.trim() === value;

const isCutOff = (value: unknown): value is ConversationRecordCutOff =>
  typeof value === 'string' &&
  (CONVERSATION_RECORD_CUT_OFF_REASONS as readonly string[]).includes(value);

const SHA256 = /^[0-9a-f]{64}$/;

type Fields = Record<string, unknown>;

function readHeadOf(value: Fields): ReadResult<ConversationRecordHead> {
  if (value.format !== CONVERSATION_RECORD_FORMAT) {
    return refused("`format` is not a conversation record's");
  }
  if (value.version !== CONVERSATION_RECORD_VERSION) {
    return refused(
      `\`version\` is not one this reader reads (it reads ${CONVERSATION_RECORD_VERSION})`,
    );
  }
  if (!Object.hasOwn(value, 'threadId')) return refused('the record has no `threadId`');
  if (!isRecordId(value.threadId)) return refused("`threadId` is not a thread's id");
  if (!Object.hasOwn(value, 'startedAt')) return refused('the record has no `startedAt`');
  if (!isIsoUtc(value.startedAt)) return refused('`startedAt` is not a UTC time in ISO form');
  return read({
    format: CONVERSATION_RECORD_FORMAT,
    version: CONVERSATION_RECORD_VERSION,
    threadId: value.threadId,
    startedAt: value.startedAt,
  });
}

function readEndOf(value: Fields): ReadResult<ConversationRecordEnd> {
  if (!Object.hasOwn(value, 'endedAt')) return refused('the record has no `endedAt`');
  if (!isIsoUtc(value.endedAt)) return refused('`endedAt` is not a UTC time in ISO form');
  if (!Object.hasOwn(value, 'cutOff')) return refused('the record has no `cutOff`');
  const { cutOff } = value;
  if (cutOff !== null && !isCutOff(cutOff)) {
    return refused('`cutOff` is neither null nor a reason the record names');
  }
  return read({ endedAt: value.endedAt, cutOff });
}

/** The policy as t3 keeps it, or why it holds what an MCP app's policy may not. */
function readPolicy(
  value: unknown,
  at: string,
): ReadResult<ConversationRecordAppDocumentPolicy | undefined> {
  if (!isRecord(value)) return refused(`\`${at}\` is not a policy`);
  const policy: { [Key in (typeof APP_DOCUMENT_POLICY_KEYS)[number]]?: readonly string[] } = {};
  // A list t3 does not name (a later MCP Apps spec's) is left out, as t3's reader leaves it out.
  for (const key of APP_DOCUMENT_POLICY_KEYS) {
    if (!Object.hasOwn(value, key)) continue;
    const domains = value[key];
    if (
      !Array.isArray(domains) ||
      domains.length === 0 ||
      domains.length > APP_DOCUMENT_POLICY_DOMAINS_MAX ||
      !domains.every(
        (domain) =>
          typeof domain === 'string' &&
          domain.length <= APP_DOCUMENT_POLICY_DOMAIN_MAX &&
          POLICY_DOMAIN.test(domain),
      )
    ) {
      return refused(`\`${at}.${key}\` holds what an MCP app's policy may not`);
    }
    policy[key] = [...(domains as string[])];
  }
  return read(Object.keys(policy).length === 0 ? undefined : policy);
}

function readDocument(value: unknown, at: string): ReadResult<ConversationRecordAppDocument> {
  if (!isRecord(value)) return refused(`\`${at}\` is not an object`);
  const name = (field: string) => (at === '' ? field : `${at}.${field}`);
  const { attachmentId, sha256, bytes } = value;
  // The cell keeps the id as text, so one no store keeps exactly (a U+0000, a lone surrogate) is
  // refused here, and its entry left out and named, rather than fail the seal's write for good.
  if (
    typeof attachmentId !== 'string' ||
    attachmentId.trim() === '' ||
    attachmentId.length > CONVERSATION_RECORD_ID_MAX ||
    !isStorableText(attachmentId)
  ) {
    return refused(`\`${name('attachmentId')}\` is not an attachment's id`);
  }
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
    return refused(`\`${name('sha256')}\` is not a SHA-256 digest in lowercase hex`);
  }
  if (!isWholeNumber(bytes) || bytes < 0 || bytes > CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES) {
    return refused(
      `\`${name('bytes')}\` is not a size from 0 to ${CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES}`,
    );
  }
  if (!Object.hasOwn(value, 'csp')) return read({ attachmentId, sha256, bytes });
  const csp = readPolicy(value.csp, name('csp'));
  if (!csp.ok) return csp;
  return read(
    csp.value === undefined
      ? { attachmentId, sha256, bytes }
      : { attachmentId, sha256, bytes, csp: csp.value },
  );
}

/**
 * Reads a record's head: from the whole record, or from wherever a protocol carries the head on
 * its own. Fields it does not name are left out of what it gives back.
 */
export function readConversationRecordHead(value: unknown): ReadResult<ConversationRecordHead> {
  if (!isRecord(value)) return refused("the record's head is not an object");
  return readHeadOf(value);
}

/**
 * Reads a record's end: from the whole record, or from a seal that carries it on its own. Fields
 * it does not name are left out of what it gives back.
 */
export function readConversationRecordEnd(value: unknown): ReadResult<ConversationRecordEnd> {
  if (!isRecord(value)) return refused("the record's end is not an object");
  return readEndOf(value);
}

/**
 * Reads one MCP app document's entry. A policy list it does not name is left out; a list that
 * holds what an MCP app's policy may not (no domain, too many, one t3 would not accept), a size
 * over `CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES` and a missing or malformed id or hash are
 * refused.
 */
export function readConversationRecordAppDocument(
  value: unknown,
): ReadResult<ConversationRecordAppDocument> {
  return readDocument(value, '');
}

/**
 * Reads one chunk of an MCP app document's bytes, wherever a protocol carries it. A field it does
 * not name is left out; a missing or malformed hash, an index past
 * `CONVERSATION_RECORD_APP_DOCUMENT_CHUNKS_MAX`, and a text that is empty or longer than
 * `CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES` in UTF-8 are refused.
 */
export function readConversationRecordAppDocumentChunk(
  value: unknown,
): ReadResult<ConversationRecordAppDocumentChunk> {
  if (!isRecord(value)) return refused('the chunk is not an object');
  const { sha256, index, text } = value;
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
    return refused('`sha256` is not a SHA-256 digest in lowercase hex');
  }
  if (!isWholeNumber(index) || index < 0 || index >= CONVERSATION_RECORD_APP_DOCUMENT_CHUNKS_MAX) {
    return refused(
      `\`index\` is not a chunk's place from 0 to ${CONVERSATION_RECORD_APP_DOCUMENT_CHUNKS_MAX - 1}`,
    );
  }
  if (
    typeof text !== 'string' ||
    text === '' ||
    utf8Length(text) > CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES
  ) {
    return refused(
      `\`text\` is not a chunk's text of 1 to ${CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES} bytes`,
    );
  }
  return read({ sha256, index, text });
}

/**
 * Reads a record's frame, parsed from JSON, and leaves its `events` unopened: an array of JSON
 * values, given back as it is. An unknown `format` or `version`, a missing head or end field, or
 * one that is not what it names refuses the record, and so does an `events` or `appDocuments`
 * that is not a list. A field the record does not name is left out. A document whose entry the
 * reader refuses, or that repeats another's id, is left out of `appDocuments` and named in
 * `droppedAppDocuments`, so its tool shows as a plain row; the rest of the record still reads.
 * Never throws.
 */
export function readConversationRecordFrame(value: unknown): ReadResult<ConversationRecordFrame> {
  if (!isRecord(value)) return refused('the record is not an object');
  const head = readHeadOf(value);
  if (!head.ok) return head;
  if (!Object.hasOwn(value, 'events')) return refused('the record has no `events`');
  const { events } = value;
  if (!Array.isArray(events)) return refused('`events` is not a list');
  if (!Object.hasOwn(value, 'appDocuments')) return refused('the record has no `appDocuments`');
  const { appDocuments } = value;
  if (!Array.isArray(appDocuments)) return refused('`appDocuments` is not a list');
  const end = readEndOf(value);
  if (!end.ok) return end;
  const documents = readDocuments(appDocuments as unknown[]);
  return read({
    ...head.value,
    events: events as unknown[],
    appDocuments: documents.kept,
    ...end.value,
    droppedAppDocuments: documents.dropped,
  });
}

/**
 * The documents a reader keeps, and the ones it leaves out and why: an entry it refuses, or one
 * that repeats an earlier one's id (the first is kept).
 */
function readDocuments(
  entries: readonly unknown[],
  documentProblem?: AppDocumentProblem,
): {
  readonly kept: ConversationRecordAppDocument[];
  readonly dropped: DroppedAppDocument[];
} {
  const kept: ConversationRecordAppDocument[] = [];
  const dropped: DroppedAppDocument[] = [];
  const ids = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const entryRead = readDocument(entry, `appDocuments[${index}]`);
    if (!entryRead.ok) {
      dropped.push({ index, reason: entryRead.reason });
    } else if (ids.has(entryRead.value.attachmentId)) {
      dropped.push({
        index,
        reason: `\`appDocuments[${index}].attachmentId\` repeats another document's`,
      });
    } else {
      const problem = documentProblem?.(entryRead.value) ?? null;
      if (problem === null) {
        ids.add(entryRead.value.attachmentId);
        kept.push(entryRead.value);
      } else {
        dropped.push({ index, reason: `\`appDocuments[${index}]\` ${problem}` });
      }
    }
  }
  return { kept, dropped };
}

/**
 * A record's head, for the host to write as it starts copying the record out. Throws on a value
 * the reader would refuse.
 */
export function conversationRecordHead(input: {
  readonly threadId: string;
  readonly startedAt: string;
}): ConversationRecordHead {
  const head = readHeadOf({
    format: CONVERSATION_RECORD_FORMAT,
    version: CONVERSATION_RECORD_VERSION,
    threadId: input.threadId,
    startedAt: input.startedAt,
  });
  if (!head.ok) throw new Error(`A record's head its reader would refuse: ${head.reason}`);
  return head.value;
}

/**
 * A record's end, for whoever seals it: when the session ended, and why the record is not whole,
 * if it is not. Throws on a value the reader would refuse.
 */
export function conversationRecordEnd(input: {
  readonly endedAt: string;
  readonly cutOff: ConversationRecordCutOff | null;
}): ConversationRecordEnd {
  const end = readEndOf({ endedAt: input.endedAt, cutOff: input.cutOff });
  if (!end.ok) throw new Error(`A record's end its reader would refuse: ${end.reason}`);
  return end.value;
}

/**
 * Why a sealer leaves out a document its reader would keep, worded to follow the entry's name
 * (`` `appDocuments[2]` `` and then these words), or null to keep it: the cell leaves out a
 * document whose bytes it does not hold whole and as its entry says, and any past what it keeps of
 * a record (`keepAppDocuments`). A seal asks it once for each entry the reader would keep, in the
 * record's order, and keeps each it answers null for, so it may count what it kept.
 */
export type AppDocumentProblem = (document: ConversationRecordAppDocument) => string | null;

/** A sealed record, and the documents the sealer left out of it, as its reader leaves them out. */
export type SealedConversationRecord = {
  readonly record: ConversationRecordJson;
  readonly droppedAppDocuments: readonly DroppedAppDocument[];
};

/**
 * A whole record from its parts, ready for `JSON.stringify`, its fields in the order they become
 * known: the head, the events and the documents as the session stores them, then the end. The
 * events go in as they are, in order. The documents are the host's, so the agent's to write: one
 * the reader would leave out (an entry it refuses, an id that repeats an earlier one's) is left
 * out here too, and named in `droppedAppDocuments`, so a sealer never writes what the reader
 * drops, nor one `documentProblem` says to leave out. A head or an end the reader would refuse
 * refuses the seal. Never throws.
 */
export function sealConversationRecord(parts: {
  readonly head: ConversationRecordHead;
  readonly events: readonly unknown[];
  readonly appDocuments?: readonly unknown[];
  readonly end: ConversationRecordEnd;
  /** What else leaves a document out (`AppDocumentProblem`); by default, nothing. */
  readonly documentProblem?: AppDocumentProblem;
}): ReadResult<SealedConversationRecord> {
  const head = readHeadOf(parts.head);
  if (!head.ok) return head;
  const end = readEndOf(parts.end);
  if (!end.ok) return end;
  const documents = readDocuments(parts.appDocuments ?? [], parts.documentProblem);
  return read({
    record: {
      format: head.value.format,
      version: head.value.version,
      threadId: head.value.threadId,
      startedAt: head.value.startedAt,
      events: [...parts.events],
      appDocuments: documents.kept,
      endedAt: end.value.endedAt,
      cutOff: end.value.cutOff,
    },
    droppedAppDocuments: documents.dropped,
  });
}
