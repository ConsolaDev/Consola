/**
 * The envelope of an ended session's stored record: what is kept of a conversation once its host
 * has gone (a cloud session's sandbox stops after ten idle minutes). Consola's own, not t3's, and
 * MIT as the rest of the package.
 *
 * The record is one JSON object. Its frame (format, version, which thread, when it started and
 * ended, whether it is whole, the MCP app documents it names) is `@consola/runner-protocol`'s,
 * so the sides that never open an item (the runner, the cloud app, the session gateway) read and
 * write it with that package alone. Its `events` are this package's: the thread's stored events,
 * as the session's host replays them (`ThreadHandle.events(after)`, the session's own thread
 * only), projected for the wire and each in the wire's JSON. This file reads the whole record:
 * the frame through runner-protocol, then each event as a live client decodes the same event on
 * the wire, so an event or a turn item of a type it does not know is kept as an `unknown-event`
 * and skipped, and a record written by a newer host still reads; a known one must decode in full.
 *
 * The record keeps what the wire carried, no more: command output and diffs the wire left out
 * (`outputOmitted`, the capped checkpoint files) stay out, and an ended conversation cannot fetch
 * them on demand, as a live one can.
 */
import {
  conversationRecordEnd,
  conversationRecordHead,
  readConversationRecordFrame,
  sealConversationRecord,
} from '@consola/runner-protocol';
import type {
  ConversationRecordAppDocument,
  ConversationRecordCutOff,
  ConversationRecordFrame,
  ConversationRecordJson,
} from '@consola/runner-protocol';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';

import { CommandId } from './baseSchemas.ts';
import { OrchestrationV2StoredEvent, OrchestrationV2ThreadStreamItem } from './orchestrationV2.ts';
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
} from './orchestrationV2.ts';

export {
  CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES,
  CONVERSATION_RECORD_CUT_OFF_REASONS,
  CONVERSATION_RECORD_FORMAT,
  CONVERSATION_RECORD_VERSION,
} from '@consola/runner-protocol';
export type {
  ConversationRecordAppDocument,
  ConversationRecordCutOff,
  ConversationRecordJson,
  DroppedAppDocument,
} from '@consola/runner-protocol';

/** One of a record's events, as its reader gives it. */
export type ConversationRecordEvent =
  | {
      readonly kind: 'event';
      readonly sequence: number;
      readonly commandId: CommandId | null;
      readonly event: OrchestrationV2DomainEvent;
    }
  /** An event, or a turn item, of a type this reader does not know: skipped, as the wire skips it. */
  | { readonly kind: 'unknown-event'; readonly sequence: number; readonly eventType: string };

/**
 * A record as its reader gives it: the frame as runner-protocol reads it (times as ISO strings,
 * the documents it kept and the ones it left out), and the events decoded.
 */
export interface ConversationRecord extends Omit<ConversationRecordFrame, 'events'> {
  /**
   * The thread's stored events, in sequence order: the first is the thread's creation
   * (`thread.created`), and a sequence only grows (the host's store numbers every thread's events
   * together, so they need not be consecutive).
   */
  readonly events: ReadonlyArray<ConversationRecordEvent>;
}

/** What a writer hands `encodeConversationRecord`: the frame's values and the stored events. */
export interface ConversationRecordInput {
  readonly threadId: string;
  /** A UTC time in ISO form. */
  readonly startedAt: string;
  /** The session's own thread's events, as `ThreadHandle.events(after)` gives them. */
  readonly events: ReadonlyArray<OrchestrationV2StoredEvent>;
  readonly appDocuments?: ReadonlyArray<ConversationRecordAppDocument>;
  /** A UTC time in ISO form. */
  readonly endedAt: string;
  readonly cutOff: ConversationRecordCutOff | null;
}

/**
 * What reading a record gives: the record, or why it was refused. A reason names the field
 * (`events[3].event.payload.status`), never what the field held, so it can be logged.
 */
export type ConversationRecordRead =
  | { readonly ok: true; readonly value: ConversationRecord }
  | { readonly ok: false; readonly reason: string };

const encodeStoredEvent = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2StoredEvent));
// An event decodes as the wire decodes it, so a newer host's fields and kinds are skipped.
const decodeStreamItem = Schema.decodeUnknownResult(
  Schema.toCodecJson(OrchestrationV2ThreadStreamItem),
);
const decodeCommandId = Schema.decodeUnknownResult(Schema.toCodecJson(Schema.NullOr(CommandId)));

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

