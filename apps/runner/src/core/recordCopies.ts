/**
 * How the runner copies each session's record out to the cell, apart from what it touches
 * (`@consola/runner-protocol`'s `AGENTS.md`, "Copying a record out", is the rule; this is the
 * runner's side of it). A session's host prints its record on stdout as lines (`record-head`,
 * `record-event`, `record-app-document`, `record-app-document-chunk`, `record-done`); the runner
 * gathers what each line adds into numbered batches (`record.batch`), each within the protocol's
 * batch limit, and seals the record when the session ends (`record.seal`, its end the runner's to
 * write). It holds every message the cell has not acknowledged.
 *
 * Each copy's messages go to the cell over the pool's calls (`POST …/record/batches` and
 * `…/record/seal`, "Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38), one at a
 * time and in order: the one to send is always the oldest the cell has not acknowledged (`next`),
 * and the cell's answer to it (`answered`: an ack, a resend, a refusal or `lost`) or the call's
 * failure (`failed`, `refused`) says what goes next. A copy whose message never gets an answer it
 * can act on is given up after `sendsMax` sends of it; the cell seals what it holds when the
 * runner lets the session's lease go.
 *
 * It never reads an event for what it means, never assembles the record and never seals it whole:
 * the cell does, from the batches and the seal. What a line carries (the head, each event, each
 * app document's entry) is scrubbed of the runner's secrets before it is held, in every string and
 * key, as everything else a sandbox prints is before the cell hears it: the agent can print a
 * token into its conversation. The secrets are the runner's `SessionSecrets`, followed as they
 * change, so a session's key or a token a renewal rotated in is taken out of every line after it
 * came. A chunk of a document's bytes is never changed, since the cell checks the bytes against
 * their hash: one that holds a secret, or whose start ends one the chunk before it began, is left
 * out instead, so the cell has no whole bytes for that document and leaves it out too. A chunk
 * that fits in no batch is left out the same way, and never cuts the copy. A copy is keyed by the
 * session whose sandbox printed the lines, never by anything a line says, so a line can only ever
 * add to its own session's record; and every message is read back as the cell will read it
 * before it is held, so a head naming another session's thread ends the copy here instead of
 * costing the cell anything. A record line the runner could not read (`broken`) ends what the
 * copy takes, and the copy is sealed `copy-fell-behind` at once, so the cell holds it sealed and a
 * runner that takes the session over copies nothing more of it. A runner that takes a session over
 * resumes the copy from where the cell holds it (`resume`), as the design's "Picking the copy up"
 * says.
 *
 * Nothing here reaches the machine: the caller hands in the time, sends what `next` gives, and
 * logs what each `RecordStep` says (`adapters/recordCopies.ts`).
 */
import {
  CONVERSATION_RECORD_BATCH_MAX_BYTES,
  CONVERSATION_RECORD_MAX_BYTES,
  CONVERSATION_RECORD_RESENDS_MAX,
  CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES,
  conversationRecordBatchBytes,
  conversationRecordEnd,
  cutOffForHostCopy,
  readHostLine,
  readRunnerMessage,
} from '@consola/runner-protocol';
import type {
  ConversationRecordAppDocumentChunk,
  ConversationRecordCutOff,
  HostLine,
  HostRecordDone,
  RecordAnswer,
  RecordCopyPoint,
  RecordSeal,
} from '@consola/runner-protocol';
import { JsonScrubber, safeReason, utf8Length } from './runnerDecisions.ts';
import type { SecretSource } from './sessionSecrets.ts';

/**
 * How long the first line of a batch waits for others before its batch is built: a busy
 * session's events go in a few batches a second, not a message each.
 */
export const RECORD_BATCH_WAIT_MS = 1000;

/** The first wait before a message whose call failed (no answer, a 503) is sent again. */
export const RECORD_RETRY_FIRST_MS = 1000;
/** The longest wait before a message whose call failed is sent again: each failure doubles it. */
export const RECORD_RETRY_MAX_MS = 60_000;

/** How many copies' outcomes (`sealed`, `dropped`) the runner remembers once they are forgotten. */
export const REMEMBERED_COPIES_MAX = 4096;

