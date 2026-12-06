/**
 * How the runner copies each session's record out to the cell, apart from what it touches
 * (`@consola/runner-protocol`'s `AGENTS.md`, "Copying a record out", is the rule; this is the
 * runner's side of it). A session's host prints its record on stdout as lines (`record-head`,
 * `record-event`, `record-app-document`, `record-app-document-chunk`, `record-done`); the runner
 * gathers what each line adds
 * into numbered batches (`record.batch`), each under the socket's frame limit, and seals the
 * record when the session ends (`record.seal`, its end the runner's to write). It holds every
 * message the cell has not acknowledged, and sends it again after each `hello` and when the cell
 * asks (`record.resend`), and sends one of a copy's again as a probe when its answer is overdue,
 * until it is acknowledged (`record.ack`), the cell refuses the record (`record.refused`), or the
 * copy is given up.
 *
 * At most `inFlightMaxBytes` of messages are out on a connection and not yet answered: the cell
 * reads every runner's messages in one queue, so a backlog (a long disconnect, a cell that is
 * slow) drains as the cell answers, never all at once.
 *
 * It never reads an event for what it means, never assembles the record and never seals it whole:
 * the cell does, from the batches and the seal. What a line carries (the head, each event, each
 * app document's entry) is scrubbed of the runner's secrets before it is held, in every string and
 * key, as everything else a sandbox prints is before the cell hears it: the agent can print a
 * token into its conversation. A chunk of a document's bytes is never changed, since the cell
 * checks the bytes against their hash: one that holds a secret, or whose start ends one the chunk
 * before it began, is left out instead, so the cell has no whole bytes for that document and leaves
 * it out too. A chunk that fits in no batch is left out the same way, and never cuts the copy. A copy is keyed by the session whose sandbox printed the lines,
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
  ConversationRecordAppDocumentChunk,
  ConversationRecordCutOff,
  HostLine,
  HostRecordDone,
  RecordAck,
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
 * How long the cell may go without acknowledging a copy on a connection before the runner probes
 * it (a cell whose store fails answers nothing): it sends one of the copy's messages out again,
 * alone. The rest stay out, since a cell that was only slow still holds them in its queue and
 * answers them as it reaches them, so the probe costs one message, never the window. Which one:
 * the newest out, whose answer says what the cell holds (an ack of a message it holds, or a
 * `record.resend` from the first it lacks, which the runner then acts on, so what a cell lost goes
 * again at once, in order, within the budget); or, while a resend the runner acted on is in
 * force, the message that resend asked for, which the cell holds everything below and so answers
 * with an ack. The resend stays in force: the cell's later resends from that number may answer
 * the first sends it read past the gap while what the runner sent again is still on its way, and
 * acting on one would send all of that a third time.
 *
 * The wait counts from the latest of the copy's oldest message's last send, the last probe, and
 * the cell's last ack of the copy (never another copy's answers, nor a resend the runner
 * ignored). Each probe of a copy in a row doubles the wait, up to `RECORD_ANSWER_OVERDUE_MAX_MS`,
 * so a cell whose database is down is not sent the same message every half-minute; an ack that
 * moves the copy starts it over.
 *
 * One probe is out at a time on a connection, in rounds. A round ends twice the overdue wait after
 * its probe, doubling with each probe in a row the cell gives no answer about, up to the same most
 * (so 30 s, 90 s, 210 s, 450 s, then every five minutes, as one copy's own probes go); a probe the
 * cell has given no answer about by then passes on, to the next copy whose ack is overdue after the
 * one probed last, the copies oldest first, coming round to that one last. So a copy whose store
 * always fails cannot keep the probe from another that lost only its newest message, and a queue
 * that does not move gets one probe a round, never one per copy.
 */
export const RECORD_ANSWER_OVERDUE_MS = 30_000;
export const RECORD_ANSWER_OVERDUE_MAX_MS = 5 * 60_000;

/**
 * The most of the records' messages out on one connection and not yet answered, in bytes: 16
 * MiB. More waits, and goes as answers come. The cell reads every message of its runners in one
 * queue, and keeps at most three times this of one runner's in it, across all its sockets
 * (`RUNNER_QUEUED_MAX_BYTES`, 48 MiB, `apps/cloud-api`, "The runner's socket"): room for a window
 * still queued, the oldest messages sent again as probes, and after a reconnect the next window
 * while the last one's frames still wait there. So a runner within this never trips it, and a
 * backlog never pushes hundreds of megabytes through the cell at once. A message larger than the
 * budget goes when nothing else is out.
 */
