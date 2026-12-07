// @effect-diagnostics nodeBuiltinImport:off - An app document's digest is Node's SHA-256.
/**
 * The session's record on stdout, for its runner to copy out before the sandbox stops
 * (`@consola/runner-protocol`, "Copying a record out"): `record-head` once, then a `record-event`
 * for each event the session's own thread stores, what is stored when it starts and each new one
 * after, in order, then `record-done` when the session stops. Which line may go next, and what
 * `record-done` says, are `../core/recordCopy.ts`'s.
 *
 * Printing never holds up a turn. The events come from the thread's bounded subscription
 * (`ThreadHandle.events`, t3's `streamStoredEventsFrom`): t3 publishes every event to an unbounded
 * hub and buffers what a subscriber has not taken yet, up to its budget (1,000 events or 8 MiB),
 * and a subscriber that falls past it is failed, never waited for. A line is handed on only once
 * the one before it is written, so a pipe the runner reads slowly slows the copy, never the
 * thread. A copy whose subscription fails stops there and says `fell-behind`. A reader that takes
 * nothing at all holds up the copy's end only so long (`HOST_END_WRITE_WAIT`): then it is let go.
 *
 * Whole means up to the thread's end, not up to a moment. As the session stops, the thread is
 * stopped first (`ThreadHandle.stop`): no command a client sends reaches it from then on, and t3's
 * shutdown stores what it stores as it stops a run (the run cut off, a request left open); then
 * the copy prints through the last event the thread stored, read fresh, before `record-done`.
 *
 * An MCP app's document goes into the record after the first event that names it (a tool item
 * whose output names the app, `mcpAppFromToolItem`), read from where the orchestration saved it
 * (`ThreadHandle.appDocument`): a `record-app-document` line with its entry (its attachment id, the
 * SHA-256 and length of its bytes, the policy the tool declared), then, unless an entry before it
 * printed the same bytes, a `record-app-document-chunk` line for each piece of its text
 * (`appDocumentChunks`). What fits is `admitAppDocument`'s; one whose bytes do not fit, or are not
 * text, has its entry printed alone, and the cell leaves it out and names it.
 *
 * A runner that takes the session over gets the record again from where its cell's copy stands
 * (`followRecord`, `followServer.ts`): the printer before hands the copy over without ending it
 * (`RecordPrinter.handOver`), and a printer of its own prints from the point (`from`). The
 * session's end reaches whichever printer prints then.
 */
import { createHash } from 'node:crypto';
import { encodeConversationRecordEvent } from '@consola/conversation/conversationRecord';
import type { OrchestrationV2StoredEvent } from '@consola/conversation';
import { mcpAppFromToolItem } from '@consola/harness-core/shared/toolOutput';
import {
  CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES,
  EMPTY_RECORD_COPY_POINT,
  CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES,
  conversationRecordHead,
  readConversationRecordAppDocument,
} from '@consola/runner-protocol';
import type {
  ConversationRecordAppDocument,
  HostLine,
  RecordCopyPoint,
} from '@consola/runner-protocol';
import * as Cause from 'effect/Cause';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Scope from 'effect/Scope';
import * as Semaphore from 'effect/Semaphore';
import * as Stream from 'effect/Stream';
import type { ThreadHandle } from '../../runtime/threadRuntime.ts';
import {
  admitAppDocument,
  admitEvent,
  copyDone,
  fellBehind,
  RECORD_LIMITS,
  skipped,
  startedCopy,
} from '../core/recordCopy.ts';
import type { RecordCopy, RecordLimits } from '../core/recordCopy.ts';
import { HOST_END_WRITE_WAIT } from './hostOutput.ts';
import { encodeHostLine } from './stdoutEvents.ts';

/**
 * How long the copy's end may take: the thread's stop and printing what it stored, together, under
 * the runner's wait for `record-done` (10 s, `@consola/runner`'s `HOST_FINISH_GRACE`). Past it,
 * `record-done` says `fell-behind`; a stop under way is let finish first, since t3's shutdown is
 * not cut short.
 */
export const RECORD_CATCH_UP = Duration.seconds(8);

/** How often the stopping copy looks whether it has caught up. */
const CATCH_UP_POLL = Duration.millis(20);

/** A printed line's length as the pipe carries it: bytes of UTF-8, without its newline. */
const lineBytes = (text: string): number => Buffer.byteLength(text, 'utf8') - 1;