/** The bounds a copy keeps: the protocol's, and the runner's own timing. A test may shorten them. */
export type RecordCopyLimits = {
  /** The most a batch takes (`CONVERSATION_RECORD_BATCH_MAX_BYTES`). */
  readonly batchMaxBytes: number;
  /** The most a record's batches take together (`CONVERSATION_RECORD_MAX_BYTES`). */
  readonly recordMaxBytes: number;
  /** The most the runner holds of all its copies (`CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES`). */
  readonly holdsMaxBytes: number;
  /** How many times one message may be sent, the first included (`…_RESENDS_MAX`). */
  readonly sendsMax: number;
  readonly batchWaitMs: number;
  /** `RECORD_RETRY_FIRST_MS`. */
  readonly retryFirstMs: number;
  /** `RECORD_RETRY_MAX_MS`. */
  readonly retryMaxMs: number;
};

export const RECORD_COPY_LIMITS: RecordCopyLimits = {
  batchMaxBytes: CONVERSATION_RECORD_BATCH_MAX_BYTES,
  recordMaxBytes: CONVERSATION_RECORD_MAX_BYTES,
  holdsMaxBytes: CONVERSATION_RECORD_RUNNER_HOLDS_MAX_BYTES,
  sendsMax: CONVERSATION_RECORD_RESENDS_MAX,
  batchWaitMs: RECORD_BATCH_WAIT_MS,
  retryFirstMs: RECORD_RETRY_FIRST_MS,
  retryMaxMs: RECORD_RETRY_MAX_MS,
};

/** What a move of the copies says: the lines to log, and how long to wait before sending again. */
export type RecordStep = {
  /** Lines for the runner's log: ids, numbers and the protocol's reasons, never a record's text. */
  readonly log: readonly string[];
  /**
   * After a send that failed, or an answer the copy cannot act on: how long to wait before its
   * message goes again. Absent when it may go at once, or nothing is left to send.
   */
  readonly retryInMs?: number;
};

/** The one message of a copy to send now: its number, and its JSON, the same text every time. */
export type RecordMessage = { readonly sequence: number; readonly text: string };

/**
 * Where a session's record copy stands: sealed and acknowledged, dropped (refused, given up, lost,
 * let go), still copying (from its head until the seal's ack), or no copy at all (no head).
 */
export type CopyState = 'sealed' | 'dropped' | 'copying' | 'none';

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

/**
 * Why `text`, a line that starts a record line (`RECORD_LINE_START`), is not one the runner can
 * take: not JSON, the protocol's reader's refusal (which names a field, never what it held), or
 * another kind of line; null for a record line the reader takes.
 */
export function recordLineProblem(text: string): string | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return 'it is not JSON';
  }
  const read = readHostLine(json);
  if (!read.ok) return read.reason;
  return isRecordLine(read.value) ? null : `it reads as a ${read.value.type} line`;
}

/** One message the runner built and the cell has not acknowledged. */
type HeldMessage = {
  readonly sequence: number;
  readonly text: string;
  /** As `conversationRecordBatchBytes` counts it. */
  readonly bytes: number;
  /** How many times it went, the first included. */
  sends: number;
  /** When it was built: past the runner's holds, the copy whose oldest is oldest goes first. */
  readonly builtAt: number;
};

type ItemKind = 'events' | 'appDocuments' | 'appDocumentChunks';

/** One session's copy. */
type Copy = {
  readonly sessionId: string;
  /** The head the host printed, scrubbed, as JSON: batch 0 carries it. */
  head: string | null;
  /**
   * The cell holds the head already: the copy was resumed from where the cell's copy stands
   * (`resume`), so a head the host prints is a second one.
   */
  headHeld: boolean;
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
  /** The messages the cell has not acknowledged, in order: the first is the one to send. */
  held: HeldMessage[];
  /** What it holds, in bytes: its held messages and its pending items. */
  bytes: number;
  /** The event and document lines it took into the record. */
  taken: { events: number; appDocuments: number };
  /** The host's last word on its copy (`record-done`): after it, nothing is taken. */
  done: HostRecordDone | null;
  /** The runner cut the copy (an event that cannot fit, the record's cap): sealed `too-large`. */
  cut: boolean;
  /**
   * A record line could not be read: nothing more is taken, and the copy was sealed
   * `copy-fell-behind` then.
   */
  broken: boolean;
  /** Its session ended: the seal is built, or there was no record to seal. */
  ended: boolean;
  /**
   * The seal is built: once the cell acknowledges it, the copy is done. Built at the session's end,
   * or at once when a record line could not be read (`broken`), its session then still running.
   */
  sealed: boolean;
  /** Given up, refused, lost, or a message its own reader refused: nothing more is taken or sent. */
  dropped: boolean;
  /** Sends in a row with no answer the copy could act on: each doubles the wait before the next. */
  failures: number;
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
  readonly log: string[] = [];
  retryInMs: number | undefined = undefined;
  result(): RecordStep {
    return this.retryInMs === undefined
      ? { log: this.log }
      : { log: this.log, retryInMs: this.retryInMs };
  }
}

