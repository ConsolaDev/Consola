/**
 * How the runner copies each session's record out to the cell, apart from what it touches
 * (`@consola/runner-protocol`'s `AGENTS.md`, "Copying a record out", is the rule; this is the
 * runner's side of it). A session's host prints its record on stdout as lines (`record-head`,
 * `record-event`, `record-app-document`, `record-done`); the runner gathers what each line adds
 * into numbered batches (`record.batch`), each under the socket's frame limit, and seals the
 * record when the session ends (`record.seal`, its end the runner's to write). It holds every
 * message the cell has not acknowledged, and sends it again after each `hello`, when the cell asks
 * (`record.resend`), and when an answer is overdue, until it is acknowledged (`record.ack`), the
 * cell refuses the record (`record.refused`), or the copy is given up.
 *
 * It never reads an event for what it means, never assembles the record and never seals it whole:
 * the cell does, from the batches and the seal. What a line carries (the head, each event, each
 * app document's entry) is scrubbed of the runner's secrets before it is held, in every string and
 * key, as everything else a sandbox prints is before the cell hears it: the agent can print a
 * token into its conversation. A copy is keyed by the session whose sandbox printed the lines,
 * never by anything a line says, so a line can only ever add to its own session's record; and
 * every message is read back as the cell will read it before it goes, so a head naming another
 * session's thread ends the copy here instead of costing the cell anything.
 *
 * Nothing here reaches the machine: the caller hands in the time and acts on each `RecordStep`,
 * the messages to send now (their JSON, in order) and the lines to log
 * (`adapters/recordCopies.ts`).
 */
import {
  CONVERSATION_RECORD_BATCH_MAX_BYTES,
  CONVERSATION_RECORD_GIVE_UP_MS,
  CONVERSATION_RECORD_MAX_BYTES,
  CONVERSATION_RECORD_RESENDS_MAX,
  CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES,
  conversationRecordBatchBytes,
  conversationRecordEnd,
  cutOffForHostCopy,
  readRunnerMessage,
} from '@consola/runner-protocol';
import type {
  ConversationRecordCutOff,
  ConversationRecordHead,
  HostLine,
  HostRecordDone,
  RecordAck,
  RecordBatch,
  RecordRefusal,
  RecordResend,
  RecordSeal,
} from '@consola/runner-protocol';
import { JsonScrubber, utf8Length } from './runnerDecisions.ts';

/**
 * How long the first line of a batch waits for others before its batch is built and sent: a
 * busy session's events go in a few batches a second, not a message each.
 */
export const RECORD_BATCH_WAIT_MS = 1000;

/**
 * How long the runner waits for the cell to answer a copy's oldest unacknowledged message before
 * it sends every unacknowledged message of the copy again (the cell answers nothing while its
 * store fails). Each overdue resend in a row doubles the wait, up to `RECORD_ANSWER_OVERDUE_MAX_MS`,
 * so a cell whose database is down is not sent the same megabytes every half-minute; an answer
 * that moves the copy starts it over.
 */
export const RECORD_ANSWER_OVERDUE_MS = 30_000;
export const RECORD_ANSWER_OVERDUE_MAX_MS = 5 * 60_000;

/** The bounds a copy keeps: the protocol's, and the runner's own timing. A test may shorten them. */
export type RecordCopyLimits = {
  /** The most a batch takes (`CONVERSATION_RECORD_BATCH_MAX_BYTES`, the socket's frame limit). */
  readonly batchMaxBytes: number;
  /** The most a record's batches take together (`CONVERSATION_RECORD_MAX_BYTES`). */
  readonly recordMaxBytes: number;
  /** The most the runner holds of all its copies (`CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES`). */
  readonly holdsMaxBytes: number;
  /** How long, connected, a copy's oldest message may go unacknowledged (`…_GIVE_UP_MS`). */
  readonly giveUpMs: number;
  /** How many times that message may be sent, the first included (`…_RESENDS_MAX`). */
  readonly sendsMax: number;
  readonly batchWaitMs: number;
  readonly overdueMs: number;
  readonly overdueMaxMs: number;
};

