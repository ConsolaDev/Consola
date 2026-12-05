import {
  CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES,
  readConversationRecordAppDocumentChunk,
  sealConversationRecord,
} from './conversationRecord.js';
import type {
  AppDocumentProblem,
  ConversationRecordAppDocument,
  ConversationRecordCutOff,
  ConversationRecordEnd,
  SealedConversationRecord,
} from './conversationRecord.js';
import type { HostRecordDone } from './hostLine.js';
import { conversationRecordBatchBytes, RUNNER_SOCKET_FRAME_LIMIT_BYTES } from './messages.js';
import type {
  ConversationRecordPart,
  RecordAck,
  RecordBatch,
  RecordRefusal,
  RecordResend,
  RecordSeal,
} from './messages.js';
import {
  fieldProblem,
  isRecord,
  isWholeNumber,
  read,
  refused,
  sameJson,
  utf8Length,
} from './read.js';
import type { ReadResult } from './read.js';

/**
 * How an ended session's record is copied out of its sandbox, which stops after ten idle minutes:
 * the session's host prints it on stdout (its record lines, `HostLine`), its runner passes it on to
 * the cell in numbered batches (`RecordBatch`) and seals it when the session ends (`RecordSeal`),
 * and the cell answers each (`RecordAck`, `RecordResend`, `RecordRefusal`) and puts the record
 * together from the batches and the seal (`sealConversationRecordParts`). Nothing on the way opens
 * an event, and the cell never does: a new kind of item needs no deploy of the runner or the cell.
 *
 * This file holds the caps and the bound the sides share, and the rules a copy keeps, as pure
 * functions: what the cell does with the next numbered message (`judgeConversationRecordMessage`),
 * the record those messages make, and the cut-off a host's last word makes.
 */

/**
 * The longest record line a host prints, in bytes of UTF-8 as the pipe carries it, without its
 * newline: a runner reads a line up to this many bytes, counting bytes, never UTF-16 code units.
 * It leaves 64 KiB of a batch for the rest of the message (its type, the session, the number and
 * the part's own keys), so an honest host's event (`JSON.stringify`'s own text, which comes back
 * unchanged when it is written again) that fits in a line fits in a batch of its own. A host that
 * cannot print an event within it stops its copy there (`too-large`).
 *
 * That holds for an honest host only. Writing a line's JSON again can make it longer (a number
 * printed `1e20` comes back 21 bytes long, a byte that is no UTF-8 comes back as U+FFFD, three), and
 * the agent can print any line. So a runner measures every batch it builds
 * (`conversationRecordBatchBytes`), one event alone included, and seals the record `too-large` when
 * an event cannot fit in a batch: it never sends a batch over `CONVERSATION_RECORD_BATCH_MAX_BYTES`,
 * which the cell would close the socket on (1009), and the resend after the next `hello` would
 * close it again.
 */
export const CONVERSATION_RECORD_LINE_MAX_BYTES = RUNNER_SOCKET_FRAME_LIMIT_BYTES - 64 * 1024;

/**
 * The most a record may hold, in bytes: its batches together, each as
 * `conversationRecordBatchBytes` counts it. A runner never sends a batch that would take a record
 * past it: it stops the copy there and seals the record `too-large`; the cell refuses one that
 * would, and seals the record `too-large` itself. A record this size is what a browser reads back
 * whole to show an ended conversation.
 */
export const CONVERSATION_RECORD_MAX_BYTES = 32 * 1024 * 1024;

/**
 * How long a runner keeps a copy whose oldest unacknowledged message goes unacknowledged, counting
 * only the time it is connected to the cell: an hour. Past it, or past
 * `CONVERSATION_RECORD_RESENDS_MAX` sends of that message, whichever comes first, the runner gives
 * the copy up: it drops what it holds of it, logs it with the session's id, and lists the session
 * in `copyingSessionIds` no more, so the cell seals what it holds `unfinished` at the next `hello`.
 * It bounds a copy the cell can never keep (a store that fails every time answers nothing), which
 * would otherwise be held, up to `CONVERSATION_RECORD_MAX_BYTES`, and sent forever.
 */
export const CONVERSATION_RECORD_GIVE_UP_MS = 60 * 60 * 1000;

