// What the tests of an ended session's record share (`@consola/conversation/conversationRecord`):
// the record a session's stored events make, or the one its host printed on stdout as a runner
// copies it, read back and folded as a client folds the live stream, to compare with what a
// client watching the session folded.
// @effect-diagnostics nodeBuiltinImport:off - A test checks a document's digest as the cell does.
import { createHash } from 'node:crypto';
import { OrchestrationV2ThreadProjection } from '@consola/conversation';
import type { OrchestrationV2ThreadStreamItem } from '@consola/conversation';
import {
  conversationRecordStream,
  encodeConversationRecord,
  readConversationRecord,
} from '@consola/conversation/conversationRecord';
import {
  conversationRecordEnd,
  cutOffForHostCopy,
  gatherAppDocumentTexts,
  keepAppDocuments,
  readHostLine,
  sealConversationRecordParts,
} from '@consola/runner-protocol';
import type {
  RecordCopyPoint,
  ConversationRecordAppDocument,
  ConversationRecordCutOff,
  DroppedAppDocument,
  ConversationRecordHead,
  HostLine,
  HostRecordDone,
} from '@consola/runner-protocol';
import {
  applyThreadStreamItem,
  initialThreadStreamState,
} from '@consola/conversation/orchestrationV2Projection';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import type { ThreadHandle } from '../runtime/threadRuntime.ts';

/**
 * Folds thread stream items as a client folds the live stream (`applyThreadStreamItem`, the fold
 * `@consola/conversation-client` runs).
 */
export const foldThreadStream = (
  items: Iterable<OrchestrationV2ThreadStreamItem>,
): OrchestrationV2ThreadProjection | null => {
  let state = initialThreadStreamState;
  for (const item of items) state = applyThreadStreamItem(state, item);
  return state.projection;
};

/** A projection as a view reads it, in the wire's JSON, so two can be compared as data. */
export const projectionJson = Schema.encodeSync(
  Schema.toCodecJson(Schema.NullOr(OrchestrationV2ThreadProjection)),
);

/**
 * Waits until the thread stores nothing new for a while (a title is still written after the run
 * completes), and answers the last sequence it stored.
 */
export const quietSequence = Effect.fn('quietSequence')(function* (
  handle: Pick<ThreadHandle, 'snapshotSequence'>,
) {
  let seen = handle.snapshotSequence();
  while (true) {
    yield* Effect.sleep(Duration.millis(300));
    const now = handle.snapshotSequence();
    if (now === seen) return now;
    seen = now;
  }
});

/** JSON text both ways, as a record is printed, carried and kept. */
const JsonText = Schema.fromJsonString(Schema.Unknown);

/**
 * The thread's stored events through `through`, as the host replays them (`events()`), kept as
 * an ended session's whole record, in JSON text as it is printed, carried and kept.
 */
export const keptRecord = Effect.fn('keptRecord')(function* (
  handle: Pick<ThreadHandle, 'events'>,
  sessionId: string,
  through: number,
) {
  const events = Array.from(
    yield* handle.events().pipe(
      Stream.takeUntil((stored) => stored.sequence >= through),
      Stream.runCollect,
    ),
  );
  const [created] = events;
  if (created === undefined) return yield* Effect.die(new Error('no event was stored'));
  return yield* Schema.encodeEffect(JsonText)(
    encodeConversationRecord({
      threadId: sessionId,
      startedAt: DateTime.formatIso(created.event.occurredAt),
      events,
      endedAt: DateTime.formatIso(yield* DateTime.now),
      cutOff: null,
    }),
  ).pipe(Effect.orDie);
});

/**
 * The record `keptRecord` keeps, read back and folded: what a client reading the record shows.
 * Dies when the record is refused, with its reason.
 */
export const storedProjection = Effect.fn('storedProjection')(function* (
  handle: Pick<ThreadHandle, 'events'>,
  sessionId: string,
  through: number,
) {
  const kept = yield* keptRecord(handle, sessionId, through);
  const read = readConversationRecord(
    yield* Schema.decodeEffect(JsonText)(kept).pipe(Effect.orDie),
  );
  if (!read.ok) return yield* Effect.die(new Error(read.reason));
  return foldThreadStream(conversationRecordStream(read.value));
});