/** How much of a key a reason quotes: a record's keys can come from what the host wrote. */
const KEY_MAX = 64;

/** How much of a schema's message a reason keeps: a union's lists every member it expected. */
const MESSAGE_MAX = 160;

const capped = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** A field's path as a reason names it: `events[3].event.payload`. */
function pathOf(prefix: string, path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>) {
  let rendered = prefix;
  for (const segment of path) {
    const key = Predicate.isObject(segment) ? segment.key : segment;
    if (typeof key === 'number') {
      rendered += `[${key}]`;
    } else {
      const name = capped(String(key), KEY_MAX);
      rendered += rendered === '' ? name : `.${name}`;
    }
  }
  return rendered;
}

/**
 * A schema's problem as a reason: the field's path, then what was expected there. Of the
 * problems a union reports, one per member it tried, the deepest is the one inside the member
 * the value meant to be (an event's payload, not its `type`).
 */
function issueReason(prefix: string, error: Schema.SchemaError): string {
  const found = formatIssue(error.issue).issues;
  const deepest = found.reduce<(typeof found)[number] | undefined>(
    (best, issue) =>
      best === undefined || (issue.path?.length ?? 0) > (best.path?.length ?? 0) ? issue : best,
    undefined,
  );
  if (deepest === undefined) return `\`${prefix}\` is not valid`;
  const field = pathOf(prefix, deepest.path ?? []);
  return `\`${field}\`: ${capped(deepest.message, MESSAGE_MAX)}`;
}

const STORED_EVENT_FIELDS = ['sequence', 'commandId', 'event'] as const;

type ReadEvent =
  | { readonly ok: true; readonly value: ConversationRecordEvent }
  | { readonly ok: false; readonly reason: string };

/** Decodes `events[index]` as the wire decodes the same event. May throw: see `readEvent`. */
function decodeEvent(raw: Record<string, unknown>, at: string, threadId: string): ReadEvent {
  const commandId = decodeCommandId(raw.commandId);
  if (Result.isFailure(commandId)) {
    return { ok: false, reason: issueReason(`${at}.commandId`, commandId.failure) };
  }
  const item = decodeStreamItem({ kind: 'event', sequence: raw.sequence, event: raw.event });
  if (Result.isFailure(item)) return { ok: false, reason: issueReason(at, item.failure) };
  const decoded = item.success;
  // The event decodes as the wire's `event` item, so it is that or an unknown one.
  if (decoded.kind === 'unknown-event') {
    const rawThread = Predicate.isObject(raw.event) ? raw.event.threadId : undefined;
    if (rawThread !== threadId) {
      return { ok: false, reason: `\`${at}.event.threadId\` is not the record's thread` };
    }
    return { ok: true, value: decoded };
  }
  if (decoded.kind !== 'event') return { ok: false, reason: `\`${at}\` is not a stored event` };
  if (decoded.event.threadId !== threadId) {
    return { ok: false, reason: `\`${at}.event.threadId\` is not the record's thread` };
  }
  return {
    ok: true,
    value: {
      kind: 'event',
      sequence: decoded.sequence,
      commandId: commandId.success,
      event: decoded.event,
    },
  };
}

/**
 * Reads `events[index]`: a stored event of the record's thread (`sequence`, `commandId` and
 * `event`; a field it does not name is left out). The host is untrusted, and a value can nest
 * deeper than a decoder's stack (an accessibility tree in an image's source, say): Effect's
 * `Result` adapter then throws, so whatever throws refuses the event instead.
 */
function readEvent(raw: unknown, index: number, threadId: string): ReadEvent {
  const at = `events[${index}]`;
  if (!Predicate.isObject(raw) || Array.isArray(raw)) {
    return { ok: false, reason: `\`${at}\` is not an object` };
  }
  const missing = STORED_EVENT_FIELDS.find((field) => !Object.hasOwn(raw, field));
  if (missing !== undefined) return { ok: false, reason: `\`${at}\` has no \`${missing}\`` };
  try {
    return decodeEvent(raw, at, threadId);
  } catch {
    return { ok: false, reason: `\`${at}\` could not be decoded (it may nest too deeply)` };
  }
}