/**
 * How many times a runner sends a copy's oldest unacknowledged message, the first send included,
 * before it gives the copy up (as `CONVERSATION_RECORD_GIVE_UP_MS` says): sixty. It bounds what
 * the time bound cannot see: a socket that drops and comes back keeps the connected time short,
 * while every `hello` sends the copy again.
 */
export const CONVERSATION_RECORD_RESENDS_MAX = 60;

/**
 * The most a runner holds of all its copies together, in bytes: its unacknowledged messages, each
 * as `conversationRecordBatchBytes` counts a batch, and what it has read of a record and not yet
 * put in one. 256 MiB, eight records at their cap. While the cell is away no copy moves and
 * neither bound above runs out, so past this one the runner drops its oldest copies (the oldest
 * unacknowledged message first) until it holds no more, logging each with its session's id, and
 * lists their sessions in `copyingSessionIds` no more.
 */
export const CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES = 256 * 1024 * 1024;

/**
 * What the cell holds of one session's record, which is all the rules need: how many numbered
 * messages it holds (so the next it takes is numbered `held`), how many bytes its batches take,
 * and whether it is sealed (by the runner's seal, or by the cell itself, which leaves `held` as it
 * was). The messages are kept where the cell keeps records, each with the copy that holds it in
 * one transaction; a repeat to an unsealed record is compared with the one it holds
 * (`judgeConversationRecordMessage`'s `held`).
 */
export type ConversationRecordCopy = {
  readonly held: number;
  readonly bytes: number;
  readonly sealed: boolean;
};

/** A copy that holds nothing yet: what a session's record starts as. */
export const EMPTY_CONVERSATION_RECORD_COPY: ConversationRecordCopy = {
  held: 0,
  bytes: 0,
  sealed: false,
};

/**
 * Where a record's copy stands at the cell: how many numbered messages it holds (`held`, so the
 * next is numbered `held`), what its batches take, and how many record-event and
 * record-app-document lines those batches carry. A record is always the thread's first events in
 * order, so counts name the point without the cell opening an event.
 */
export type RecordCopyPoint = {
  readonly held: number;
  readonly bytes: number;
  readonly events: number;
  readonly appDocuments: number;
};

/** The point before any batch: nothing is held. */
export const EMPTY_RECORD_COPY_POINT: RecordCopyPoint = {
  held: 0,
  bytes: 0,
  events: 0,
  appDocuments: 0,
};

const isCount = (value: unknown): value is number => isWholeNumber(value) && value >= 0;

/**
 * Reads a point, strictly: whole numbers from 0, `bytes` within the record's cap, and nothing
 * else counted while `held` is 0, since nothing is held before the first batch.
 */
export function readRecordCopyPoint(json: unknown): ReadResult<RecordCopyPoint> {
  if (!isRecord(json)) return refused('the point is not an object');
  const fields = fieldProblem(json, ['held', 'bytes', 'events', 'appDocuments'], 'the point');
  if (fields !== null) return refused(fields);
  const { held, bytes, events, appDocuments } = json;
  if (!isCount(held)) return refused('`held` is not a whole number from 0');
  if (!isCount(bytes)) return refused('`bytes` is not a whole number from 0');
  if (!isCount(events)) return refused('`events` is not a whole number from 0');
  if (!isCount(appDocuments)) return refused('`appDocuments` is not a whole number from 0');
  if (bytes > CONVERSATION_RECORD_MAX_BYTES) {
    return refused('`bytes` is past the most a record may take');
  }
  if (held === 0 && (bytes > 0 || events > 0 || appDocuments > 0)) {
    return refused('`held` is 0, so nothing else can be counted');
  }
  if (held > 0 && bytes === 0) return refused('`bytes` is 0, though `held` batches take some');
  return read({ held, bytes, events, appDocuments });
}

/** The point after the cell keeps `batch`: held + 1, its bytes, and its part's events and documents. */
export function pointAfter(point: RecordCopyPoint, batch: RecordBatch): RecordCopyPoint {
  return {
    held: point.held + 1,
    bytes: point.bytes + conversationRecordBatchBytes(batch),
    events: point.events + batch.part.events.length,
    appDocuments: point.appDocuments + batch.part.appDocuments.length,
  };
}