export const RECORD_COPY_LIMITS: RecordCopyLimits = {
  batchMaxBytes: CONVERSATION_RECORD_BATCH_MAX_BYTES,
  recordMaxBytes: CONVERSATION_RECORD_MAX_BYTES,
  holdsMaxBytes: CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES,
  giveUpMs: CONVERSATION_RECORD_GIVE_UP_MS,
  sendsMax: CONVERSATION_RECORD_RESENDS_MAX,
  batchWaitMs: RECORD_BATCH_WAIT_MS,
  overdueMs: RECORD_ANSWER_OVERDUE_MS,
  overdueMaxMs: RECORD_ANSWER_OVERDUE_MAX_MS,
};

/** What to do now: the messages to send on the cell's socket, in order, and the lines to log. */
export type RecordStep = {
  /** Each message's JSON, exactly as it was first sent: a resend is the same text. */
  readonly send: readonly string[];
  /** Lines for the runner's log: ids, numbers and the protocol's reasons, never a record's text. */
  readonly log: readonly string[];
};

/** The record's lines: the only host lines a copy takes. */
export type RecordLine = Extract<
  HostLine,
  { type: 'record-head' | 'record-event' | 'record-app-document' | 'record-done' }
>;

const RECORD_LINE_TYPES: ReadonlySet<string> = new Set([
  'record-head',
  'record-event',
  'record-app-document',
  'record-done',
]);

/** Whether `line` is one of the record's, which the runner copies out rather than reports. */
export const isRecordLine = (line: HostLine): line is RecordLine =>
  RECORD_LINE_TYPES.has(line.type);

/** One message the runner built and the cell has not acknowledged. */
type HeldMessage = {
  readonly sequence: number;
  readonly text: string;
  /** As `conversationRecordBatchBytes` counts it. */
  readonly bytes: number;
  /** How many times it went, the first included. */
  sends: number;
  /** When it last went, or null while it has not. */
  lastSentAt: number | null;
  /** When it was built: past the runner's holds, the copy whose oldest is oldest goes first. */
  readonly builtAt: number;
};

type ItemKind = 'events' | 'appDocuments';

/** One session's copy. */
type Copy = {
  readonly sessionId: string;
  /** The head the host printed, once: batch 0 carries it. */
  head: ConversationRecordHead | null;
  /** What the record gained since the last batch, and its items' bytes (each as JSON). */
  pending: {
    events: unknown[];
    appDocuments: unknown[];
    eventsBytes: number;
    documentsBytes: number;
  };
  /** When the first of `pending` came (the head, for batch 0), or null when it holds nothing. */
  pendingSince: number | null;
  /** How many messages it built: the next one's number. */
  built: number;
  /** What its batches take together, as the cell counts a record's size. */
  recordBytes: number;
  /** The messages the cell has not acknowledged, in order. */
  held: HeldMessage[];
  /** The event and document lines it took into the record. */
  taken: { events: number; appDocuments: number };
  /** The host's last word on its copy (`record-done`): after it, nothing is taken. */
  done: HostRecordDone | null;
  /** The runner cut the copy (an event that cannot fit, the record's cap): sealed `too-large`. */
  cut: boolean;
  /** Its session ended: the seal is built, or there was no record to seal. */
  ended: boolean;
  /** The seal is built: once the cell acknowledges it, the copy is done. */
  sealed: boolean;
  /** Given up, refused, or a message its own reader refused: nothing more is taken or sent. */
  dropped: boolean;
  /** When the oldest held message became the oldest. */
  oldestSince: number;
  /** The time connected to the cell that the oldest held message went unacknowledged, before now. */
  oldestConnectedMs: number;
  /** The overdue resends in a row of the oldest held message, which double the next wait. */
  overdueResends: number;
  /** The number the cell last asked a resend from, until an ack moves past it. */
  lastResendFrom: number | null;
};

const emptyPending = (): Copy['pending'] => ({
  events: [],
  appDocuments: [],
  eventsBytes: 0,
  documentsBytes: 0,
});