/**
 * Every copy the runner holds. One per session whose host printed a record's head (or a record
 * line it could not read), or whose copy was resumed from where the cell holds it (`resume`), from
 * then until its session has ended and the cell acknowledged its seal, or the copy is dropped and
 * its session has ended. What became of a copy it forgot (`sealed`, `dropped`) it remembers for
 * `done`, the newest `REMEMBERED_COPIES_MAX`.
 */
export class RecordCopies {
  private readonly limits: RecordCopyLimits;
  private readonly scrubber: JsonScrubber;
  private readonly copies = new Map<string, Copy>();
  /** What became of the copies forgotten, oldest first. */
  private readonly outcomes = new Map<string, 'sealed' | 'dropped'>();
  /** What every copy holds together, in bytes: kept as it changes, never counted again. */
  private totalBytes = 0;

  /**
   * `secrets` are every secret the runner holds: the runner's `SessionSecrets`, followed as they
   * change (or a fixed list, in a test). What a record line carries is scrubbed of them before it
   * is held, as everything else a sandbox prints is before the cell hears it.
   */
  constructor(
    options: {
      readonly limits?: Partial<RecordCopyLimits>;
      readonly secrets?: SecretSource | readonly string[];
    } = {},
  ) {
    this.limits = { ...RECORD_COPY_LIMITS, ...options.limits };
    this.scrubber = new JsonScrubber(options.secrets ?? []);
  }

  /** What the runner holds of every copy, in bytes: its unacknowledged messages and what it read. */
  get heldBytes(): number {
    return this.totalBytes;
  }

  /** Whether the runner holds a copy of `sessionId`'s record (dropped ones too, until it ends). */
  holds(sessionId: string): boolean {
    return this.copies.has(sessionId);
  }

  /** Where `sessionId`'s copy stands (`CopyState`). */
  done(sessionId: string): CopyState {
    const copy = this.copies.get(sessionId);
    if (copy === undefined) return this.outcomes.get(sessionId) ?? 'none';
    if (copy.dropped) return 'dropped';
    // Sealed at its break, and acknowledged, while its session runs on.
    if (copy.sealed && copy.held.length === 0) return 'sealed';
    return this.hasHead(copy) ? 'copying' : 'none';
  }

  /** Whether `sessionId`'s copy has a message to send: one the cell has not acknowledged. */
  hasToSend(sessionId: string): boolean {
    const copy = this.copies.get(sessionId);
    return copy !== undefined && !copy.dropped && copy.held.length > 0;
  }

  /** Every session whose copy has a message to send. */
  sessionsToSend(): string[] {
    const sessions: string[] = [];
    for (const copy of this.copies.values()) {
      if (!copy.dropped && copy.held.length > 0) sessions.push(copy.sessionId);
    }
    return sessions;
  }

  /**
   * The one message of `sessionId`'s copy to send now: the oldest the cell has not acknowledged,
   * the same text every time, or null when it has none. Each call is a send, and counts as one.
   */
  next(sessionId: string): RecordMessage | null {
    const copy = this.copies.get(sessionId);
    const message = copy === undefined || copy.dropped ? undefined : copy.held[0];
    if (message === undefined) return null;
    message.sends += 1;
    return { sequence: message.sequence, text: message.text };
  }