/** How the cell seals what it holds of a record it refuses: `too-large` for the cap. */
export type RefusedRecordCutOff = Extract<ConversationRecordCutOff, 'too-large' | 'unfinished'>;

/** What the cell does with a record's numbered message, and what it answers. */
export type ConversationRecordCopyStep =
  /**
   * The next message: keep it with `copy`, the copy that holds it, in one transaction, then send
   * `answer`, its ack.
   */
  | {
      readonly kind: 'keep';
      readonly copy: ConversationRecordCopy;
      readonly answer: RecordAck;
    }
  /**
   * One the copy holds already: the same content again, a runner resending what it did not see
   * acknowledged; or any message below a sealed record's last, which is not compared. Keep
   * nothing, and send `answer`, the ack of the last message the copy holds.
   */
  | { readonly kind: 'repeat'; readonly answer: RecordAck }
  /**
   * One past the next the copy takes: a message before it never reached the copy (a store that
   * failed, say). Nothing is refused: keep nothing, and send `answer`, a resend from `copy.held`.
   */
  | { readonly kind: 'ahead'; readonly answer: RecordResend }
  /**
   * One the cell can never keep. Keep nothing more of the record and send `answer`; seal what the
   * copy holds at once, with `sealWith` (`too-large` for the cap, `unfinished` otherwise), or with
   * nothing when it is sealed already or holds no batch, which makes no record. `copy` is the copy
   * after it, kept with the seal in one transaction: sealed when `sealWith` is set, so a message
   * still in flight is judged against a sealed record (acked below its last, refused past it),
   * never answered with a resend and sealed a second time at the next `hello`.
   */
  | {
      readonly kind: 'refuse';
      readonly reason: string;
      readonly sealWith: RefusedRecordCutOff | null;
      readonly copy: ConversationRecordCopy;
      readonly answer: RecordRefusal;
    };

/**
 * What the cell does with the next numbered message of a record, `message`, read by
 * `readRunnerMessage`, for the session `copy` is of. `held` is the message the copy holds at
 * `message.sequence`, as it was read, when the copy is not sealed and holds one there
 * (`message.sequence` below `copy.held`), and null otherwise; it is compared whatever order the
 * stored JSON keeps its keys in. A sealed record's messages are not needed: everything below its
 * last is acknowledged without being compared, so the cell may drop them once the record is put
 * together.
 *
 * - `keep` the next one (`copy.held`), or `refuse` a batch that would take the record past
 *   `CONVERSATION_RECORD_MAX_BYTES` (sealed `too-large`).
 * - `repeat` a message the copy holds with the same content, or any below a sealed record's last.
 * - `ahead`, a gap: a message past the next. Nothing was lost on the runner's side, so the cell
 *   asks for everything from the next again rather than end the copy.
 * - `refuse` (sealed `unfinished`) a repeat with other content (another part, another end, a batch
 *   where the seal is, a seal where a batch is, which leaves batches missing), and anything at or
 *   past a sealed record's next number (a batch or a seal after the seal).
 *
 * Each refusal's reason names the field and never what it held, so it can be logged and sent
 * back. Never throws.
 */