/** A list of items in JSON, given their bytes and how many: their commas between. */
const listBytes = (bytes: number, count: number): number => bytes + Math.max(0, count - 1);

class Steps {
  readonly send: string[] = [];
  readonly log: string[] = [];
  result(): RecordStep {
    return { send: this.send, log: this.log };
  }
}

/**
 * Every copy the runner holds. One per session whose host printed a record's head, from that head
 * until the cell acknowledges its seal, or the copy is dropped (refused, given up, or refused by
 * its own reader) and its session has ended.
 */
export class RecordCopies {
  private readonly limits: RecordCopyLimits;
  private readonly scrubber: JsonScrubber;
  private readonly copies = new Map<string, Copy>();
  /** When the socket's current connection was greeted, or null while there is none. */
  private connectedSince: number | null = null;

  /**
   * `secrets` are every secret the runner holds (`secretValuesOf`): what a record line carries is
   * scrubbed of them before it is held, as everything else a sandbox prints is before the cell
   * hears it.
   */
  constructor(
    options: {
      readonly limits?: Partial<RecordCopyLimits>;
      readonly secrets?: readonly string[];
    } = {},
  ) {
    this.limits = { ...RECORD_COPY_LIMITS, ...options.limits };
    this.scrubber = new JsonScrubber(options.secrets ?? []);
  }

  /**
   * What a line carries of the record (its head, an event, a document), with every secret the
   * runner holds taken out of its strings and keys (`JsonScrubber`), and its JSON's bytes, as a
   * batch holds it: measured after the scrub, which can make it longer or shorter. Null for a
   * value JSON cannot write, or one nested too deep to walk.
   */
  private prepared(value: unknown): { readonly value: unknown; readonly bytes: number } | null {
    try {
      const text = JSON.stringify(value);
      if (text === undefined) return null;
      if (!this.scrubber.mayHold(text)) return { value, bytes: utf8Length(text) };
      const scrubbed = this.scrubber.scrub(value);
      return { value: scrubbed, bytes: utf8Length(JSON.stringify(scrubbed)) };
    } catch {
      return null;
    }
  }

  /**
   * The sessions whose record the runner is still copying, for `hello`'s `copyingSessionIds`:
   * every copy with a head that is neither dropped nor done. A session is listed from its
   * record's head, so before it leaves `runningSessionIds`, until the cell acknowledges its seal.
   */
  copyingSessionIds(): string[] {
    return [...this.copies.values()]
      .filter((copy) => copy.head !== null && !copy.dropped)
      .map((copy) => copy.sessionId);
  }

  /** What the runner holds of every copy, in bytes: its unacknowledged messages and what it read. */
  get heldBytes(): number {
    let bytes = 0;
    for (const copy of this.copies.values()) bytes += this.bytesOf(copy);
    return bytes;
  }

  /** Whether the runner holds a copy of `sessionId`'s record (dropped ones too, until it ends). */
  holds(sessionId: string): boolean {
    return this.copies.has(sessionId);
  }

  /**
   * One record line `sessionId`'s sandbox printed: the head starts the copy, an event or a
   * document joins the next batch, the host's `record-done` ends what is taken. A line the copy
   * cannot take (an event before the head or after the host's last word, a second head) is left
   * out, and the seal says so when the host's counts do not match what was taken.
   */
  take(sessionId: string, line: RecordLine, nowMs: number): RecordStep {
    const steps = new Steps();
    let copy = this.copies.get(sessionId);
    if (copy === undefined) {
      if (line.type !== 'record-head') return steps.result();
      copy = this.newCopy(sessionId, nowMs);
      this.copies.set(sessionId, copy);
    }
    if (copy.dropped || copy.ended || copy.cut || copy.done !== null) return steps.result();
    switch (line.type) {
      case 'record-head':
        if (copy.head !== null) {
          steps.log.push(`session ${sessionId}: a second record head, left out`);
          break;
        }
        {
          // Scrubbed like the rest: a head whose thread held a secret then names no session's,
          // and its own reader refuses the first batch.
          const head = this.prepared(line.head);
          if (head === null) {
            this.drop(copy, 'its head could not be written', steps);
            break;
          }
          copy.head = head.value as ConversationRecordHead;
        }
        copy.pendingSince = nowMs;
        break;
      case 'record-event':
        if (copy.head !== null) this.takeItem(copy, 'events', line.event, nowMs, steps);
        break;
      case 'record-app-document':
        if (copy.head !== null) this.takeItem(copy, 'appDocuments', line.document, nowMs, steps);
        break;
      case 'record-done': {
        const { type: _type, ...done } = line;
        copy.done = done;
        break;
      }
    }
    this.keepWithinHolds(steps);
    return steps.result();
  }