  /**
   * The cell's answer to the message `next` gave for `sessionId`, which is the only message out:
   * an ack of it lets it go, a resend from the one after it lets it go too, a refusal drops the
   * copy, and `lost` (the lease is another runner's, or nobody's) drops it without a word. An
   * answer is held to what was sent: an ack of another message, a resend from the message sent
   * (which lets nothing go) or from past the one after it, is no answer, and the message goes
   * again after the wait, as after a failure, counting toward the copy's give-up. A resend from
   * below the message sent asks for what the cell acknowledged and the runner let go: the copy is
   * dropped.
   */
  answered(sessionId: string, answer: RecordAnswer | 'lost'): RecordStep {
    const steps = new Steps();
    const copy = this.copies.get(sessionId);
    const first = copy?.held[0];
    if (copy === undefined || copy.dropped || first === undefined) return steps.result();
    if (answer === 'lost') {
      this.drop(
        copy,
        'the cell says its lease is lost (another runner holds the session, or none does)',
        steps,
      );
      return steps.result();
    }
    switch (answer.type) {
      case 'record.refused':
        this.drop(
          copy,
          `the cell refused it at ${answer.sequence} (${safeReason(answer.reason)})`,
          steps,
        );
        return steps.result();
      case 'record.ack': {
        if (answer.sequence === first.sequence) {
          this.cellHoldsBelow(copy, answer.sequence + 1, steps);
          return steps.result();
        }
        const why =
          answer.sequence >= copy.built
            ? 'which the runner never built'
            : answer.sequence > first.sequence
              ? 'which the runner has not sent'
              : 'which moves nothing';
        steps.log.push(
          `session ${sessionId}: the cell acknowledged its record's message ${answer.sequence}, ${why}; its message ${first.sequence} goes again`,
        );
        this.retryOrGiveUp(copy, steps);
        return steps.result();
      }
      case 'record.resend': {
        if (answer.sequence < first.sequence) {
          this.drop(
            copy,
            `the cell asked for its record from ${answer.sequence}, which it had acknowledged`,
            steps,
          );
          return steps.result();
        }
        if (answer.sequence === first.sequence + 1 && answer.sequence < copy.built) {
          this.cellHoldsBelow(copy, answer.sequence, steps);
          return steps.result();
        }
        if (answer.sequence > first.sequence) {
          const why =
            answer.sequence >= copy.built
              ? 'past what the runner built'
              : 'past the message it was sent';
          steps.log.push(
            `session ${sessionId}: the cell asked for its record from ${answer.sequence}, ${why}; its message ${first.sequence} goes again`,
          );
        }
        // From the message sent: nothing is let go, so it goes again after the wait.
        this.retryOrGiveUp(copy, steps);
        return steps.result();
      }
    }
  }

  /**
   * The call carrying `sessionId`'s message got no answer (the network, a timeout, a 503: nothing
   * kept): it goes again after `retryFirstMs`, doubling with each failure in a row up to
   * `retryMaxMs`, unless it went `sendsMax` times, when the copy is given up instead.
   */
  failed(sessionId: string): RecordStep {
    const steps = new Steps();
    const copy = this.copies.get(sessionId);
    if (copy === undefined || copy.dropped || copy.held.length === 0) return steps.result();
    this.retryOrGiveUp(copy, steps);
    return steps.result();
  }

  /**
   * The cell refused the call carrying `sessionId`'s message (a 400 or a 413): the same call is
   * answered the same, so the copy is dropped.
   */
  refused(sessionId: string): RecordStep {
    const steps = new Steps();
    const copy = this.copies.get(sessionId);
    const first = copy?.held[0];
    if (copy === undefined || copy.dropped || first === undefined) return steps.result();
    this.drop(
      copy,
      `the cell refused the call that carried its message ${first.sequence}, and would refuse it again`,
      steps,
    );
    return steps.result();
  }

