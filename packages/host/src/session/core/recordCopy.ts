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
 */
import {
  CONVERSATION_RECORD_LINE_MAX_BYTES,
  CONVERSATION_RECORD_MAX_BYTES,
} from '@consola/runner-protocol';
import type { HostRecordDone } from '@consola/runner-protocol';

/** Why a copy stopped before the session did. */
export type RecordCopyStop = 'fell-behind' | 'too-large';

/** What the host has printed of its record so far. */
export type RecordCopy = {
  /** The bytes of every record line printed, the head's included, in UTF-8 without newlines. */
  readonly bytes: number;
  /** How many `record-event` lines it printed. */
  readonly events: number;
  /** How many `record-app-document` lines it printed (none until 42.46, CON-214). */
  readonly appDocuments: number;
  /** The sequence of the last event printed; 0 before any. */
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
};

export const RECORD_LIMITS: RecordLimits = {
  lineMaxBytes: CONVERSATION_RECORD_LINE_MAX_BYTES,
  recordMaxBytes: CONVERSATION_RECORD_MAX_BYTES,
};

/** A copy whose head, `headBytes` long, is printed. */
export const startedCopy = (headBytes: number): RecordCopy => ({
  bytes: headBytes,
  events: 0,
  appDocuments: 0,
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