  /**
   * `sessionId`'s session ended at `endedAt` (a UTC time in ISO form): what is pending goes in a
   * last batch, then the seal, its cut-off from the host's last word and the lines taken
   * (`cutOffForHostCopy`: no `record-done` is `unfinished`), or `too-large` when the runner cut
   * the copy. A session that printed no head has no record, and nothing is sent.
   */
  end(sessionId: string, endedAt: string, nowMs: number): RecordStep {
    const steps = new Steps();
    const copy = this.copies.get(sessionId);
    if (copy === undefined || copy.ended) return steps.result();
    copy.ended = true;
    if (!copy.dropped) this.flush(copy, nowMs, steps);
    if (copy.dropped || copy.built === 0) {
      this.copies.delete(sessionId);
      return steps.result();
    }
    const cutOff: ConversationRecordCutOff | null = copy.cut
      ? 'too-large'
      : cutOffForHostCopy(copy.done, copy.taken);
    let seal: RecordSeal;
    try {
      seal = {
        type: 'record.seal',
        sessionId,
        sequence: copy.built,
        end: conversationRecordEnd({ endedAt, cutOff }),
      };
    } catch {
      this.drop(copy, 'its end could not be written', steps);
      return steps.result();
    }
    if (this.hold(copy, seal, nowMs, steps)) copy.sealed = true;
    return steps.result();
  }

  /** The cell's answer to one of a copy's messages. */
  answer(message: RecordAck | RecordResend | RecordRefusal, nowMs: number): RecordStep {
    const steps = new Steps();
    const copy = this.copies.get(message.sessionId);
    if (copy === undefined || copy.dropped) return steps.result();
    switch (message.type) {
      case 'record.ack':
        this.acknowledged(copy, message.sequence, nowMs, steps);
        break;
      case 'record.resend':
        this.resendFrom(copy, message.sequence, nowMs, steps);
        break;
      case 'record.refused':
        this.drop(copy, `the cell refused it at ${message.sequence} (${message.reason})`, steps);
        break;
    }
    return steps.result();
  }

  /**
   * A connection said `hello`: every copy's unacknowledged messages go again, in order, and the
   * time connected counts from now.
   */
  greeted(nowMs: number): RecordStep {
    const steps = new Steps();
    this.connectedSince = nowMs;
    for (const copy of [...this.copies.values()]) {
      if (copy.dropped) continue;
      copy.lastResendFrom = null;
      this.sendFrom(copy, 0, nowMs, steps);
    }
    return steps.result();
  }

  /** The connection closed: the time connected stops counting until the next `hello`. */
  closed(nowMs: number): void {
    const since = this.connectedSince;
    if (since === null) return;
    for (const copy of this.copies.values()) {
      if (copy.held.length > 0) {
        copy.oldestConnectedMs += nowMs - Math.max(since, copy.oldestSince);
      }
    }
    this.connectedSince = null;
  }