/**
 * The `record-head` line for the session's thread, which started when its first event was stored,
 * or null when the protocol's reader would refuse that head (an id too long to name a record).
 */
const headLine = (sessionId: string, first: OrchestrationV2StoredEvent): string | null => {
  try {
    return encodeHostLine({
      type: 'record-head',
      head: conversationRecordHead({
        threadId: sessionId,
        startedAt: DateTime.formatIso(first.event.occurredAt),
      }),
    });
  } catch {
    return null;
  }
};

/**
 * A document's text in chunks of at most `CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES` of
 * UTF-8, each cut where a character starts, so each is text of its own and the chunks joined are
 * the document's bytes; or null when the bytes are not UTF-8 (a document is saved as text, so an
 * honest one always is).
 */
export function appDocumentChunks(
  bytes: Uint8Array,
  maxBytes: number = CONVERSATION_RECORD_APP_DOCUMENT_CHUNK_MAX_BYTES,
): string[] | null {
  // `ignoreBOM`: a default decoder drops a byte order mark that starts what it decodes, so a
  // document that starts with one (t3 keeps it), or a chunk cut just before a U+FEFF, would lose
  // it, and the cell would find the bytes not the entry's.
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const chunks: string[] = [];
  let start = 0;
  try {
    while (start < bytes.length) {
      let end = Math.min(start + maxBytes, bytes.length);
      // A continuation byte (10xxxxxx) is inside a character: cut before the byte that starts it.
      while (end < bytes.length && end > start && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
      if (end === start) return null;
      chunks.push(decoder.decode(bytes.subarray(start, end)));
      start = end;
    }
  } catch {
    return null;
  }
  return chunks;
}

/**
 * The entry of an app document whose bytes cannot be had (not saved, unreadable, or one no entry
 * with its bytes can hold): its attachment id, with a digest no bytes have (all zeros) and no
 * length. No chunk ever carries it, so the cell leaves it out and names it, and its tool shows as
 * a plain row; refused only for an id no entry can name.
 */
export const unsavedAppDocument = (attachmentId: string) =>
  readConversationRecordAppDocument({ attachmentId, sha256: '0'.repeat(64), bytes: 0 });

/** The app an event's tool item names, by the attachment its document is saved as. */
const appNamedBy = (stored: OrchestrationV2StoredEvent) => {
  const { event } = stored;
  if (event.type !== 'turn-item.updated' || event.payload.type !== 'dynamic_tool') return undefined;
  return mcpAppFromToolItem(event.payload);
};

/** The record being printed. */
export type RecordPrinter = {
  /**
   * The copy's end: the thread is stopped (`ThreadHandle.stop`: no command reaches it from then
   * on, and what t3's shutdown stores is stored), everything it stored is printed (the stop and
   * this within `RECORD_CATCH_UP`), the copy stops, and `record-done` says whether it is whole and
   * how many lines the record holds (its totals: from a point, those before it too). Once; again,
   * it does nothing. The printer's scope does it as it closes, so a session that stops however it
   * stops (a signal, a failure) prints it. Nothing of the record is printed after it. A copy with
   * no head (the thread stored no event) prints no `record-done`: there is no record.
   *
   * It ends in bounded time whatever the reader does. Once the catch-up is over, a line still in
   * hand is let finish for `HOST_END_WRITE_WAIT`; past that the reader is let go (`letGo`: the
   * line resumes, and every line after it, `record-done` included, is dropped). `record-done`
   * waits for its reader `HOST_END_WRITE_WAIT` at most.
   */
  readonly done: Effect.Effect<void>;
  /**
   * For a takeover: stops printing without ending the copy. Its following stops (a line in hand is
   * let finish, so let its reader go first, `HostOutput.letGo`), and from then on `done` does
   * nothing, nor does its scope's close: the thread is not stopped and no `record-done` is
   * printed. Another printer prints the record again, from where the new reader's cell holds it
   * (`followRecord`). Once `done` has begun, it does nothing.
   */
  readonly handOver: Effect.Effect<void>;
};

/** What `printRecord` prints, and where. */
export type PrintRecordOptions = {
  readonly handle: Pick<ThreadHandle, 'events' | 'stop' | 'appDocument'>;
  readonly sessionId: string;
  readonly write: (text: string) => Effect.Effect<void>;
  /** The protocol's (`RECORD_LIMITS`) unless a test makes them smaller. */
  readonly limits?: RecordLimits;
  /** `RECORD_CATCH_UP` unless a test shortens it. */
  readonly catchUp?: Duration.Input;
  /**
   * Lets the reader go (`HostOutput.letGo`): the line it holds resumes, and every line after it is
   * dropped. The copy's end runs it when a line in hand outlasts `HOST_END_WRITE_WAIT`. Nothing,
   * unless given: a test's collector never holds a line.
   */
  readonly letGo?: Effect.Effect<void>;
  /**
   * Prints from here, as a runner that takes the session over does (the copy its cell holds is
   * `from`'s counts): the head only when the cell holds no batch, and none of the first
   * `from.events` events or `from.appDocuments` documents. Those are still admitted as a first
   * print admits them, so the caps and `record-done`'s counts are the record's totals. A document
   * among the first is never printed again, its chunks included, even when the point cut them: the
   * cell leaves it out and names it ("Cloud · Design: Shared runner pools",
   * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38).
   */
  readonly from?: RecordCopyPoint;
};

/**
 * Starts printing the session's record in the caller's scope: the head with the first event (its
 * `startedAt` that event's time, the thread's creation), then every event of `handle.events()`.
 * `write` prints one line's text (its newline included) and returns once it is written, as
 * `HostOutput.write` does.
 */
export const printRecord = (
  options: PrintRecordOptions,
): Effect.Effect<RecordPrinter, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { handle, sessionId, write } = options;
    const limits = options.limits ?? RECORD_LIMITS;
    const letGo = options.letGo ?? Effect.void;
    const skip = skipped(options.from ?? EMPTY_RECORD_COPY_POINT);
    let copy: RecordCopy | null = null;
    let followed = false;
    // Whether an event's lines are being printed: its line in hand not yet written.
    let printing = false;
    // The documents whose entries were printed, by attachment id, and the bytes printed, by hash.
    const entered = new Set<string>();
    const sent = new Set<string>();

    // A document's entry with no bytes after it, when it fits: the cell leaves it out and names it.
    const printEntryAlone = (
      document: ConversationRecordAppDocument,
      held: boolean,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (copy === null) return;
        const entry = encodeHostLine({ type: 'record-app-document', document });
        const next = admitAppDocument(
          copy,
          { entryBytes: lineBytes(entry), chunkBytes: null },
          limits,
        );
        copy = next.copy;
        if (next.print !== 'nothing' && !held) yield* write(entry);
      });

    // A saved document's lines, after the event that first names it: its entry, then its bytes
    // when they fit and no entry before it printed them. It never stops the copy.
    const printAppDocument = (stored: OrchestrationV2StoredEvent): Effect.Effect<void> =>
      Effect.gen(function* () {
        const app = appNamedBy(stored);
        if (app === undefined || entered.has(app.attachmentId) || copy === null) return;
        entered.add(app.attachmentId);
        // Among the entries the point holds: counted as a first print counts it, never printed.
        const held = copy.appDocuments < skip.appDocuments;
        const bytes = yield* handle.appDocument(app.attachmentId);
        const read =
          bytes === null
            ? null
            : readConversationRecordAppDocument({
                attachmentId: app.attachmentId,
                sha256: createHash('sha256').update(bytes).digest('hex'),
                bytes: bytes.byteLength,
                ...(app.csp === undefined ? {} : { csp: app.csp }),
              });
        if (bytes === null || read === null || !read.ok) {
          // Its bytes cannot be had, or no entry holds them as the tool declared them: it is still
          // named, with none, so the cell names it left out, never silently, and never keeps its
          // bytes under another policy than the tool's.
          yield* Effect.logWarning(
            read === null || read.ok
              ? `The record of session ${sessionId} names app document ${app.attachmentId}, which is not saved or cannot be read (a link, or past ${CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES} bytes): its tool shows as a plain row.`
              : `The record of session ${sessionId} leaves app document ${app.attachmentId} out: ${read.reason}.`,
          );
          const unsaved = unsavedAppDocument(app.attachmentId);
          if (unsaved.ok) yield* printEntryAlone(unsaved.value, held);
          return;
        }
        const document: ConversationRecordAppDocument = read.value;
        const entry = encodeHostLine({ type: 'record-app-document', document });
        const texts = sent.has(document.sha256) ? [] : appDocumentChunks(bytes);
        const chunks = (texts ?? []).map((text, index) =>
          encodeHostLine({
            type: 'record-app-document-chunk',
            chunk: { sha256: document.sha256, index, text },
          }),
        );
        const next = admitAppDocument(
          copy,
          {
            entryBytes: lineBytes(entry),
            chunkBytes: texts === null ? null : chunks.map(lineBytes),
          },
          limits,
        );
        copy = next.copy;
        if (next.print === 'nothing') return;
        if (!held) yield* write(entry);
        if (next.print === 'entry') {
          if (!held) {
            yield* Effect.logWarning(
              `The record of session ${sessionId} leaves out app document ${app.attachmentId}'s bytes: they do not fit, or are not text. Its tool shows as a plain row.`,
            );
          }
          return;
        }
        if (!held) for (const chunk of chunks) yield* write(chunk);
        sent.add(document.sha256);
      });

    // One event's lines, all or nothing: once a line is handed on, it is counted, so an
    // interruption waits for the line in hand rather than leave `record-done`'s counts wrong.
    const printEvent = (stored: OrchestrationV2StoredEvent): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        printing = true;
        if (copy === null) {
          const head = headLine(sessionId, stored);
          if (head === null) {
            yield* Effect.logWarning(
              `Session ${sessionId} has no record: its id cannot name a record's thread.`,
            );
            return false;
          }
          copy = startedCopy(lineBytes(head));
          if (!skip.head) yield* write(head);
        }
        const text = encodeHostLine({
          type: 'record-event',
          event: encodeConversationRecordEvent(stored),
        });
        const next = admitEvent(
          copy,
          { sequence: stored.sequence, lineBytes: lineBytes(text) },
          limits,
        );
        copy = next.copy;
        if (!next.print) {
          yield* Effect.logWarning(
            `The record of session ${sessionId} stops before event ${stored.sequence}: it is too large to copy out.`,
          );
          return false;
        }
        if (copy.events > skip.events) yield* write(text);
        yield* printAppDocument(stored);
        return true;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            printing = false;
          }),
        ),
        Effect.uninterruptible,
      );

    const following = yield* handle.events().pipe(
      Stream.runForEachWhile(printEvent),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning(
            `The record of session ${sessionId} could not keep up with its thread, so it stops here.`,
            cause,
          ).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (copy !== null) copy = fellBehind(copy);
              }),
            ),
          ),
      ),
      Effect.ensuring(Effect.sync(() => (followed = true))),
      Effect.forkScoped,
    );

    let doneAsked = false;
    // The thread's last stored sequence once it is stopped, or null until its stop answers.
    let storedThrough: number | null = null;
    // Caught up: everything stored is printed and written, no line of it still in hand.
    const caughtUp = () =>
      followed ||
      (copy !== null &&
        !printing &&
        (copy.stopped !== null || (storedThrough !== null && copy.lastSequence >= storedThrough)));
    // Whether the printer ended within `HOST_END_WRITE_WAIT`: at once when it has caught up, once
    // its line in hand is written otherwise. The wait runs interruptibly, inside `done`'s
    // uninterruptible end, so its timeout can win.
    const printerEnded = Fiber.interrupt(following).pipe(
      Effect.as(true),
      Effect.interruptible,
      Effect.timeoutOrElse({ duration: HOST_END_WRITE_WAIT, orElse: () => Effect.succeed(false) }),
    );
    const done = Effect.gen(function* () {
      if (doneAsked) return;
      doneAsked = true;
      yield* Effect.gen(function* () {
        storedThrough = yield* handle.stop;
        while (!caughtUp()) yield* Effect.sleep(CATCH_UP_POLL);
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            `Session ${sessionId}'s thread could not be read as it stopped, so its record cannot be whole.`,
            error,
          ),
        ),
        Effect.timeoutOrElse({
          duration: options.catchUp ?? RECORD_CATCH_UP,
          orElse: () => Effect.void,
        }),
      );
      if (!(yield* printerEnded)) {
        // Its reader takes nothing: let it go, so the line in hand resumes and the printer ends.
        yield* Effect.logWarning(
          `The record of session ${sessionId}: its reader took no line for ${Duration.format(HOST_END_WRITE_WAIT)}, so it is let go, and no more of the record reaches it.`,
        );
        yield* letGo;
        if (!(yield* printerEnded)) {
          // Never `record-done` while a line of the record may still come after it.
          yield* Effect.logWarning(
            `The record of session ${sessionId} has a line still in hand, so it ends with no record-done.`,
          );
          return;
        }
      }
      const printed: RecordCopy | null = copy;
      if (printed === null) return;
      const line: HostLine = { type: 'record-done', ...copyDone(printed, storedThrough) };
      yield* write(encodeHostLine(line)).pipe(
        Effect.interruptible,
        Effect.timeoutOrElse({ duration: HOST_END_WRITE_WAIT, orElse: () => Effect.void }),
      );
    }).pipe(Effect.uninterruptible);
    yield* Effect.addFinalizer(() => done);
    // Disarms `done` first, so neither it nor the scope's close stops the thread or prints
    // `record-done`; then the following ends, its line in hand let finish.
    const handOver = Effect.suspend(() => {
      if (doneAsked) return Effect.void;
      doneAsked = true;
      return Fiber.interrupt(following);
    }).pipe(Effect.asVoid, Effect.uninterruptible);
    return { done, handOver };
  });