export function judgeConversationRecordMessage(
  copy: ConversationRecordCopy,
  message: RecordBatch | RecordSeal,
  held: RecordBatch | RecordSeal | null,
): ConversationRecordCopyStep {
  const { sessionId, sequence } = message;
  const ackOfLast = (): ConversationRecordCopyStep => ({
    kind: 'repeat',
    answer: { type: 'record.ack', sessionId, sequence: copy.held - 1 },
  });
  const refuse = (reason: string, cutOff: RefusedRecordCutOff): ConversationRecordCopyStep => {
    const sealWith = copy.sealed || copy.held === 0 ? null : cutOff;
    return {
      kind: 'refuse',
      reason,
      sealWith,
      copy: sealWith === null ? copy : { ...copy, sealed: true },
      answer: { type: 'record.refused', sessionId, sequence, reason },
    };
  };

  if (sequence < copy.held) {
    if (copy.sealed) return ackOfLast();
    const problem = repeatProblem(message, held);
    return problem === null ? ackOfLast() : refuse(problem, 'unfinished');
  }
  if (copy.sealed) {
    return refuse(
      message.type === 'record.seal'
        ? '`sequence` comes after the seal: the record is sealed already'
        : '`sequence` comes after the seal: no batch follows a sealed record',
      'unfinished',
    );
  }
  if (sequence > copy.held) {
    return {
      kind: 'ahead',
      answer: { type: 'record.resend', sessionId, sequence: copy.held },
    };
  }
  const ack: RecordAck = { type: 'record.ack', sessionId, sequence };
  if (message.type === 'record.seal') {
    // `readRunnerMessage` refuses a seal numbered 0; a copy given one by hand refuses it here.
    if (copy.held === 0) {
      return refuse("`sequence` comes before the record's first batch", 'unfinished');
    }
    return { kind: 'keep', copy: { ...copy, held: copy.held + 1, sealed: true }, answer: ack };
  }
  const bytes = copy.bytes + conversationRecordBatchBytes(message);
  if (bytes > CONVERSATION_RECORD_MAX_BYTES) {
    return refuse(
      `\`part\` takes the record past its size cap (${CONVERSATION_RECORD_MAX_BYTES} bytes)`,
      'too-large',
    );
  }
  return { kind: 'keep', copy: { held: copy.held + 1, bytes, sealed: false }, answer: ack };
}

/** Why a message under a number an unsealed copy holds is not the one it holds, or null if it is. */
function repeatProblem(
  message: RecordBatch | RecordSeal,
  held: RecordBatch | RecordSeal | null,
): string | null {
  if (held === null || held.sequence !== message.sequence || held.sessionId !== message.sessionId) {
    return '`sequence` is one the copy holds, and the message it holds there was not given';
  }
  if (message.type === 'record.seal') {
    if (held.type !== 'record.seal') {
      return '`sequence` leaves batches out: the copy holds a batch at it, not the seal';
    }
    return sameJson(held.end, message.end)
      ? null
      : '`end` is not the end of the seal the copy holds at its `sequence`';
  }
  if (held.type !== 'record.batch') return '`sequence` is the seal the copy holds, not a batch';
  return sameJson(held.part, message.part)
    ? null
    : '`part` is not the part of the batch the copy holds at its `sequence`';
}

/**
 * A whole record from the parts of its batches, in `sequence` order, and its end: the seal's, or
 * the cell's own (`conversationRecordEnd`) for a record it sealed itself. The head is the first
 * part's; the events and the documents are every part's, one part after the other. The documents
 * are read here, as the record's reader reads them: one it cannot keep is left out and named in
 * `droppedAppDocuments`, by its place among the record's documents. Refused when there is no part,
 * when the first has no head and when a later one has one. Never throws.
 */
export function sealConversationRecordParts(input: {
  readonly parts: readonly ConversationRecordPart[];
  readonly end: ConversationRecordEnd;
  /** What else leaves a document out, as `sealConversationRecord` takes it. */
  readonly documentProblem?: AppDocumentProblem;
}): ReadResult<SealedConversationRecord> {
  const [first, ...rest] = input.parts;
  if (first === undefined) return refused('`parts` is empty: a record starts with its head');
  if (first.head === undefined) return refused('`parts[0]` has no `head`');
  const later = rest.findIndex((part) => part.head !== undefined);
  if (later !== -1) {
    return refused(`\`parts[${later + 1}].head\`: the head comes in the first part alone`);
  }
  const events: unknown[] = [];
  const appDocuments: unknown[] = [];
  for (const part of input.parts) {
    for (const event of part.events) events.push(event);
    for (const document of part.appDocuments) appDocuments.push(document);
  }
  return sealConversationRecord({
    head: first.head,
    events,
    appDocuments,
    end: input.end,
    ...(input.documentProblem === undefined ? {} : { documentProblem: input.documentProblem }),
  });
}