/** A session's record as its host printed it, read line by line as a runner reads it. */
export type PrintedRecord = {
  /** The `record-head`'s head, if the first record line was one. */
  readonly head: ConversationRecordHead | null;
  /** Each `record-event`'s event, in order, before `record-done`. */
  readonly events: readonly unknown[];
  /** Each `record-app-document`'s entry, in order, before `record-done`. */
  readonly appDocuments: readonly unknown[];
  /** Each `record-app-document-chunk`'s chunk, in order, before `record-done`. */
  readonly appDocumentChunks: readonly unknown[];
  /** What `record-done` said, or null before it. */
  readonly done: HostRecordDone | null;
  /** The record lines after `record-done`, which a runner does not take. */
  readonly after: readonly HostLine[];
  /**
   * Whether the lines came in the protocol's order: the head first, then events (each document's
   * entry and chunks after one), then done.
   */
  readonly inOrder: boolean;
};

/**
 * The record lines among `printed` (stdout's lines, each with its newline or without), read as a
 * runner reads them: each must be one JSON object on one line with its `type` first, which a
 * runner reads up to the record's line cap (`{"type":"record-`), and one `readHostLine` takes.
 * Throws on one that is not.
 */
export const printedRecord = (printed: readonly string[]): PrintedRecord => {
  let head: ConversationRecordHead | null = null;
  const events: unknown[] = [];
  const appDocuments: unknown[] = [];
  const appDocumentChunks: unknown[] = [];
  let done: HostRecordDone | null = null;
  const after: HostLine[] = [];
  let inOrder = true;
  let index = 0;
  for (const each of printed) {
    const text = each.endsWith('\n') ? each.slice(0, -1) : each;
    if (!text.startsWith('{"type":"record-')) continue;
    if (text.includes('\n')) throw new Error('a record line holds a newline');
    const read = readHostLine(JSON.parse(text));
    if (!read.ok) throw new Error(`a record line the runner refuses: ${read.reason}`);
    const line = read.value;
    if (done !== null) after.push(line);
    else if (line.type === 'record-head') {
      if (index > 0) inOrder = false;
      head = line.head;
    } else if (line.type === 'record-event') {
      if (head === null) inOrder = false;
      events.push(line.event);
    } else if (line.type === 'record-app-document') {
      if (events.length === 0) inOrder = false;
      appDocuments.push(line.document);
    } else if (line.type === 'record-app-document-chunk') {
      if (appDocuments.length === 0) inOrder = false;
      appDocumentChunks.push(line.chunk);
    } else if (line.type === 'record-done') {
      if (head === null) inOrder = false;
      done = { copy: line.copy, events: line.events, appDocuments: line.appDocuments };
    } else inOrder = false;
    index += 1;
  }
  return { head, events, appDocuments, appDocumentChunks, done, after, inOrder };
};

/**
 * The record a runner seals from what the host printed (its end's `cutOff` by
 * `cutOffForHostCopy`, as the runner writes it), carried as JSON, read back and folded: what a
 * client reading the stored record shows. Throws when the seal or the reader refuses it.
 */