/**
 * Reads a record, parsed from JSON: its frame as runner-protocol reads it, then its events as
 * the wire reads them. The frame's refusals are runner-protocol's (an unknown `format` or
 * `version`, a missing or malformed head or end field), and a document it cannot keep is left
 * out and named in `droppedAppDocuments`. An event that is malformed, of another thread, out of
 * order, or not the thread's creation where it must be refuses the record with a reason that
 * names the field, and so does a whole record with no event. Never throws.
 */
export function readConversationRecord(value: unknown): ConversationRecordRead {
  const frame = readConversationRecordFrame(value);
  if (!frame.ok) return frame;
  const { threadId, cutOff } = frame.value;

  const events: ConversationRecordEvent[] = [];
  for (const [index, raw] of frame.value.events.entries()) {
    const event = readEvent(raw, index, threadId);
    if (!event.ok) return event;
    const previous = events.at(-1);
    if (previous !== undefined && event.value.sequence <= previous.sequence) {
      return {
        ok: false,
        reason: `\`events[${index}].sequence\` does not come after the event before it`,
      };
    }
    if (
      index === 0 &&
      (event.value.kind !== 'event' || event.value.event.type !== 'thread.created')
    ) {
      return { ok: false, reason: "`events[0]` is not the thread's creation (`thread.created`)" };
    }
    events.push(event.value);
  }
  if (events.length === 0 && cutOff === null) {
    return { ok: false, reason: '`events` is empty, but `cutOff` says the record is whole' };
  }
  return { ok: true, value: { ...frame.value, events } };
}

/**
 * One stored event as a record holds it: the wire's JSON of `{ sequence, commandId, event }`.
 * What the host writes for each event of the session's own thread.
 */
export function encodeConversationRecordEvent(stored: OrchestrationV2StoredEvent): unknown {
  return encodeStoredEvent(stored);
}

/**
 * A whole record in JSON, ready for `JSON.stringify`, for a writer that holds every part at once
 * and wrote each itself (a test, say): runner-protocol's head and end around the events, sealed.
 * Throws on input the reader would refuse or leave out, since that is the writer's own mistake;
 * a sealer of what a host printed uses runner-protocol's `sealConversationRecord`, which leaves
 * such a document out instead.
 */
export function encodeConversationRecord(input: ConversationRecordInput): ConversationRecordJson {
  const seal = sealConversationRecord({
    head: conversationRecordHead({ threadId: input.threadId, startedAt: input.startedAt }),
    events: input.events.map(encodeConversationRecordEvent),
    ...(input.appDocuments === undefined ? {} : { appDocuments: input.appDocuments }),
    end: conversationRecordEnd({ endedAt: input.endedAt, cutOff: input.cutOff }),
  });
  if (!seal.ok) throw new Error(`A record its reader would refuse: ${seal.reason}`);
  const [dropped] = seal.value.droppedAppDocuments;
  if (dropped !== undefined) {
    throw new Error(`A document its reader would leave out: ${dropped.reason}`);
  }
  return seal.value.record;
}

/** The thread as its creation leaves it: what a client joining right then is sent. */
function createdThread(
  created: Extract<OrchestrationV2DomainEvent, { readonly type: 'thread.created' }>,
): OrchestrationV2ThreadProjection {
  return {
    thread: created.payload,
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: created.occurredAt,
  };
}

/**
 * A record as the thread stream a client joining at the thread's creation would have read: a
 * snapshot of the thread as created, then every event after it, an unknown one as
 * `unknown-event`. A client folds it with the reducer it folds the live stream with, so the
 * stored conversation shows as the live one did. Empty for a record cut off before any event.
 */
export function conversationRecordStream(
  record: ConversationRecord,
): ReadonlyArray<OrchestrationV2ThreadStreamItem> {
  const [first, ...rest] = record.events;
  if (first?.kind !== 'event' || first.event.type !== 'thread.created') return [];
  const snapshot: OrchestrationV2ThreadStreamItem = {
    kind: 'snapshot',
    snapshotSequence: first.sequence,
    projection: createdThread(first.event),
  };
  return [
    snapshot,
    ...rest.map(
      (stored): OrchestrationV2ThreadStreamItem =>
        stored.kind === 'event'
          ? { kind: 'event', sequence: stored.sequence, event: stored.event }
          : stored,
    ),
  ];
}
