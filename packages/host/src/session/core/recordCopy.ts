/**
 * The session host's copy of its record, as lines on stdout (`@consola/runner-protocol`, "Copying
 * a record out"): which line it may print next, and what its `record-done` says. Pure: the
 * adapter that prints (`session/adapters/stdoutRecord.ts`) measures each line and asks here.
 *
 * A copy is the head, then each event of the session's own thread in order, and stops for good at
 * the first it cannot print: an event whose line would pass `CONVERSATION_RECORD_LINE_MAX_BYTES`,
 * or that would take the record past `CONVERSATION_RECORD_MAX_BYTES` (`too-large`), or a copy that
 * could not keep up with the thread (`fell-behind`). So the events it printed are always the first
 * of the thread's, and `record-done` says whether that is all of them.
 *
 * An MCP app document the session saved goes after the first event that names it: its entry, then
 * its bytes in chunks (42.46, CON-214). A document never stops the copy. One whose bytes would not
 * fit (past the record's cap, or past `APP_DOCUMENTS_MAX_BYTES`, the share of it documents may
 * take, so they never crowd out the conversation's own events) has its entry printed alone, and
 * the cell leaves it out and names it, so its tool shows as a plain row, never silently.
 */
import {
  CONVERSATION_RECORD_LINE_MAX_BYTES,
  CONVERSATION_RECORD_MAX_BYTES,
} from '@consola/runner-protocol';
import type { HostRecordDone, RecordCopyPoint } from '@consola/runner-protocol';

/** Why a copy stopped before the session did. */
export type RecordCopyStop = 'fell-behind' | 'too-large';

/**
 * The host's record so far, counted as a first print counts it: a print from a point counts the
 * lines before the point as well, though it leaves them unprinted (`skipped`). So the counts are
 * the record's totals: after a print from a point, `events` and `appDocuments` are the point's
 * counts plus the lines that print printed, which is what `record-done` says.
 */
export type RecordCopy = {
  /** The bytes of every record line counted, the head's included, in UTF-8 without newlines. */
  readonly bytes: number;
  /** How many `record-event` lines the record holds. */
  readonly events: number;
  /** How many `record-app-document` lines the record holds. */
  readonly appDocuments: number;
  /** The bytes of the record's `record-app-document-chunk` lines, which count in `bytes` too. */
  readonly documentBytes: number;
  /** The sequence of the last event counted; 0 before any. */
  readonly lastSequence: number;
  /** Why it stopped early, or null while it goes on. */
  readonly stopped: RecordCopyStop | null;
};

/** The limits a copy is held to: the protocol's, unless a test makes them smaller. */
export type RecordLimits = {
  /** The longest record line, in bytes of UTF-8 without its newline. */
  readonly lineMaxBytes: number;
  /** The most the record's lines may hold together. */
  readonly recordMaxBytes: number;
  /** The most of that the documents' chunk lines may take together. */
  readonly appDocumentsMaxBytes: number;
};

/**
 * The most of a record the MCP app documents' bytes may take, their chunk lines together: half
 * its cap (16 MiB), so a session's apps leave its conversation room. A document past it is left
 * out, never the events after it.
 */
export const APP_DOCUMENTS_MAX_BYTES = CONVERSATION_RECORD_MAX_BYTES / 2;

export const RECORD_LIMITS: RecordLimits = {
  lineMaxBytes: CONVERSATION_RECORD_LINE_MAX_BYTES,
  recordMaxBytes: CONVERSATION_RECORD_MAX_BYTES,
  appDocumentsMaxBytes: APP_DOCUMENTS_MAX_BYTES,
};

/**
 * What printing from `point` leaves unprinted: the head when cloud-api holds batch 0 (the one that
 * carries it), then the first events and documents it names. They are still counted, so the caps
 * and `record-done` are the record's, never the second print's alone.
 */
export const skipped = (
  point: RecordCopyPoint,
): { readonly head: boolean; readonly events: number; readonly appDocuments: number } => ({
  head: point.held > 0,
  events: point.events,
  appDocuments: point.appDocuments,
});