export const sealedPrintedRecord = (
  printed: PrintedRecord,
): {
  readonly cutOff: ConversationRecordCutOff | null;
  readonly projection: OrchestrationV2ThreadProjection | null;
  /** The documents the record keeps, and the ones the seal left out, as the cell seals them. */
  readonly appDocuments: readonly ConversationRecordAppDocument[];
  readonly droppedAppDocuments: readonly DroppedAppDocument[];
  /** The text of each document kept, by its attachment id, as the cell keeps it beside the record. */
  readonly documents: ReadonlyMap<string, string>;
} => {
  if (printed.head === null) throw new Error('the host printed no record head');
  const cutOff = cutOffForHostCopy(printed.done, {
    events: printed.events.length,
    appDocuments: printed.appDocuments.length,
  });
  // The documents' bytes, gathered and checked as the cell does before it keeps them.
  const parts = [
    {
      head: printed.head,
      events: printed.events,
      appDocuments: printed.appDocuments,
      appDocumentChunks: printed.appDocumentChunks,
    },
  ];
  const sha256Of = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const keeper = keepAppDocuments(gatherAppDocumentTexts(parts), sha256Of);
  const seal = sealConversationRecordParts({
    parts,
    end: conversationRecordEnd({ endedAt: DateTime.formatIso(DateTime.nowUnsafe()), cutOff }),
    documentProblem: keeper.problem,
  });
  if (!seal.ok) throw new Error(`the seal refuses the record: ${seal.reason}`);
  // Carried and kept as JSON text, as the runner sends it and the cell serves it.
  const carried = JSON.stringify(seal.value.record);
  const read = readConversationRecord(JSON.parse(carried));
  if (!read.ok) throw new Error(`the reader refuses the record: ${read.reason}`);
  const documents = new Map<string, string>();
  for (const document of read.value.appDocuments) {
    const text = keeper.kept.get(document.sha256);
    if (text !== undefined) documents.set(document.attachmentId, text);
  }
  return {
    cutOff,
    projection: foldThreadStream(conversationRecordStream(read.value)),
    appDocuments: read.value.appDocuments,
    droppedAppDocuments: seal.value.droppedAppDocuments,
    documents,
  };
};

/** A point a runner's batches could end at in a print: the lines before it, and the counts. */
export type PrintPoint = {
  /** How many of the print's lines (record lines only) are before the point. */
  readonly lines: number;
  readonly point: RecordCopyPoint;
};

/**
 * The points a runner's batches could end at in the record lines among `printed`: after the head,
 * after each event's line, and after each document's entry with its chunks (never between them:
 * `cutMidDocument` adds the point after each entry alone, which cuts its chunks). Each holds one
 * batch or more, so `bytes` is positive; the host ignores it.
 */
export const printPoints = (
  printed: readonly string[],
  options: { readonly cutMidDocument?: boolean } = {},
): PrintPoint[] => {
  // A line's type read as a runner finds a record line: its text starts with it, `type` first.
  const isA = (text: string | undefined, type: string) =>
    text?.startsWith(`{"type":"${type}"`) ?? false;
  const lines: string[] = [];
  for (const each of printed) {
    const text = each.endsWith('\n') ? each.slice(0, -1) : each;
    if (text.startsWith('{"type":"record-') && !isA(text, 'record-done')) lines.push(text);
  }
  const points: PrintPoint[] = [];
  let bytes = 0;
  let events = 0;
  let appDocuments = 0;
  lines.forEach((text, index) => {
    bytes += Buffer.byteLength(text, 'utf8');
    const event = isA(text, 'record-event');
    const document = isA(text, 'record-app-document');
    const chunk = isA(text, 'record-app-document-chunk');
    if (event) events += 1;
    if (document) appDocuments += 1;
    const endsHere =
      isA(text, 'record-head') ||
      event ||
      (document && options.cutMidDocument === true) ||
      ((document || chunk) && !isA(lines[index + 1], 'record-app-document-chunk'));
    if (endsHere) {
      points.push({ lines: index + 1, point: { held: 1, bytes, events, appDocuments } });
    }
  });
  return points;
};

/**
 * The record two runners seal from two prints, as the cell joins them: the first print's record
 * lines through `lines`, then every record line of the second, which printed from the point where
 * the first's batches ended. Throws as `sealedPrintedRecord` does.
 */
export const sealedPrintedRecordTwice = (
  first: readonly string[],
  lines: number,
  second: readonly string[],
) => {
  const record = (printed: readonly string[]) =>
    printed.filter((each) => each.startsWith('{"type":"record-'));
  return sealedPrintedRecord(
    printedRecord([
      ...record(first)
        .filter((each) => !each.startsWith('{"type":"record-done"'))
        .slice(0, lines),
      ...record(second),
    ]),
  );
};