  /**
   * `sessionId` holds no lease (released, or lost to another runner): its copy is dropped with no
   * word to the cell, so nothing more of it is taken or sent, and the cell seals what it holds when
   * the lease goes. `line`, a record line that came with no lease, is not taken: a head starts a
   * copy dropped at once, so it reads `dropped`; any other line with no copy starts none.
   */
  unleased(sessionId: string, line: RecordLine | null = null): RecordStep {
    const steps = new Steps();
    let copy = this.copies.get(sessionId);
    if (copy === undefined) {
      if (line?.type !== 'record-head') return steps.result();
      copy = this.newCopy(sessionId);
      this.copies.set(sessionId, copy);
      this.outcomes.delete(sessionId);
    }
    if (!copy.dropped) {
      this.drop(copy, 'its session holds no lease (released, or lost to another runner)', steps);
    }
    return steps.result();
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
      copy = this.newCopy(sessionId);
      this.copies.set(sessionId, copy);
      this.outcomes.delete(sessionId);
    }
    if (!this.takesLines(copy)) return steps.result();
    // Only a document's own chunks follow its entry: any other line ends them, and its tail.
    if (line.type !== 'record-app-document-chunk') this.chunkNext(copy, null);
    switch (line.type) {
      case 'record-head': {
        if (this.hasHead(copy)) {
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
        if (this.hasHead(copy)) this.takeItem(copy, 'events', line.event, nowMs, steps);
        break;
      case 'record-app-document':
        if (this.hasHead(copy)) {
          this.takeItem(copy, 'appDocuments', line.document, nowMs, steps);
          const { sha256, bytes } = line.document;
          if (!copy.dropped) this.chunkNext(copy, { sha256, bytes, taken: 0, tail: '' });
        }
        break;
      case 'record-app-document-chunk':
        if (this.hasHead(copy)) this.takeChunk(copy, line.chunk, nowMs, steps);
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
    return steps.result();
  }

  /**
   * `sessionId`'s sandbox printed a record line the runner could not read (`reason`: longer than
   * a record line may be, not JSON, or refused by the protocol's reader) at `endedAt` (a UTC time
   * in ISO form): nothing more of the record is taken, the host's `record-done` included, so no
   * line after it is read as if none were missing. What was taken before it goes in a last batch,
   * then the seal, `copy-fell-behind` whatever the host's last word would say, at once rather than
   * at the session's end: the cell then holds the copy sealed, so a runner that takes the session
   * over resumes nothing of a copy that is not whole. Logged once, with the session's id and the
   * reason made safe. A copy that takes nothing more already (the host's last word came, the copy
   * was cut, dropped or ended) is left as it is.
   */
  broken(sessionId: string, reason: string, endedAt: string, nowMs: number): RecordStep {
    const steps = new Steps();
    let copy = this.copies.get(sessionId);
    if (copy === undefined) {
      // No head yet: nothing of the record is copied, a head after it included.
      copy = this.newCopy(sessionId);
      this.copies.set(sessionId, copy);
      this.outcomes.delete(sessionId);
    }
    if (!this.takesLines(copy)) return steps.result();
    copy.broken = true;
    this.chunkNext(copy, null);
    const hasHead = this.hasHead(copy);
    steps.log.push(
      `session ${sessionId}: a line of its record could not be read (${safeReason(reason)}): its copy takes nothing more${hasHead ? ', and its seal says copy-fell-behind' : ''}`,
    );
    // With no head there is no record to seal: the copy stays, so a head after it starts none.
    if (hasHead) {
      this.flush(copy, nowMs, steps);
      if (!copy.dropped) this.holdSeal(copy, endedAt, nowMs, steps);
    }
    return steps.result();
  }

  /**
   * `sessionId`'s session ended at `endedAt` (a UTC time in ISO form): what is pending goes in a
   * last batch, then the seal, its cut-off from the host's last word and the lines taken
   * (`cutOffForHostCopy`: no `record-done` is `unfinished`), or `too-large` when the runner cut the
   * copy. A session that printed no head has no record, and nothing is sent. A copy sealed at a
   * line it could not read (`broken`) sends nothing more, and is done once its seal is
   * acknowledged.
   */
  end(sessionId: string, endedAt: string, nowMs: number): RecordStep {
    const steps = new Steps();
    const copy = this.copies.get(sessionId);
    if (copy === undefined || copy.ended) return steps.result();
    copy.ended = true;
    if (copy.sealed) {
      if (copy.held.length === 0) this.forget(copy, 'sealed');
      return steps.result();
    }
    if (!copy.dropped) this.flush(copy, nowMs, steps);
    if (copy.dropped || copy.built === 0) {
      this.forget(copy, copy.dropped ? 'dropped' : null);
      return steps.result();
    }
    this.holdSeal(copy, endedAt, nowMs, steps);
    return steps.result();
  }

  /**
   * `sessionId`'s session is taken over from another runner, and its copy goes on from where the
   * cell's copy stands (`point`), as "Cloud · Design: Shared runner pools",
   * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38, "Picking
   * the copy up", says: its next message is numbered `point.held`, its batches count toward the
   * record's cap from `point.bytes`, and what it took from `point.events` and
   * `point.appDocuments`, so the host's `record-done`, which counts the record's totals, matches
   * the point and what came after it. The cell holds the head, so a head the host prints is a
   * second one, left out. A point that holds nothing (`held` 0) starts no copy: the head the host
   * prints starts it, as for any session. A document whose chunks the point cut is left out by the
   * host, and named by the cell: nothing here adds to it. It holds nothing yet, so unlike the
   * other moves it needs no time.
   */
  resume(sessionId: string, point: RecordCopyPoint): void {
    const before = this.copies.get(sessionId);
    if (before !== undefined) this.forget(before, null);
    this.outcomes.delete(sessionId);
    if (point.held === 0) return;
    const copy = this.newCopy(sessionId);
    copy.headHeld = true;
    copy.built = point.held;
    copy.recordBytes = point.bytes;
    copy.taken = { events: point.events, appDocuments: point.appDocuments };
    this.copies.set(sessionId, copy);
  }

  /**
   * `sessionId`'s session was let go without an end (its lease is another runner's now, or left
   * for one, which copies the record from where the cell's copy stands): its copy is dropped and
   * forgotten, with no word to the cell and no seal, so nothing more of it is taken or sent, and
   * what it held is freed for the others. Logged with the session's id and `why`; a session with
   * no copy says nothing.
   */
  abandon(sessionId: string, why = 'its session was let go to another runner'): RecordStep {
    const steps = new Steps();
    const copy = this.copies.get(sessionId);
    if (copy === undefined) return steps.result();
    copy.ended = true;
    if (copy.dropped || !this.hasHead(copy)) {
      this.forget(copy, copy.dropped ? 'dropped' : null);
    } else if (copy.sealed && copy.held.length === 0) {
      // Sealed at its break, and acknowledged: the cell holds it whole as it is.
      this.forget(copy, 'sealed');
    } else {
      this.drop(copy, why, steps);
    }
    return steps.result();
  }

  /**
   * `sessionId`'s session is left as the runner stops, for another runner to take over. A copy
   * that holds its seal (sealed at a line it could not read, or its session ended) goes on, so the
   * cell holds it sealed: a copy that is not whole, held unsealed, would be resumed by the runner
   * that takes the session over. It is forgotten once the cell acknowledges its seal. Any other
   * copy is dropped as `abandon` drops it, logged with `why`.
   */
  leave(sessionId: string, why: string): RecordStep {
    const copy = this.copies.get(sessionId);
    if (copy === undefined || copy.dropped || !copy.sealed) return this.abandon(sessionId, why);
    copy.ended = true;
    if (copy.held.length === 0) this.forget(copy, 'sealed');
    return new Steps().result();
  }

  /** What time alone moves: each batch whose first line has waited `batchWaitMs` is built. */
  tick(nowMs: number): RecordStep {
    const steps = new Steps();
    for (const copy of [...this.copies.values()]) {
      if (copy.dropped) continue;
      if (copy.pendingSince !== null && nowMs - copy.pendingSince >= this.limits.batchWaitMs) {
        this.flush(copy, nowMs, steps);
      }
    }
    return steps.result();
  }

  private newCopy(sessionId: string): Copy {
    return {
      sessionId,
      head: null,
      headHeld: false,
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
      broken: false,
      ended: false,
      sealed: false,
      dropped: false,
      failures: 0,
    };
  }

  /** Whether `copy` still takes record lines: none after the host's last word, a cut, a break. */
  private takesLines(copy: Copy): boolean {
    return !(copy.dropped || copy.ended || copy.cut || copy.broken || copy.done !== null);
  }

  /** Whether `copy` has its head: the host printed it, or the cell holds it (`resume`). */
  private hasHead(copy: Copy): boolean {
    return copy.head !== null || copy.headHeld;
  }

  /**
   * Builds `copy`'s seal, after its last batch: `endedAt`, and its cut-off, `too-large` when the
   * runner cut the copy, `copy-fell-behind` when a record line could not be read, else from the
   * host's last word and the lines taken (`cutOffForHostCopy`).
   */
  private holdSeal(copy: Copy, endedAt: string, nowMs: number, steps: Steps): void {
    const cutOff: ConversationRecordCutOff | null = copy.cut
      ? 'too-large'
      : copy.broken
        ? 'copy-fell-behind'
        : cutOffForHostCopy(copy.done, copy.taken);
    let seal: RecordSeal;
    try {
      seal = {
        type: 'record.seal',
        sessionId: copy.sessionId,
        sequence: copy.built,
        end: conversationRecordEnd({ endedAt, cutOff }),
      };
    } catch {
      this.drop(copy, 'its end could not be written', steps);
      return;
    }
    if (this.hold(copy, 'record.seal', JSON.stringify(seal), nowMs, steps)) copy.sealed = true;
  }

  /** `copy` holds `delta` bytes more (or fewer), and so does the runner. */
  private grow(copy: Copy, delta: number): void {
    copy.bytes += delta;
    this.totalBytes += delta;
  }

  /** Forgets `copy`, and what it held, remembering what became of it. */
  private forget(copy: Copy, outcome: 'sealed' | 'dropped' | null): void {
    this.grow(copy, -copy.bytes);
    this.copies.delete(copy.sessionId);
    if (outcome === null) return;
    this.outcomes.delete(copy.sessionId);
    this.outcomes.set(copy.sessionId, outcome);
    for (const oldest of this.outcomes.keys()) {
      if (this.outcomes.size <= REMEMBERED_COPIES_MAX) break;
      this.outcomes.delete(oldest);
    }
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

  /** Whether a batch of `bytes` fits: within the batch limit, and the record under its cap. */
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
   * (over the batch limit, or past the record's cap), or that JSON cannot write, cuts the copy:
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
    copy.held.push({ sequence: message.sequence, text, bytes, sends: 0, builtAt: nowMs });
    this.grow(copy, bytes);
    copy.built += 1;
    if (isBatch) copy.recordBytes += bytes;
    return true;
  }

  /**
   * The cell holds every message of `copy` below `sequence`, at least the one sent: those are let
   * go, the next goes at once, and a sealed copy with nothing left is done. That next one, sent
   * `sendsMax` times already, gives the copy up instead.
   */
  private cellHoldsBelow(copy: Copy, sequence: number, steps: Steps): void {
    copy.failures = 0;
    const kept: HeldMessage[] = [];
    for (const message of copy.held) {
      if (message.sequence >= sequence) kept.push(message);
      else this.grow(copy, -message.bytes);
    }
    copy.held = kept;
    if (copy.sealed && copy.held.length === 0) {
      // A copy sealed at its break is kept until its session ends, so its later lines start none.
      if (copy.ended) this.forget(copy, 'sealed');
      return;
    }
    const next = copy.held[0];
    if (next !== undefined && next.sends >= this.limits.sendsMax) this.giveUp(copy, next, steps);
  }

  /**
   * `copy`'s message to send got no answer it can act on: it goes again after the wait, which
   * doubles with each such send in a row (`retryFirstMs` up to `retryMaxMs`), unless it went
   * `sendsMax` times, when the copy is given up instead.
   */
  private retryOrGiveUp(copy: Copy, steps: Steps): void {
    const first = copy.held[0];
    if (first === undefined) return;
    if (first.sends >= this.limits.sendsMax) {
      this.giveUp(copy, first, steps);
      return;
    }
    copy.failures += 1;
    steps.retryInMs = Math.min(
      this.limits.retryMaxMs,
      this.limits.retryFirstMs * 2 ** Math.min(copy.failures - 1, 30),
    );
  }

  private giveUp(copy: Copy, message: HeldMessage, steps: Steps): void {
    this.drop(
      copy,
      `its message ${message.sequence} went ${message.sends} times unacknowledged`,
      steps,
    );
  }

  /**
   * Ends the copy: what it holds is let go, and nothing more is taken or sent, so the cell seals
   * what it holds when the runner lets the session's lease go. Logged with the session's id. A
   * copy whose session runs on stays, dropped, until it ends, so its later lines start nothing.
   */
  private drop(copy: Copy, why: string, steps: Steps): void {
    this.grow(copy, -copy.bytes);
    copy.dropped = true;
    copy.held = [];
    copy.pending = emptyPending();
    copy.chunking = null;
    copy.pendingSince = null;
    if (copy.ended) this.forget(copy, 'dropped');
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
