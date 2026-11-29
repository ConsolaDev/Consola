import { sealConversationRecord } from './conversationRecord.js';
import type {
  ConversationRecordCutOff,
  ConversationRecordEnd,
  SealedConversationRecord,
} from './conversationRecord.js';
import type { HostRecordCopyOutcome } from './hostLine.js';
import { conversationRecordBatchBytes, RUNNER_SOCKET_FRAME_LIMIT_BYTES } from './messages.js';
import type { ConversationRecordPart, RecordBatch, RecordSeal } from './messages.js';
import { read, refused, sameJson } from './read.js';
import type { ReadResult } from './read.js';

/**
 * How an ended session's record is copied out of its sandbox, which stops after ten idle minutes:
 * the session's host prints it on stdout (its record lines, `HostLine`), its runner passes it on to
 * the cell in numbered batches (`RecordBatch`) and seals it when the session ends (`RecordSeal`),
 * and the cell acknowledges each (`RecordAck`) once it has kept it, and puts the record together
 * from the batches and the seal (`sealConversationRecordParts`). Nothing on the way opens an
 * event, and the cell never does: a new kind of item needs no deploy of the runner or the cell.
 *
 * This file holds the caps the sides share and the rules a copy keeps, as pure functions: what the
 * side that receives a record's numbered messages does with the next one
 * (`judgeConversationRecordMessage`), the record those messages make, and the cut-off a host's
 * last word makes.
 */

/**
 * The longest record line a host prints, in bytes, without its newline: what a runner reads of a
 * line in full. It leaves a batch 64 KiB beyond one line for the rest of the message (its type,
 * the session, the number and the part's own keys), so an event a host can print in one line fits
 * in a batch of its own. A host that cannot print an event within it stops its copy there
 * (`too-large`).
 */
export const CONVERSATION_RECORD_LINE_MAX_BYTES = RUNNER_SOCKET_FRAME_LIMIT_BYTES - 64 * 1024;

/**
 * The most a record may hold, in bytes: its batches together, each as
 * `conversationRecordBatchBytes` counts it. A runner never sends a batch that would take a record
 * past it: it stops the copy there and seals the record `too-large`; the cell refuses one that
 * would. A record this size is what a browser reads back whole to show an ended conversation.
 */
export const CONVERSATION_RECORD_MAX_BYTES = 32 * 1024 * 1024;

/**
 * What the side that receives a record's numbered messages (the cell) holds of one session's
 * record, which is all the rules need: how many messages it holds (so the next it takes is
 * numbered `held`), how many bytes its batches take, and whether the last is the seal. The
 * messages themselves are kept where the side keeps records; a repeat is compared with the one it
 * holds (`judgeConversationRecordMessage`'s `held`).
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

/** What to do with a record's numbered message the copy takes. */
export type ConversationRecordCopyStep =
  /**
   * The next message: keep it where the side keeps records, then acknowledge it (`RecordAck` with
   * its `sequence`). `copy` is the copy that holds it.
   */
  | { readonly kind: 'keep'; readonly copy: ConversationRecordCopy }
  /**
   * One the copy holds already, with the same content: a runner resending what it did not see
   * acknowledged. Keep nothing, and acknowledge it again.
   */
  | { readonly kind: 'repeat' };

/**
 * What the side that receives a record's numbered messages does with the next one, `message`, read
 * by `readRunnerMessage` for the session `copy` is of. `held` is the message the copy holds at
 * `message.sequence`, as it was read, or null when it holds none there (`message.sequence` is
 * `copy.held` or past it); it is compared whatever order the stored JSON keeps its keys in.
 *
 * Refused, each with a reason that names the field and never what it held, so it can be logged
 * and sent back (`RecordRefusal`): a gap (a batch whose `sequence` is past the next), a repeat with
 * other content (a message under a number the copy holds that is not the one it holds), a batch
 * after the seal, a seal with batches missing (past the next number, or below the batches held),
 * and a batch that would take the record past `CONVERSATION_RECORD_MAX_BYTES`. Never throws.
 */