  /**
   * What time alone moves: each batch whose first line has waited `batchWaitMs` is built and sent;
   * while connected, a copy whose oldest message went unacknowledged for `giveUpMs` connected is
   * given up, and one whose answer is overdue is sent again from its oldest message.
   */
  tick(nowMs: number): RecordStep {
    const steps = new Steps();
    for (const copy of [...this.copies.values()]) {
      if (copy.dropped) continue;
      if (copy.pendingSince !== null && nowMs - copy.pendingSince >= this.limits.batchWaitMs) {
        this.flush(copy, nowMs, steps);
      }
      if (copy.dropped || this.connectedSince === null) continue;
      const oldest = copy.held[0];
      if (oldest === undefined) continue;
      if (this.connectedFor(copy, nowMs) >= this.limits.giveUpMs) {
        this.drop(
          copy,
          `the cell did not acknowledge its message ${oldest.sequence} within ${this.limits.giveUpMs / 1000} s connected`,
          steps,
        );
        continue;
      }
      const wait = Math.min(
        this.limits.overdueMs * 2 ** copy.overdueResends,
        this.limits.overdueMaxMs,
      );
      if (oldest.lastSentAt === null || nowMs - oldest.lastSentAt >= wait) {
        copy.overdueResends += 1;
        this.sendFrom(copy, 0, nowMs, steps);
      }
    }
    return steps.result();
  }

  private newCopy(sessionId: string, nowMs: number): Copy {
    return {
      sessionId,
      head: null,
      pending: emptyPending(),
      pendingSince: null,
      built: 0,
      recordBytes: 0,
      held: [],
      taken: { events: 0, appDocuments: 0 },
      done: null,
      cut: false,
      ended: false,
      sealed: false,
      dropped: false,
      oldestSince: nowMs,
      oldestConnectedMs: 0,
      overdueResends: 0,
      lastResendFrom: null,
    };
  }

  private bytesOf(copy: Copy): number {
    let bytes = copy.pending.eventsBytes + copy.pending.documentsBytes;
    for (const message of copy.held) bytes += message.bytes;
    return bytes;
  }

  /** The time connected the oldest held message has gone unacknowledged. */
  private connectedFor(copy: Copy, nowMs: number): number {
    const since = this.connectedSince;
    const now = since === null ? 0 : nowMs - Math.max(since, copy.oldestSince);
    return copy.oldestConnectedMs + now;
  }

  /** The batch `pending` makes, numbered `sequence`, with `extra` added to it. */
  private batchOf(
    copy: Copy,
    sequence: number,
    extra?: { readonly kind: ItemKind; readonly item: unknown },
  ): RecordBatch {
    const events =
      extra?.kind === 'events' ? [...copy.pending.events, extra.item] : copy.pending.events;
    const appDocuments =
      extra?.kind === 'appDocuments'
        ? [...copy.pending.appDocuments, extra.item]
        : copy.pending.appDocuments;
    return {
      type: 'record.batch',
      sessionId: copy.sessionId,
      sequence,
      part:
        sequence === 0 && copy.head !== null
          ? { head: copy.head, events, appDocuments }
          : { events, appDocuments },
    };
  }

  /**
   * What the next batch would take with `itemBytes` more of `kind`, counted as
   * `conversationRecordBatchBytes` counts it: the batch with no item, then each list's items and
   * the commas between them.
   */
  private bytesWith(copy: Copy, kind: ItemKind | null, itemBytes: number): number {
    const { pending } = copy;
    const shell = conversationRecordBatchBytes({
      type: 'record.batch',
      sessionId: copy.sessionId,
      sequence: copy.built,
      part:
        copy.built === 0 && copy.head !== null
          ? { head: copy.head, events: [], appDocuments: [] }
          : { events: [], appDocuments: [] },
    });
    const events = kind === 'events' ? 1 : 0;
    const documents = kind === 'appDocuments' ? 1 : 0;
    return (
      shell +
      listBytes(pending.eventsBytes + events * itemBytes, pending.events.length + events) +
      listBytes(
        pending.documentsBytes + documents * itemBytes,
        pending.appDocuments.length + documents,
      )
    );
  }

  /** Whether a batch of `bytes` fits: under the frame limit, and the record under its cap. */
  private fits(copy: Copy, bytes: number): boolean {
    return (
      bytes <= this.limits.batchMaxBytes && copy.recordBytes + bytes <= this.limits.recordMaxBytes
    );
  }