/**
 * The MCP app documents' texts a record's parts carry beside its entries, by their hash: each the
 * text its chunks make, joined in the order the parts carry them, or why it cannot be had. A
 * document's chunks come numbered from 0, each once and in order, and together hold no more than
 * `CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES`; a chunk out of place, or one the reader refuses
 * that still names a hash, leaves that hash with no text, and a chunk that names none is passed
 * over. Nothing here says the text is the document its entry names: `appDocumentBytesProblem`
 * checks that, with the digest the caller has. Never throws.
 */
export function gatherAppDocumentTexts(
  parts: readonly ConversationRecordPart[],
): ReadonlyMap<string, ReadResult<string>> {
  const pieces = new Map<string, { texts: string[]; bytes: number } | string>();
  for (const part of parts) {
    for (const value of part.appDocumentChunks ?? []) {
      const chunk = readConversationRecordAppDocumentChunk(value);
      if (!chunk.ok) {
        const named =
          typeof value === 'object' && value !== null && 'sha256' in value ? value.sha256 : null;
        if (typeof named === 'string' && /^[0-9a-f]{64}$/.test(named)) {
          pieces.set(named, `a chunk of it is unreadable: ${chunk.reason}`);
        }
        continue;
      }
      const { sha256, index, text } = chunk.value;
      const held = pieces.get(sha256) ?? { texts: [], bytes: 0 };
      if (typeof held === 'string') continue;
      if (index !== held.texts.length) {
        pieces.set(
          sha256,
          `its chunks do not come once each, in order from 0 (${index} came next)`,
        );
        continue;
      }
      const bytes = held.bytes + utf8Length(text);
      if (bytes > CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES) {
        pieces.set(
          sha256,
          `its chunks hold more than ${CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES} bytes`,
        );
        continue;
      }
      pieces.set(sha256, { texts: [...held.texts, text], bytes });
    }
  }
  const texts = new Map<string, ReadResult<string>>();
  for (const [sha256, held] of pieces) {
    texts.set(sha256, typeof held === 'string' ? refused(held) : read(held.texts.join('')));
  }
  return texts;
}

/**
 * The most MCP app documents a sealed record keeps, by their entries: one per call of an app's
 * tool. t3 saves a fresh document under a new id on every such call, so an app called often makes
 * many entries of the same bytes, each kept as an entry that refers to bytes the cell keeps once
 * (`keepAppDocuments`). An entry past it is left out and named, and the record still seals.
 */
export const CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX = 1000;

/**
 * The most distinct MCP app documents (by their bytes' hash) a sealed record keeps. An entry of
 * bytes past it is left out and named, and the record still seals. Together with
 * `CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX`, what the cell writes as it seals a record is
 * bounded by what the record's own bytes hold, however many entries the agent prints.
 */
export const CONVERSATION_RECORD_APP_DOCUMENT_CONTENTS_KEPT_MAX = 100;

/** What the cell keeps of a record's documents as it seals it (`keepAppDocuments`). */
export type AppDocumentKeeper = {
  /** Which entries are left out, as `sealConversationRecord`'s `documentProblem`. */
  readonly problem: AppDocumentProblem;
  /**
   * The text of each distinct document the entries kept so far name, by its hash, once each: what
   * the cell keeps beside the record, which every entry of those bytes refers to.
   */
  readonly kept: ReadonlyMap<string, string>;
};

/** The facts of one hash's text: its UTF-8 length and, once asked, whether it is its own digest. */
type CheckedText = { readonly text: string; readonly bytes: number; digest?: boolean };

/**
 * Checks entries against the texts the parts carry (`gatherAppDocumentTexts`), each hash's text
 * measured once and hashed (`sha256Of`, the caller's SHA-256 of a text's UTF-8, in lowercase hex)
 * at most once, however many entries name it. Why an entry is left out: no text came for its hash,
 * or not whole, or one that is not as long as the entry says, or whose digest is not its hash.
 */
function bytesChecker(
  texts: ReadonlyMap<string, ReadResult<string>>,
  sha256Of: (text: string) => string,
): AppDocumentProblem {
  const checked = new Map<string, CheckedText | string>();
  return (document) => {
    let held = checked.get(document.sha256);
    if (held === undefined) {
      const text = texts.get(document.sha256);
      held =
        text === undefined
          ? 'has no bytes beside the record'
          : text.ok
            ? { text: text.value, bytes: utf8Length(text.value) }
            : `has no whole bytes beside the record: ${text.reason}`;
      checked.set(document.sha256, held);
    }
    if (typeof held === 'string') return held;
    if (held.bytes !== document.bytes) {
      return 'has bytes beside the record of another length than `bytes` says';
    }
    held.digest ??= sha256Of(held.text) === document.sha256;
    return held.digest ? null : 'has bytes beside the record whose digest is not `sha256`';
  };
}