/** A copy whose head, `headBytes` long, is printed. */
export const startedCopy = (headBytes: number): RecordCopy => ({
  bytes: headBytes,
  events: 0,
  appDocuments: 0,
  documentBytes: 0,
  lastSequence: 0,
  stopped: null,
});

/**
 * The copy after the next event's line, `lineBytes` long, if it may be printed (`print: true`),
 * or the copy stopped `too-large` (`print: false`). A copy that stopped prints nothing more.
 */
export function admitEvent(
  copy: RecordCopy,
  event: { readonly sequence: number; readonly lineBytes: number },
  limits: RecordLimits = RECORD_LIMITS,
): { readonly print: boolean; readonly copy: RecordCopy } {
  if (copy.stopped !== null) return { print: false, copy };
  if (
    event.lineBytes > limits.lineMaxBytes ||
    copy.bytes + event.lineBytes > limits.recordMaxBytes
  ) {
    return { print: false, copy: { ...copy, stopped: 'too-large' } };
  }
  return {
    print: true,
    copy: {
      ...copy,
      bytes: copy.bytes + event.lineBytes,
      events: copy.events + 1,
      lastSequence: event.sequence,
    },
  };
}

/**
 * What of an MCP app document may be printed: its entry and its bytes (`entry-and-bytes`), its
 * entry alone (`entry`), or nothing. `entryBytes` is its entry's line; `chunkBytes` its chunk
 * lines, empty when an entry before it printed the same bytes, or null when it has none to print
 * (its bytes are not text). A copy that stopped prints nothing, and so does one with no room left
 * for the entry; bytes go only when every chunk's line fits in a line, and all of them in what
 * the record and its documents' share have left. A document never stops the copy.
 */
export function admitAppDocument(
  copy: RecordCopy,
  document: { readonly entryBytes: number; readonly chunkBytes: readonly number[] | null },
  limits: RecordLimits = RECORD_LIMITS,
): { readonly print: 'entry-and-bytes' | 'entry' | 'nothing'; readonly copy: RecordCopy } {
  if (copy.stopped !== null) return { print: 'nothing', copy };
  const { entryBytes, chunkBytes } = document;
  if (entryBytes > limits.lineMaxBytes || copy.bytes + entryBytes > limits.recordMaxBytes) {
    return { print: 'nothing', copy };
  }
  const withEntry: RecordCopy = {
    ...copy,
    bytes: copy.bytes + entryBytes,
    appDocuments: copy.appDocuments + 1,
  };
  if (chunkBytes === null) return { print: 'entry', copy: withEntry };
  const bytes = chunkBytes.reduce((sum, line) => sum + line, 0);
  if (
    chunkBytes.some((line) => line > limits.lineMaxBytes) ||
    withEntry.bytes + bytes > limits.recordMaxBytes ||
    copy.documentBytes + bytes > limits.appDocumentsMaxBytes
  ) {
    return { print: 'entry', copy: withEntry };
  }
  return {
    print: 'entry-and-bytes',
    copy: {
      ...withEntry,
      bytes: withEntry.bytes + bytes,
      documentBytes: copy.documentBytes + bytes,
    },
  };
}

/** The copy stopped because it could not keep up with the thread, unless it stopped already. */
export const fellBehind = (copy: RecordCopy): RecordCopy =>
  copy.stopped === null ? { ...copy, stopped: 'fell-behind' } : copy;

/**
 * What `record-done` says of a copy as the session stops: why it stopped early, if it did; else
 * `whole` when it printed every event the session's thread stored (`storedThrough`, the last
 * sequence it stored once stopped), and `fell-behind` when some were still to print, or when the
 * thread's end is not known (`null`: its stop did not answer in time).
 */
export function copyDone(copy: RecordCopy, storedThrough: number | null): HostRecordDone {
  const outcome =
    copy.stopped ??
    (storedThrough !== null && copy.lastSequence >= storedThrough ? 'whole' : 'fell-behind');
  return { copy: outcome, events: copy.events, appDocuments: copy.appDocuments };
}