  private hasPending(copy: Copy): boolean {
    return (
      (copy.built === 0 && copy.head !== null) ||
      copy.pending.events.length > 0 ||
      copy.pending.appDocuments.length > 0
    );
  }

  /**
   * Takes an event or a document into the next batch. One that does not fit beside what is
   * pending goes in a batch of its own, after the pending one is built; one that fits in no batch
   * (over the frame limit, or past the record's cap), or that JSON cannot write, cuts the copy:
   * nothing more is taken, and the seal says `too-large`. It is held scrubbed of the runner's
   * secrets, and measured as it is held.
   */
  private takeItem(copy: Copy, kind: ItemKind, raw: unknown, nowMs: number, steps: Steps): void {
    const prepared = this.prepared(raw);
    const item = prepared?.value;
    const itemBytes = prepared?.bytes ?? Number.POSITIVE_INFINITY;
    if (!this.fits(copy, this.bytesWith(copy, kind, itemBytes))) {
      if (this.hasPending(copy)) this.flush(copy, nowMs, steps);
      if (copy.dropped) return;
      if (!this.fits(copy, this.bytesWith(copy, kind, itemBytes))) {
        copy.cut = true;
        steps.log.push(
          `session ${copy.sessionId}: its record's next ${kind === 'events' ? 'event' : 'app document'} fits in no batch, or takes the record past its cap; the copy stops there, and is sealed too-large`,
        );
        return;
      }
    }
    if (kind === 'events') {
      copy.pending.events.push(item);
      copy.pending.eventsBytes += itemBytes;
    } else {
      copy.pending.appDocuments.push(item);
      copy.pending.documentsBytes += itemBytes;
    }
    copy.taken[kind] += 1;
    copy.pendingSince ??= nowMs;
  }

  /** Builds what is pending into the next batch, holds it and sends it when connected. */
  private flush(copy: Copy, nowMs: number, steps: Steps): void {
    if (copy.dropped || !this.hasPending(copy)) {
      copy.pendingSince = null;
      return;
    }
    const batch = this.batchOf(copy, copy.built);
    copy.pending = emptyPending();
    copy.pendingSince = null;
    this.hold(copy, batch, nowMs, steps);
  }

  /**
   * Holds `message`, the copy's next, once its own reader takes it as the cell will
   * (`readRunnerMessage` of its JSON) and it fits; a message either refuses ends the copy, which
   * is dropped, unsent. Sent at once when connected. Answers whether it was held.
   */
  private hold(
    copy: Copy,
    message: RecordBatch | RecordSeal,
    nowMs: number,
    steps: Steps,
  ): boolean {
    const text = JSON.stringify(message);
    const read = readRunnerMessage(JSON.parse(text));
    if (!read.ok) {
      this.drop(
        copy,
        `its ${message.type} ${message.sequence} is not one the cell reads (${read.reason})`,
        steps,
      );
      return false;
    }
    const isBatch = message.type === 'record.batch';
    const bytes = isBatch ? conversationRecordBatchBytes(message) : utf8Length(text);
    if (isBatch && !this.fits(copy, bytes)) {
      this.drop(copy, `its batch ${message.sequence} would not fit (${bytes} bytes)`, steps);
      return false;
    }
    if (copy.held.length === 0) this.becameOldest(copy, nowMs);
    copy.held.push({
      sequence: message.sequence,
      text,
      bytes,
      sends: 0,
      lastSentAt: null,
      builtAt: nowMs,
    });
    copy.built += 1;
    if (isBatch) copy.recordBytes += bytes;
    if (this.connectedSince !== null) this.send(copy, copy.held.length - 1, nowMs, steps);
    return true;
  }

  private becameOldest(copy: Copy, nowMs: number): void {
    copy.oldestSince = nowMs;
    copy.oldestConnectedMs = 0;
    copy.overdueResends = 0;
  }