/**
 * Why the cell leaves out a document whose entry the reader keeps (an `AppDocumentProblem`), from
 * the texts the parts carry (`gatherAppDocumentTexts`) and the caller's SHA-256 of a text's
 * UTF-8, in lowercase hex: no text came for its hash, or not whole, or one that is not as long as
 * the entry says, or whose digest is not its hash. The agent can print any chunk, and the runner
 * leaves out a chunk that holds one of its secrets, so a document whose bytes were changed or cut
 * on the way is left out, never kept as something its hash does not name. Null keeps it. One
 * entry's check: a seal checks a record's entries with `keepAppDocuments`.
 */
export function appDocumentBytesProblem(
  document: ConversationRecordAppDocument,
  texts: ReadonlyMap<string, ReadResult<string>>,
  sha256Of: (text: string) => string,
): string | null {
  return bytesChecker(texts, sha256Of)(document);
}

/**
 * What the cell keeps of a record's documents as it seals it: each entry whose bytes the parts
 * carry whole and as it says (`appDocumentBytesProblem`'s check), each hash's text measured and
 * hashed once however many entries name it, up to `caps.entries` entries and `caps.contents`
 * distinct documents. An entry past either cap is left out, its words saying which. `problem` is
 * the seal's `documentProblem`, which the reader asks once for each entry it would keep, in order;
 * `kept` then holds each kept document's text, once. Never throws.
 */
export function keepAppDocuments(
  texts: ReadonlyMap<string, ReadResult<string>>,
  sha256Of: (text: string) => string,
  caps: { readonly entries: number; readonly contents: number } = {
    entries: CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX,
    contents: CONVERSATION_RECORD_APP_DOCUMENT_CONTENTS_KEPT_MAX,
  },
): AppDocumentKeeper {
  const kept = new Map<string, string>();
  const bytesProblem = bytesChecker(texts, sha256Of);
  let entries = 0;
  const problem: AppDocumentProblem = (document) => {
    if (entries >= caps.entries) {
      return `is past the ${caps.entries} app documents a record keeps`;
    }
    if (!kept.has(document.sha256) && kept.size >= caps.contents) {
      return `is past the ${caps.contents} distinct app documents a record keeps`;
    }
    const why = bytesProblem(document);
    if (why !== null) return why;
    entries += 1;
    const text = texts.get(document.sha256);
    if (text?.ok === true) kept.set(document.sha256, text.value);
    return null;
  };
  return { problem, kept };
}

/**
 * The record's `cutOff` from its host's last word (`done`, its `record-done` line) and what the
 * runner took of the copy (`taken`: the `record-event` and `record-app-document` lines it read and
 * put in its batches):
 *
 * - no `record-done` before the session ended (`null`: the host crashed, the sandbox's lifetime
 *   ran out): `unfinished`;
 * - counts that differ from what the runner took (a line too long to read, one the reader
 *   refused, one the agent printed): `copy-fell-behind`, since events are missing or extra
 *   wherever the line was;
 * - otherwise the host's word: `whole` is null, `fell-behind` `copy-fell-behind`, `too-large`
 *   `too-large`.
 *
 * A runner that cut the copy itself (an event that could not fit in a batch, the record's size
 * cap) seals it `too-large` instead.
 */
export function cutOffForHostCopy(
  done: HostRecordDone | null,
  taken: { readonly events: number; readonly appDocuments: number },
): ConversationRecordCutOff | null {
  if (done === null) return 'unfinished';
  if (done.events !== taken.events || done.appDocuments !== taken.appDocuments) {
    return 'copy-fell-behind';
  }
  switch (done.copy) {
    case 'whole':
      return null;
    case 'fell-behind':
      return 'copy-fell-behind';
    case 'too-large':
      return 'too-large';
  }
}