/**
 * The session's record, printed by one printer at a time: from the start on the host's first
 * reader, and again from a point on each follower that takes the session over ("Cloud · Design:
 * Shared runner pools", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38).
 */
export type FollowedRecord = {
  /**
   * The copy's end, on the printer printing now (`RecordPrinter.done`), whichever it is. Once; the
   * caller's scope does it as it closes. Close every follower's way in first: a takeover after it
   * does nothing.
   */
  readonly done: Effect.Effect<void>;
  /**
   * A takeover's half of the record: the printer printing now hands the copy over
   * (`RecordPrinter.handOver`: no `record-done`, the thread not stopped) and its scope closes;
   * `newReader` runs (the new reader becomes the output, and is told where the session stands);
   * then a printer of its own, in a scope of its own, prints the record again from `from`. Let the
   * reader before go first (`HostOutput.letGo`), so the printer's line in hand resumes. One at a
   * time. `newReader` may be interrupted: a printer starts all the same, so the session's end
   * always reaches one. Answers false, having done nothing, once the copy has ended.
   */
  readonly followFrom: (
    from: RecordCopyPoint,
    newReader: Effect.Effect<void>,
  ) => Effect.Effect<boolean>;
};

/**
 * Prints the session's record from the start (`printRecord`, with `options`), in a scope of its
 * own, and lets a takeover print it again from a point (`FollowedRecord.followFrom`). The caller's
 * scope ends the copy as it closes, on the printer printing then.
 */