export function judgeConversationRecordMessage(
  copy: ConversationRecordCopy,
  message: RecordBatch | RecordSeal,
  held: RecordBatch | RecordSeal | null,
): ReadResult<ConversationRecordCopyStep> {
  const { sequence } = message;
  if (sequence < copy.held) return judgeRepeat(message, held);
  if (copy.sealed) {
    return refused(
      message.type === 'record.seal'
        ? '`sequence` comes after the seal: the record is sealed already'
        : '`sequence` comes after the seal: no batch follows a sealed record',
    );
  }
  if (sequence > copy.held) {
    return refused(
      message.type === 'record.seal'
        ? '`sequence` leaves batches missing: the seal follows batches the copy does not hold'
        : '`sequence` leaves a gap: a batch before it is missing',
    );
  }
  if (message.type === 'record.seal') {
    // `readRunnerMessage` refuses a seal numbered 0; a copy given one by hand refuses it here.
    if (copy.held === 0) return refused("`sequence` comes before the record's first batch");
    return read({ kind: 'keep', copy: { held: copy.held + 1, bytes: copy.bytes, sealed: true } });
  }
  const bytes = copy.bytes + conversationRecordBatchBytes(message);
  if (bytes > CONVERSATION_RECORD_MAX_BYTES) {
    return refused(
      `\`part\` takes the record past its size cap (${CONVERSATION_RECORD_MAX_BYTES} bytes)`,
    );
  }
  return read({ kind: 'keep', copy: { held: copy.held + 1, bytes, sealed: false } });
}

/** A message under a number the copy holds: the same one again, or refused. */
function judgeRepeat(
  message: RecordBatch | RecordSeal,
  held: RecordBatch | RecordSeal | null,
): ReadResult<ConversationRecordCopyStep> {
  if (held === null || held.sequence !== message.sequence || held.sessionId !== message.sessionId) {
    return refused(
      '`sequence` is one the copy holds, and the message it holds there was not given',
    );
  }
  if (message.type === 'record.seal') {
    if (held.type !== 'record.seal') {
      return refused('`sequence` leaves batches out: the copy holds a batch at it, not the seal');
    }
    if (!sameJson(held.end, message.end)) {
      return refused('`end` is not the end of the seal the copy holds at its `sequence`');
    }
    return read({ kind: 'repeat' });
  }
  if (held.type !== 'record.batch') {
    return refused('`sequence` is the seal the copy holds, not a batch');
  }
  if (!sameJson(held.part, message.part)) {
    return refused('`part` is not the part of the batch the copy holds at its `sequence`');
  }
  return read({ kind: 'repeat' });
}

/**
 * A whole record from the parts of its batches, in `sequence` order, and its end: the seal's, or
 * the cell's own (`conversationRecordEnd` with `unfinished`) for a record no runner sealed. The
 * head is the first part's; the events and the documents are every part's, one part after the
 * other. The documents are read here, as the record's reader reads them: one it cannot keep is
 * left out and named in `droppedAppDocuments`, by its place among the record's documents. Refused
 * when there is no part, when the first has no head and when a later one has one. Never throws.
 */
export function sealConversationRecordParts(input: {
  readonly parts: readonly ConversationRecordPart[];
  readonly end: ConversationRecordEnd;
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
  return sealConversationRecord({ head: first.head, events, appDocuments, end: input.end });
}

/**
 * The record's `cutOff` from what its host last said of its copy: null when the host said it is
 * `whole`, `copy-fell-behind` and `too-large` when it said so, and `unfinished` when it said
 * nothing (`null`: no `record-done` before the session ended, as when the host crashed or the
 * sandbox's lifetime ran out). A sealer that cut the copy itself (over the size cap) says so
 * instead.
 */
export function cutOffForHostCopy(
  copy: HostRecordCopyOutcome | null,
): ConversationRecordCutOff | null {
  switch (copy) {
    case 'whole':
      return null;
    case 'fell-behind':
      return 'copy-fell-behind';
    case 'too-large':
      return 'too-large';
    case null:
      return 'unfinished';
  }
}