export const RECORD_IN_FLIGHT_MAX_BYTES = 16 * 1024 * 1024;

/** The bounds a copy keeps: the protocol's, and the runner's own timing. A test may shorten them. */
export type RecordCopyLimits = {
  /** The most a batch takes (`CONVERSATION_RECORD_BATCH_MAX_BYTES`, the socket's frame limit). */
  readonly batchMaxBytes: number;
  /** The most a record's batches take together (`CONVERSATION_RECORD_MAX_BYTES`). */
  readonly recordMaxBytes: number;
  /** The most the runner holds of all its copies (`CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES`). */
  readonly holdsMaxBytes: number;
  /** The most out on a connection and not yet answered (`RECORD_IN_FLIGHT_MAX_BYTES`). */
  readonly inFlightMaxBytes: number;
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
  inFlightMaxBytes: RECORD_IN_FLIGHT_MAX_BYTES,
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
  {
    type:
      | 'record-head'
      | 'record-event'
      | 'record-app-document'
      | 'record-app-document-chunk'
      | 'record-done';
  }
>;

const RECORD_LINE_TYPES: ReadonlySet<string> = new Set([
  'record-head',
  'record-event',
  'record-app-document',
  'record-app-document-chunk',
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
  /** Out on the current connection and not answered yet: it counts against the budget. */
  inFlight: boolean;
};

type ItemKind = 'events' | 'appDocuments' | 'appDocumentChunks';

/** One session's copy. */
type Copy = {
  readonly sessionId: string;
  /** The head the host printed, scrubbed, as JSON: batch 0 carries it. */
  head: string | null;
  /** What the record gained since the last batch, each item its JSON, and their bytes. */
  pending: {
    events: string[];
    appDocuments: string[];
    appDocumentChunks: string[];
    eventsBytes: number;
    documentsBytes: number;
    chunksBytes: number;
  };
  /**
   * The document whose chunks may come next: the entry just taken, while nothing but its own
   * chunks has followed it (`Chunking`). A host prints a document's chunks right after its entry,
   * so a chunk of any other hash is left out, and any other line, or its last chunk, ends it: a
   * copy holds one document's tail at most, never one per hash a host names.
   */
  chunking: Chunking | null;
  /** When the first of `pending` came (the head, for batch 0), or null when it holds nothing. */
  pendingSince: number | null;
  /** How many messages it built: the next one's number. */
  built: number;
  /** What its batches take together, as the cell counts a record's size. */
  recordBytes: number;
  /** The messages the cell has not acknowledged, in order. */
  held: HeldMessage[];
  /** What it holds, in bytes: its held messages and its pending items. */
  bytes: number;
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
  /** When the cell last acknowledged any of this copy on the current connection, or null. */
  lastAckAt: number | null;
  /** When the copy was last probed on the current connection, or null. */
  probedAt: number | null;
  /** The number the cell last asked a resend from, until an ack moves past it. */
  lastResendFrom: number | null;
};

const emptyPending = (): Copy['pending'] => ({
  events: [],
  appDocuments: [],
  appDocumentChunks: [],
  eventsBytes: 0,
  documentsBytes: 0,
  chunksBytes: 0,
});

/** What a batch's chunks add to its part beside their items: their key, only when it has some. */
const CHUNKS_KEY_BYTES = utf8Length(',"appDocumentChunks":[]');

/**
 * A document whose chunks come next: its hash and length (its entry's), how many of its bytes its
 * chunks took so far, and the end of the last of them as long as a secret could run past it
 * (`tail`, a copy of its own, so it never keeps the chunk's text alive; empty for none): a chunk
 * is checked joined to it, so a secret cut across two chunks is seen.
 */
type Chunking = {
  readonly sha256: string;
  readonly bytes: number;
  readonly taken: number;
  readonly tail: string;
};

/** What a kept tail holds, as `bytes` counts it: its text and its hash's, or nothing for none. */
const tailBytes = (chunking: Chunking | null): number =>
  chunking === null || chunking.tail === ''
    ? 0
    : utf8Length(chunking.sha256) + utf8Length(chunking.tail);

/**
 * `text` as a string of its own. A slice of a long string can keep all of it alive (V8's sliced
 * strings), so a tail cut from a chunk is copied before it is kept.
 */
const ownCopy = (text: string): string => text.split('').join('');

/** A list of items in JSON, given their bytes and how many: their commas between. */
const listBytes = (bytes: number, count: number): number => bytes + Math.max(0, count - 1);

/**
 * A batch's JSON, as `JSON.stringify` writes the `RecordBatch` it is (its keys in that order),
 * from the JSON of its head and items, which `JSON.stringify` wrote: the items are never parsed
 * again to be written.
 */
const batchText = (
  sessionId: string,
  sequence: number,
  head: string | null,
  events: readonly string[],
  appDocuments: readonly string[],
  appDocumentChunks: readonly string[] = [],
): string => {
  const opening = JSON.stringify({ type: 'record.batch', sessionId, sequence }).slice(0, -1);
  const withHead = sequence === 0 && head !== null ? `"head":${head},` : '';
  const chunks =
    appDocumentChunks.length === 0 ? '' : `,"appDocumentChunks":[${appDocumentChunks.join(',')}]`;
  return `${opening},"part":{${withHead}"events":[${events.join(',')}],"appDocuments":[${appDocuments.join(',')}]${chunks}}}`;
};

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
  /** What every copy holds together, in bytes: kept as it changes, never counted again. */
  private totalBytes = 0;
  /** What is out on the current connection and not answered yet, in bytes. */
  private inFlightBytes = 0;
  /**
   * The probe out on the current connection, or null: the session whose copy it went for, which
   * has had no answer since, and when its round ends. Until then no copy is probed; after, the
   * probe passes on (`probeNext`).
   */
  private probe: { readonly sessionId: string; readonly roundEndsAt: number } | null = null;
  /** The probes in a row on this connection with no answer about their copy: each doubles a round. */
  private probesUnanswered = 0;
  /** The session whose copy was probed last on this connection: the next probe goes after it. */
  private lastProbed: string | null = null;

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
   * The sessions whose record the runner is still copying, for `hello`'s `copyingSessionIds`:
   * every copy with a head that is not dropped. A session is listed from its record's head, so
   * before it leaves `runningSessionIds`, until the cell acknowledges its seal.
   */
  copyingSessionIds(): string[] {
    return [...this.copies.values()]
      .filter((copy) => copy.head !== null && !copy.dropped)
      .map((copy) => copy.sessionId);
  }

  /** What the runner holds of every copy, in bytes: its unacknowledged messages and what it read. */
  get heldBytes(): number {
    return this.totalBytes;
  }

  /** What is out on the current connection and not answered yet, in bytes. */
  get inFlight(): number {
    return this.inFlightBytes;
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
    // Only a document's own chunks follow its entry: any other line ends them, and its tail.
    if (line.type !== 'record-app-document-chunk') this.chunkNext(copy, null);
    switch (line.type) {
      case 'record-head': {
        if (copy.head !== null) {
          steps.log.push(`session ${sessionId}: a second record head, left out`);
          break;
        }
        // Scrubbed like the rest: a head whose thread held a secret then names no session's,
        // and its own reader refuses the first batch.
        const head = this.prepared(line.head);
        if (head === null) {
          this.drop(copy, 'its head could not be written', steps);
          break;
        }
        copy.head = head.text;
        copy.pendingSince = nowMs;
        break;
      }
      case 'record-event':
        if (copy.head !== null) this.takeItem(copy, 'events', line.event, nowMs, steps);
        break;
      case 'record-app-document':
        if (copy.head !== null) {
          this.takeItem(copy, 'appDocuments', line.document, nowMs, steps);
          const { sha256, bytes } = line.document;
          if (!copy.dropped) this.chunkNext(copy, { sha256, bytes, taken: 0, tail: '' });
        }
        break;
      case 'record-app-document-chunk':
        if (copy.head !== null) this.takeChunk(copy, line.chunk, nowMs, steps);
        break;
      case 'record-done': {
        const { type: _type, ...done } = line;
        copy.done = done;
        break;
      }
    }
    // A copy that takes no more chunks needs no tail.
    if (copy.done !== null || copy.cut) this.chunkNext(copy, null);
    this.keepWithinHolds(steps);
    this.pump(nowMs, steps);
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
      this.forget(copy);
      this.pump(nowMs, steps);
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
    if (this.hold(copy, 'record.seal', JSON.stringify(seal), nowMs, steps)) copy.sealed = true;
    this.pump(nowMs, steps);
    return steps.result();
  }

  /**
   * `sessionId`'s session was let go without an end (its lease is another runner's now, which
   * copies the record from where the cell's copy stands): its copy is dropped and forgotten, with
   * no word to the cell and no seal, so nothing more of it is taken or sent, and what it held, out
   * on the connection included, is freed for the others. Logged with the session's id; a session
   * with no copy says nothing.
   */
  abandon(sessionId: string, nowMs: number): RecordStep {
    const steps = new Steps();
    const copy = this.copies.get(sessionId);
    if (copy === undefined) return steps.result();
    copy.ended = true;
    if (copy.dropped) this.forget(copy);
    else this.drop(copy, 'its session was let go to another runner', steps);
    this.pump(nowMs, steps);
    return steps.result();
  }

  /** The cell's answer to one of a copy's messages. */
  answer(message: RecordAck | RecordResend | RecordRefusal, nowMs: number): RecordStep {
    const steps = new Steps();
    const copy = this.copies.get(message.sessionId);
    if (message.sessionId === this.probe?.sessionId) {
      this.probe = null;
      this.probesUnanswered = 0;
    }
    if (copy !== undefined && !copy.dropped) {
      switch (message.type) {
        case 'record.ack':
          // The cell holds what it acknowledged: its overdue wait counts from now.
          copy.lastAckAt = nowMs;
          this.acknowledged(copy, message.sequence, nowMs, steps);
          break;
        case 'record.resend':
          this.resendFrom(copy, message.sequence, steps);
          break;
        case 'record.refused':
          this.drop(copy, `the cell refused it at ${message.sequence} (${message.reason})`, steps);
          break;
      }
    }
    this.pump(nowMs, steps);
    return steps.result();
  }

  /**
   * A connection said `hello`: every copy's unacknowledged messages go again, in order, as far as
   * the budget goes, and the time connected counts from now.
   */
  greeted(nowMs: number): RecordStep {
    const steps = new Steps();
    this.connectedSince = nowMs;
    this.inFlightBytes = 0;
    this.endProbes();
    for (const copy of this.copies.values()) {
      copy.lastResendFrom = null;
      copy.lastAckAt = null;
      copy.probedAt = null;
      for (const message of copy.held) message.inFlight = false;
    }
    this.pump(nowMs, steps);
    return steps.result();
  }

  /** The connection closed: nothing is out on it any more, and the time connected stops. */
  closed(nowMs: number): void {
    const since = this.connectedSince;
    for (const copy of this.copies.values()) {
      if (since !== null && copy.held.length > 0) {
        copy.oldestConnectedMs += nowMs - Math.max(since, copy.oldestSince);
      }
      copy.lastAckAt = null;
      copy.probedAt = null;
      for (const message of copy.held) message.inFlight = false;
    }
    this.inFlightBytes = 0;
    this.endProbes();
    this.connectedSince = null;
  }

  /**
   * What time alone moves: each batch whose first line has waited `batchWaitMs` is built; while
   * connected, a copy whose oldest message went unacknowledged for `giveUpMs` connected is given
   * up, and the next copy whose oldest message is out with no ack of the copy for the overdue wait
   * is probed (`RECORD_ANSWER_OVERDUE_MS`), one probe at a time; then what the budget allows goes.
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
      if (oldest !== undefined && this.connectedFor(copy, nowMs) >= this.limits.giveUpMs) {
        this.drop(
          copy,
          `the cell did not acknowledge its message ${oldest.sequence} within ${this.limits.giveUpMs / 1000} s connected`,
          steps,
        );
      }
    }
    this.probeNext(nowMs, steps);
    this.pump(nowMs, steps);
    return steps.result();
  }

  private newCopy(sessionId: string, nowMs: number): Copy {
    return {
      sessionId,
      head: null,
      pending: emptyPending(),
      chunking: null,
      pendingSince: null,
      built: 0,
      recordBytes: 0,
      held: [],
      bytes: 0,
      taken: { events: 0, appDocuments: 0 },
      done: null,
      cut: false,
      ended: false,
      sealed: false,
      dropped: false,
      oldestSince: nowMs,
      oldestConnectedMs: 0,
      overdueResends: 0,
      lastAckAt: null,
      probedAt: null,
      lastResendFrom: null,
    };
  }

  /** `copy` holds `delta` bytes more (or fewer), and so does the runner. */
  private grow(copy: Copy, delta: number): void {
    copy.bytes += delta;
    this.totalBytes += delta;
  }

  /**
   * Forgets `copy`, and what it held. A probe out for it stays out until its round ends, as it
   * stays in the cell's queue.
   */
  private forget(copy: Copy): void {
    this.release(copy, () => true);
    this.grow(copy, -copy.bytes);
    this.copies.delete(copy.sessionId);
  }

  /**
   * What a line carries of the record (its head, an event, a document), with every secret the
   * runner holds taken out of its strings and keys (`JsonScrubber`), as its JSON and that JSON's
   * bytes, as a batch holds it: measured after the scrub, which can make it longer or shorter.
   * Null for a value JSON cannot write, or one nested too deep to walk.
   */
  private prepared(value: unknown): { readonly text: string; readonly bytes: number } | null {
    try {
      const raw = JSON.stringify(value);
      if (raw === undefined) return null;
      const text = this.scrubber.mayHold(raw) ? JSON.stringify(this.scrubber.scrub(value)) : raw;
      return { text, bytes: utf8Length(text) };
    } catch {
      return null;
    }
  }

  /** The time connected the oldest held message has gone unacknowledged. */
  private connectedFor(copy: Copy, nowMs: number): number {
    const since = this.connectedSince;
    const now = since === null ? 0 : nowMs - Math.max(since, copy.oldestSince);
    return copy.oldestConnectedMs + now;
  }

  /**
   * What the next batch would take with `itemBytes` more of `kind`, counted as
   * `conversationRecordBatchBytes` counts it: the batch with no item, then each list's items and
   * the commas between them.
   */
  private bytesWith(copy: Copy, kind: ItemKind | null, itemBytes: number): number {
    const { pending } = copy;
    const shell = utf8Length(batchText(copy.sessionId, copy.built, copy.head, [], []));
    const events = kind === 'events' ? 1 : 0;
    const documents = kind === 'appDocuments' ? 1 : 0;
    const chunks = pending.appDocumentChunks.length + (kind === 'appDocumentChunks' ? 1 : 0);
    const chunksBytes = pending.chunksBytes + (kind === 'appDocumentChunks' ? itemBytes : 0);
    return (
      shell +
      listBytes(pending.eventsBytes + events * itemBytes, pending.events.length + events) +
      listBytes(
        pending.documentsBytes + documents * itemBytes,
        pending.appDocuments.length + documents,
      ) +
      (chunks === 0 ? 0 : CHUNKS_KEY_BYTES + listBytes(chunksBytes, chunks))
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
      copy.pending.appDocuments.length > 0 ||
      copy.pending.appDocumentChunks.length > 0
    );
  }

  /**
   * Takes an event or a document into the next batch. One that does not fit beside what is
   * pending goes in a batch of its own, after the pending one is built; one that fits in no batch
   * (over the frame limit, or past the record's cap), or that JSON cannot write, cuts the copy:
   * nothing more is taken, and the seal says `too-large`. It is held as its JSON, scrubbed of the
   * runner's secrets, and measured as it is held.
   */
  private takeItem(
    copy: Copy,
    kind: 'events' | 'appDocuments',
    raw: unknown,
    nowMs: number,
    steps: Steps,
  ): void {
    const prepared = this.prepared(raw);
    const itemBytes = prepared?.bytes ?? Number.POSITIVE_INFINITY;
    if (prepared === null || !this.fits(copy, this.bytesWith(copy, kind, itemBytes))) {
      if (prepared !== null && this.hasPending(copy)) this.flush(copy, nowMs, steps);
      if (copy.dropped) return;
      if (prepared === null || !this.fits(copy, this.bytesWith(copy, kind, itemBytes))) {
        copy.cut = true;
        steps.log.push(
          `session ${copy.sessionId}: its record's next ${kind === 'events' ? 'event' : 'app document'} fits in no batch, or takes the record past its cap; the copy stops there, and is sealed too-large`,
        );
        return;
      }
    }
    if (kind === 'events') {
      copy.pending.events.push(prepared.text);
      copy.pending.eventsBytes += prepared.bytes;
    } else {
      copy.pending.appDocuments.push(prepared.text);
      copy.pending.documentsBytes += prepared.bytes;
    }
    this.grow(copy, prepared.bytes);
    copy.taken[kind] += 1;
    copy.pendingSince ??= nowMs;
  }

  /**
   * Takes a chunk of a document's bytes into the next batch, never changed: one that holds a
   * secret, joined to the end of the chunk before it of the same bytes (so a secret cut across two
   * is seen), or that fits in no batch, is left out and logged, and the copy goes on; so is one
   * that does not follow its document's entry and its chunks before it (`chunking`), which no
   * honest host prints, and every chunk of a document after one left out. The cell then has no
   * whole bytes for that document and leaves it out, naming it. Chunks are not counted in
   * `taken`: the bytes are checked against their hash, not by a count.
   */
  private takeChunk(
    copy: Copy,
    chunk: ConversationRecordAppDocumentChunk,
    nowMs: number,
    steps: Steps,
  ): void {
    const held = copy.chunking;
    if (held === null || held.sha256 !== chunk.sha256) {
      steps.log.push(
        `session ${copy.sessionId}: a chunk of an app document's bytes follows no entry of them, or one of its chunks left out; it is left out`,
      );
      return;
    }
    const joined = held.tail + chunk.text;
    if (this.scrubber.mayHold(joined)) {
      this.chunkNext(copy, null);
      steps.log.push(
        `session ${copy.sessionId}: a chunk of an app document's bytes holds a secret; it is left out, and so is the document`,
      );
      return;
    }
    const prepared = this.prepared(chunk);
    const itemBytes = prepared?.bytes ?? Number.POSITIVE_INFINITY;
    if (
      prepared === null ||
      !this.fits(copy, this.bytesWith(copy, 'appDocumentChunks', itemBytes))
    ) {
      if (prepared !== null && this.hasPending(copy)) this.flush(copy, nowMs, steps);
      if (copy.dropped) return;
      if (
        prepared === null ||
        !this.fits(copy, this.bytesWith(copy, 'appDocumentChunks', itemBytes))
      ) {
        this.chunkNext(copy, null);
        steps.log.push(
          `session ${copy.sessionId}: a chunk of an app document's bytes fits in no batch, or takes the record past its cap; it is left out, and so is the document`,
        );
        return;
      }
    }
    copy.pending.appDocumentChunks.push(prepared.text);
    copy.pending.chunksBytes += prepared.bytes;
    this.grow(copy, prepared.bytes);
    copy.pendingSince ??= nowMs;
    // The document's chunks end with its last, which its entry's length says. Until then the tail
    // is kept only while a secret could run past it.
    const { reach } = this.scrubber;
    const taken = held.taken + utf8Length(chunk.text);
    this.chunkNext(
      copy,
      taken >= held.bytes
        ? null
        : { ...held, taken, tail: reach === 0 ? '' : ownCopy(joined.slice(-reach)) },
    );
  }

  /** Sets the document whose chunks come next (null for none), its tail counted in `bytes`. */
  private chunkNext(copy: Copy, next: Chunking | null): void {
    this.grow(copy, tailBytes(next) - tailBytes(copy.chunking));
    copy.chunking = next;
  }

  /** Builds what is pending into the next batch and holds it. */
  private flush(copy: Copy, nowMs: number, steps: Steps): void {
    if (copy.dropped || !this.hasPending(copy)) {
      copy.pendingSince = null;
      return;
    }
    const { pending } = copy;
    const text = batchText(
      copy.sessionId,
      copy.built,
      copy.head,
      pending.events,
      pending.appDocuments,
      pending.appDocumentChunks,
    );
    this.grow(copy, -(pending.eventsBytes + pending.documentsBytes + pending.chunksBytes));
    copy.pending = emptyPending();
    copy.pendingSince = null;
    this.hold(copy, 'record.batch', text, nowMs, steps);
  }

  /**
   * Holds `text`, the copy's next message, once its own reader takes it as the cell will
   * (`readRunnerMessage` of its JSON), measured as the cell measures it
   * (`conversationRecordBatchBytes` of what it read), and it fits; one either refuses ends the
   * copy, which is dropped, unsent. Answers whether it was held.
   */
  private hold(
    copy: Copy,
    type: 'record.batch' | 'record.seal',
    text: string,
    nowMs: number,
    steps: Steps,
  ): boolean {
    const read = readRunnerMessage(JSON.parse(text));
    if (!read.ok || read.value.type !== type) {
      const why = read.ok ? `it reads as a ${read.value.type}` : read.reason;
      this.drop(copy, `its ${type} ${copy.built} is not one the cell reads (${why})`, steps);
      return false;
    }
    const message = read.value;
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
      inFlight: false,
    });
    this.grow(copy, bytes);
    copy.built += 1;
    if (isBatch) copy.recordBytes += bytes;
    return true;
  }

  private becameOldest(copy: Copy, nowMs: number): void {
    copy.oldestSince = nowMs;
    copy.oldestConnectedMs = 0;
    copy.overdueResends = 0;
  }

  /**
   * Sends what waits, while connected, as far as the budget goes: every copy's held messages
   * that are not out, each copy's in order, the copies oldest first, stopping at the first that
   * does not fit beside what is out (one goes whatever its size when nothing is). A copy's oldest
   * message, sent `sendsMax` times already, is not sent again: the copy is given up instead.
   */
  private pump(nowMs: number, steps: Steps): void {
    if (this.connectedSince === null) return;
    for (const copy of [...this.copies.values()]) {
      if (copy.dropped) continue;
      for (let index = 0; index < copy.held.length; index += 1) {
        const message = copy.held[index];
        if (message === undefined || message.inFlight) continue;
        const out = this.inFlightBytes;
        if (out > 0 && out + message.bytes > this.limits.inFlightMaxBytes) return;
        if (index === 0 && !this.mayResend(copy, message, steps)) break;
        this.transmit(message, nowMs, steps);
      }
    }
  }

  /**
   * Whether `message` of `copy` may go again: not once it went `sendsMax` times, when the copy is
   * given up instead.
   */
  private mayResend(copy: Copy, message: HeldMessage, steps: Steps): boolean {
    if (message.sends < this.limits.sendsMax) return true;
    this.drop(
      copy,
      `its message ${message.sequence} went ${message.sends} times unacknowledged`,
      steps,
    );
    return false;
  }

  /** No probe is out on the connection: it was greeted, or it closed. */
  private endProbes(): void {
    this.probe = null;
    this.probesUnanswered = 0;
    this.lastProbed = null;
  }

  /**
   * Whether `copy`'s ack is overdue: its oldest message is out, and the cell has not acknowledged
   * the copy for its wait, since the latest of that message's last send, the copy's last probe and
   * the cell's last ack of it; each probe in a row doubles the wait, up to `overdueMaxMs`.
   */
  private isOverdue(copy: Copy, nowMs: number): boolean {
    const oldest = copy.held[0];
    if (copy.dropped || !oldest?.inFlight || oldest.lastSentAt === null) return false;
    const since = Math.max(
      oldest.lastSentAt,
      copy.lastAckAt ?? Number.NEGATIVE_INFINITY,
      copy.probedAt ?? Number.NEGATIVE_INFINITY,
    );
    const wait = Math.min(
      this.limits.overdueMs * 2 ** copy.overdueResends,
      this.limits.overdueMaxMs,
    );
    return nowMs - since >= wait;
  }

  /**
   * Probes the next copy whose ack is overdue, while connected and no probe is out whose round
   * has not ended: the first after the copy probed last, the copies oldest first, coming round to
   * that one last (`RECORD_ANSWER_OVERDUE_MS`).
   */
  private probeNext(nowMs: number, steps: Steps): void {
    if (this.connectedSince === null) return;
    if (this.probe !== null && nowMs < this.probe.roundEndsAt) return;
    const copies = [...this.copies.values()];
    const last = copies.findIndex((copy) => copy.sessionId === this.lastProbed);
    const inTurn = [...copies.slice(last + 1), ...copies.slice(0, last + 1)];
    const next = inTurn.find((copy) => this.isOverdue(copy, nowMs));
    if (next !== undefined) this.probeCopy(next, nowMs, steps);
  }

  /**
   * Probes `copy`: one of its messages out goes again, alone, counted once against the budget as
   * it already is, so nothing else takes its place. While a resend the runner acted on is in force,
   * the message it asked for, which the cell answers with an ack (it holds every message below
   * it), and the resend stays in force; otherwise the newest out, which the cell answers with an
   * ack of what it holds, or a `record.resend` from the first message it lacks, which the runner
   * then acts on, no resend being in force any more (`RECORD_ANSWER_OVERDUE_MS`).
   */
  private probeCopy(copy: Copy, nowMs: number, steps: Steps): void {
    const from = copy.lastResendFrom;
    const askedFor = from === null ? undefined : copy.held.find((held) => held.sequence >= from);
    const asked = askedFor?.inFlight === true ? askedFor : undefined;
    const message = asked ?? copy.held.findLast((held) => held.inFlight);
    if (message === undefined || !this.mayResend(copy, message, steps)) return;
    if (asked === undefined) copy.lastResendFrom = null;
    copy.overdueResends += 1;
    copy.probedAt = nowMs;
    this.probesUnanswered += 1;
    const round = Math.min(
      this.limits.overdueMs * 2 ** this.probesUnanswered,
      this.limits.overdueMaxMs,
    );
    this.probe = { sessionId: copy.sessionId, roundEndsAt: nowMs + round };
    this.lastProbed = copy.sessionId;
    this.transmit(message, nowMs, steps);
  }

  /** Sends `message` now: out on this connection, counted once against the budget. */
  private transmit(message: HeldMessage, nowMs: number, steps: Steps): void {
    message.sends += 1;
    message.lastSentAt = nowMs;
    if (!message.inFlight) {
      message.inFlight = true;
      this.inFlightBytes += message.bytes;
    }
    steps.send.push(message.text);
  }

  /** `copy`'s messages out that `which` names are out no more: they go again as the budget allows. */
  private release(copy: Copy, which: (message: HeldMessage) => boolean): void {
    for (const message of copy.held) {
      if (message.inFlight && which(message)) {
        message.inFlight = false;
        this.inFlightBytes -= message.bytes;
      }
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
    const kept: HeldMessage[] = [];
    for (const message of copy.held) {
      if (message.sequence > sequence) {
        kept.push(message);
        continue;
      }
      if (message.inFlight) this.inFlightBytes -= message.bytes;
      this.grow(copy, -message.bytes);
    }
    copy.held = kept;
    if (copy.held[0]?.sequence !== before) this.becameOldest(copy, nowMs);
    if (copy.lastResendFrom !== null && sequence >= copy.lastResendFrom) copy.lastResendFrom = null;
    if (copy.sealed && copy.held.length === 0) this.forget(copy);
  }

  /**
   * The cell holds every message below `sequence` and none from it on: the held ones from it are
   * out no more, and go again, in order, as the budget allows, once per gap. A resend from the
   * number the cell last asked one from is ignored until an ack moves past it, since the cell asks
   * once for each message it read past the gap.
   */
  private resendFrom(copy: Copy, sequence: number, steps: Steps): void {
    if (copy.lastResendFrom === sequence) return;
    if (sequence >= copy.built) {
      steps.log.push(
        `session ${copy.sessionId}: the cell asked for its record from ${sequence}, past what the runner built; ignored`,
      );
      return;
    }
    copy.lastResendFrom = sequence;
    this.release(copy, (message) => message.sequence >= sequence);
  }

  /**
   * Ends the copy: what it holds is let go, nothing more is taken or sent, and its session is
   * listed no more, so the cell seals what it holds `unfinished` at the next `hello`. Logged with
   * the session's id. A copy whose session runs on stays, dropped, until it ends, so its later
   * lines start nothing.
   */
  private drop(copy: Copy, why: string, steps: Steps): void {
    this.release(copy, () => true);
    this.grow(copy, -copy.bytes);
    copy.dropped = true;
    copy.held = [];
    copy.pending = emptyPending();
    copy.chunking = null;
    copy.pendingSince = null;
    if (copy.ended) this.copies.delete(copy.sessionId);
    steps.log.push(`session ${copy.sessionId}: its record's copy is dropped: ${why}`);
  }

  /**
   * Past `holdsMaxBytes` across every copy, the oldest copies go (the one whose oldest
   * unacknowledged message, or whose first unbatched line, came first), until the rest fit.
   */
  private keepWithinHolds(steps: Steps): void {
    if (this.totalBytes <= this.limits.holdsMaxBytes) return;
    const sinceOf = (copy: Copy): number =>
      copy.held[0]?.builtAt ?? copy.pendingSince ?? Number.POSITIVE_INFINITY;
    const oldestFirst = [...this.copies.values()]
      .filter((copy) => !copy.dropped && copy.bytes > 0)
      .sort((a, b) => sinceOf(a) - sinceOf(b));
    for (const copy of oldestFirst) {
      if (this.totalBytes <= this.limits.holdsMaxBytes) return;
      this.drop(
        copy,
        `the runner holds more of its records than it may (${this.limits.holdsMaxBytes} bytes), and this copy is its oldest`,
        steps,
      );
    }
  }
}