export const followRecord = (
  options: Omit<PrintRecordOptions, 'from'>,
): Effect.Effect<FollowedRecord, never, Scope.Scope> =>
  Effect.gen(function* () {
    // One takeover at a time, and none while the copy ends.
    const turn = yield* Semaphore.make(1);
    let ended = false;
    let printing: { readonly printer: RecordPrinter; readonly scope: Scope.Closeable } | null =
      null;
    // A printer in a scope of its own, which only this closes: the caller's scope never ends a
    // printer behind a takeover's back.
    const start = Effect.fn('followRecord.start')(function* (from: RecordCopyPoint | undefined) {
      const scope = yield* Scope.make();
      const printer = yield* printRecord(from === undefined ? options : { ...options, from }).pipe(
        Scope.provide(scope),
      );
      printing = { printer, scope };
    });
    const done = turn.withPermit(
      Effect.gen(function* () {
        ended = true;
        const now = printing;
        if (now === null) return;
        printing = null;
        yield* now.printer.done;
        yield* Scope.close(now.scope, Exit.void);
      }),
    );
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* start(undefined);
        yield* Effect.addFinalizer(() => done);
      }),
    );
    const followFrom = (from: RecordCopyPoint, newReader: Effect.Effect<void>) =>
      turn.withPermit(
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            if (ended) return false;
            const before = printing;
            printing = null;
            if (before !== null) {
              yield* before.printer.handOver;
              yield* Scope.close(before.scope, Exit.void);
            }
            yield* Effect.exit(restore(newReader));
            yield* start(from);
            return true;
          }),
        ),
      );
    const followed: FollowedRecord = { done: Effect.uninterruptible(done), followFrom };
    return followed;
  });