  /**
   * Sends the held message at `index`. The oldest one, already sent `sendsMax` times, is not sent
   * again: the copy is given up instead. Answers whether it went.
   */
  private send(copy: Copy, index: number, nowMs: number, steps: Steps): boolean {
    const message = copy.held[index];
    if (message === undefined) return false;
    if (index === 0 && message.sends >= this.limits.sendsMax) {
      this.drop(
        copy,
        `its message ${message.sequence} went ${message.sends} times unacknowledged`,
        steps,
      );
      return false;
    }
    message.sends += 1;
    message.lastSentAt = nowMs;
    steps.send.push(message.text);
    return true;
  }

  /** Sends every held message numbered `from` or later, in order. */
  private sendFrom(copy: Copy, from: number, nowMs: number, steps: Steps): void {
    for (let index = 0; index < copy.held.length; index += 1) {
      const message = copy.held[index];
      if (message === undefined || message.sequence < from) continue;
      if (!this.send(copy, index, nowMs, steps)) return;
    }
  }

  /** The cell holds every message up to `sequence`: those are let go, and a sealed copy is done. */
  private acknowledged(copy: Copy, sequence: number, nowMs: number, steps: Steps): void {
    if (sequence >= copy.built) {
      steps.log.push(
        `session ${copy.sessionId}: the cell acknowledged its record's message ${sequence}, which the runner never built; ignored`,
      );
      return;
    }
    const before = copy.held[0]?.sequence;
    copy.held = copy.held.filter((message) => message.sequence > sequence);
    if (copy.held[0]?.sequence !== before) this.becameOldest(copy, nowMs);
    if (copy.lastResendFrom !== null && sequence >= copy.lastResendFrom) copy.lastResendFrom = null;
    if (copy.sealed && copy.held.length === 0) this.copies.delete(copy.sessionId);
  }

  /**
   * The cell holds every message below `sequence` and none from it on: the held ones from it go
   * again, in order, once per gap. A resend from the number the cell last asked one from is
   * ignored until an ack moves past it, since the cell asks once for each message it read past
   * the gap; should that resend be lost too, the overdue resend covers it.
   */
  private resendFrom(copy: Copy, sequence: number, nowMs: number, steps: Steps): void {
    if (copy.lastResendFrom === sequence) return;
    if (sequence >= copy.built) {
      steps.log.push(
        `session ${copy.sessionId}: the cell asked for its record from ${sequence}, past what the runner built; ignored`,
      );
      return;
    }
    copy.lastResendFrom = sequence;
    this.sendFrom(copy, sequence, nowMs, steps);
  }

  /**
   * Ends the copy: what it holds is let go, nothing more is taken or sent, and its session is
   * listed no more, so the cell seals what it holds `unfinished` at the next `hello`. Logged with
   * the session's id. A copy whose session runs on stays, dropped, until it ends, so its later
   * lines start nothing.
   */
  private drop(copy: Copy, why: string, steps: Steps): void {
    copy.dropped = true;
    copy.held = [];
    copy.pending = emptyPending();
    copy.pendingSince = null;
    if (copy.ended) this.copies.delete(copy.sessionId);
    steps.log.push(`session ${copy.sessionId}: its record's copy is dropped: ${why}`);
  }

  /**
   * Past `holdsMaxBytes` across every copy, the oldest copies go (the one whose oldest
   * unacknowledged message, or whose first unbatched line, came first), until the rest fit.
   */
  private keepWithinHolds(steps: Steps): void {
    let bytes = this.heldBytes;
    if (bytes <= this.limits.holdsMaxBytes) return;
    const sinceOf = (copy: Copy): number =>
      copy.held[0]?.builtAt ?? copy.pendingSince ?? Number.POSITIVE_INFINITY;
    const oldestFirst = [...this.copies.values()]
      .filter((copy) => !copy.dropped && this.bytesOf(copy) > 0)
      .sort((a, b) => sinceOf(a) - sinceOf(b));
    for (const copy of oldestFirst) {
      if (bytes <= this.limits.holdsMaxBytes) return;
      bytes -= this.bytesOf(copy);
      this.drop(
        copy,
        `the runner holds more of its records than it may (${this.limits.holdsMaxBytes} bytes), and this copy is its oldest`,
        steps,
      );
    }
  }
}
