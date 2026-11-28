/**
 * The envelope of an ended session's stored record: what is kept of a conversation once its host
 * has gone (a cloud session's sandbox stops after ten idle minutes). Consola's own, not t3's, and
 * MIT as the rest of the package: the host writes it, the runner and the cloud app carry it and
 * keep it, and a client reads it back.
 *
 * The record is one JSON object. Every field but `events` is its frame: which conversation it is,
 * the format's version, when it started and ended, whether it is whole, and the MCP app documents
 * it names. The frame holds no item and no text of the conversation, so a side that never parses
 * an item (the runner, the cloud app) can store and serve a record, and assemble one from parts,
 * by its frame alone, with `events` an array of JSON values it does not open. Only the packages
 * that read items (the host, a conversation client) read `events`, here.
 *
 * `events` holds the thread's stored events in the order the host's `events(after)` replays them
 * (`OrchestrationV2StoredEvent`, projected for the wire), each in the wire's JSON. A reader
 * decodes each as a live client decodes the same event on the wire: an event or a turn item of a
 * type it does not know is kept as an `unknown-event` and skipped, so a record written by a newer
 * host still reads; a known one must decode in full.
 */
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import { CommandId, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { MCP_APP_MAX_HTML_BYTES, readMcpAppCsp } from "./mcpApp.ts";
import type { McpAppCsp } from "./mcpApp.ts";
import { OrchestrationV2StoredEvent, OrchestrationV2ThreadStreamItem } from "./orchestrationV2.ts";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
} from "./orchestrationV2.ts";

/** What a record's `format` says: this JSON is a conversation's record. */
export const CONVERSATION_RECORD_FORMAT = "consola.conversation-record";

/**
 * The record's version: the one this package writes, and the only one its reader reads. A change
 * a reader of this version could misread is a new version, and the reader keeps reading every
 * version it ever read, since a record is kept long after its host is gone.
 */
export const CONVERSATION_RECORD_VERSION = 1;

/**
 * Why a record is not whole, when it is not (`cutOff`):
 *
 * - `copy-fell-behind`: the host could not copy out every event as fast as the session stored
 *   them, and left some out rather than hold up a turn.
 * - `too-large`: the record reached its size cap, and what followed was not kept.
 * - `unfinished`: the session ended before its host said the record was done (a crash, the
 *   sandbox's lifetime), so its last events may be missing.
 *
 * A new reason joins the reader before any writer uses it.
 */
export const CONVERSATION_RECORD_CUT_OFF_REASONS = [
  "copy-fell-behind",
  "too-large",
  "unfinished",
] as const;
export type ConversationRecordCutOff = (typeof CONVERSATION_RECORD_CUT_OFF_REASONS)[number];

const isSha256 = Schema.makeFilter((value: string) => /^[0-9a-f]{64}$/.test(value), {
  expected: "a SHA-256 digest in lowercase hex",
});

const Domains = Schema.Array(Schema.String);

const McpAppCspSchema = Schema.Struct({
  connectDomains: Schema.optionalKey(Domains),
  resourceDomains: Schema.optionalKey(Domains),
  frameDomains: Schema.optionalKey(Domains),
  baseUriDomains: Schema.optionalKey(Domains),
});

/**
 * An MCP app's saved document (`ui://`), as the record names it. The document itself is not in
 * the record: its bytes travel and are kept beside it, as a blob named by `sha256`, so a document
 * (up to `MCP_APP_MAX_HTML_BYTES`) never has to fit in a part of the record, and the one who
 * serves it can check what it serves against the hash (42.46, CON-214, carries and keeps them;
 * until then a record names none).
 *
 * - `attachmentId`: the id the tool item's MCP app reference names (`McpAppReference`).
 * - `sha256` and `bytes`: the saved document's digest, in lowercase hex, and its length in bytes.
 * - `csp`: the content security policy the tool declared, as `readMcpAppCsp` keeps it, which the
 *   one who serves the document sends with it.
 */
export const ConversationRecordAppDocument = Schema.Struct({
  attachmentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  sha256: Schema.String.check(isSha256),
  bytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(MCP_APP_MAX_HTML_BYTES)),
  csp: Schema.optionalKey(McpAppCspSchema),
});
export type ConversationRecordAppDocument = typeof ConversationRecordAppDocument.Type;

/** The frame: every field of a record but `events`, in JSON (times as ISO strings). */
const ConversationRecordFrameJson = Schema.Struct({
  format: Schema.Literal(CONVERSATION_RECORD_FORMAT),
  version: Schema.Literal(CONVERSATION_RECORD_VERSION),
  threadId: ThreadId,
  startedAt: Schema.DateTimeUtcFromString,
  appDocuments: Schema.Array(ConversationRecordAppDocument),
  endedAt: Schema.DateTimeUtcFromString,
  cutOff: Schema.NullOr(Schema.Literals(CONVERSATION_RECORD_CUT_OFF_REASONS)),
});

/** A time in UTC, as the wire's schemas hold one (Effect's `DateTime.Utc`). */
type Utc = typeof Schema.DateTimeUtc.Type;

/** One of a record's events, as its reader gives it. */
export type ConversationRecordEvent =
  | {
      readonly kind: "event";
      readonly sequence: number;
      readonly commandId: CommandId | null;
      readonly event: OrchestrationV2DomainEvent;
    }
  /** An event, or a turn item, of a type this reader does not know: skipped, as the wire skips it. */
  | { readonly kind: "unknown-event"; readonly sequence: number; readonly eventType: string };

/** A record as its reader gives it. */
export interface ConversationRecord {
  readonly format: typeof CONVERSATION_RECORD_FORMAT;
  readonly version: typeof CONVERSATION_RECORD_VERSION;
  /** Which conversation it is: the thread's id (on a host, the session's). */
  readonly threadId: ThreadId;
  /** When the session started. */
  readonly startedAt: Utc;
  /**
   * The thread's stored events, in sequence order: the first is the thread's creation
   * (`thread.created`), and a sequence only grows (the host's store numbers every thread's events
   * together, so they need not be consecutive).
   */
  readonly events: ReadonlyArray<ConversationRecordEvent>;
  /** The MCP app documents the record names; their bytes are kept beside it. */
  readonly appDocuments: ReadonlyArray<ConversationRecordAppDocument>;
  /** When the session ended. */
  readonly endedAt: Utc;
  /** Null for a whole record; otherwise why it is not (`CONVERSATION_RECORD_CUT_OFF_REASONS`). */
  readonly cutOff: ConversationRecordCutOff | null;
}

/** What a writer hands `encodeConversationRecord`: the frame's values and the stored events. */
export interface ConversationRecordInput {
  readonly threadId: ThreadId;
  readonly startedAt: Utc;
  readonly events: ReadonlyArray<OrchestrationV2StoredEvent>;
  readonly appDocuments?: ReadonlyArray<ConversationRecordAppDocument>;
  readonly endedAt: Utc;
  readonly cutOff: ConversationRecordCutOff | null;
}

/** A record in JSON. Its frame is typed; its events are JSON values only an item reader opens. */
export interface ConversationRecordJson {
  readonly format: typeof CONVERSATION_RECORD_FORMAT;
  readonly version: typeof CONVERSATION_RECORD_VERSION;
  readonly threadId: string;
  readonly startedAt: string;
  readonly events: ReadonlyArray<unknown>;
  readonly appDocuments: ReadonlyArray<typeof ConversationRecordAppDocument.Encoded>;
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

const encodeFrame = Schema.encodeSync(ConversationRecordFrameJson);
const encodeStoredEvent = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2StoredEvent));
// The frame is strict: a field the record does not name is refused, so nothing rides along.
const decodeFrame = Schema.decodeUnknownResult(ConversationRecordFrameJson, {
  onExcessProperty: "error",
});
// An event decodes as the wire decodes it, so a newer host's fields and kinds are skipped.
const decodeStreamItem = Schema.decodeUnknownResult(
  Schema.toCodecJson(OrchestrationV2ThreadStreamItem),
);
const decodeCommandId = Schema.decodeUnknownResult(Schema.toCodecJson(Schema.NullOr(CommandId)));

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

/** A field's path as a reason names it: `events[3].event.payload`. */
function pathOf(prefix: string, path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>) {
  let rendered = prefix;
  for (const segment of path) {
    const key = Predicate.isObject(segment) ? segment.key : segment;
    rendered +=
      typeof key === "number" ? `[${key}]` : rendered === "" ? String(key) : `.${String(key)}`;
  }
  return rendered;
}

/** How much of a schema's message a reason keeps: a union's lists every member it expected. */
const MESSAGE_MAX = 160;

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
  if (deepest === undefined) return `\`${prefix === "" ? "the record" : prefix}\` is not valid`;
  const field = pathOf(prefix, deepest.path ?? []);
  const message =
    deepest.message.length <= MESSAGE_MAX
      ? deepest.message
      : `${deepest.message.slice(0, MESSAGE_MAX - 1)}…`;
  return `\`${field === "" ? "the record" : field}\`: ${message}`;
}

const refused = (reason: string): ConversationRecordRead => ({ ok: false, reason });

const STORED_EVENT_FIELDS = ["sequence", "commandId", "event"] as const;

type ReadEvent =
  | { readonly ok: true; readonly value: ConversationRecordEvent }
  | {
      readonly ok: false;
      readonly reason: string;
    };

/** Reads `events[index]`: a stored event of the record's thread, as the wire decodes it. */
function readEvent(raw: unknown, index: number, threadId: ThreadId): ReadEvent {
  const at = `events[${index}]`;
  if (!Predicate.isObject(raw) || Array.isArray(raw)) {
    return { ok: false, reason: `\`${at}\` is not an object` };
  }
  const missing = STORED_EVENT_FIELDS.find((field) => !Object.hasOwn(raw, field));
  if (missing !== undefined) return { ok: false, reason: `\`${at}\` has no \`${missing}\`` };
  const extra = Object.keys(raw).find(
    (field) => !(STORED_EVENT_FIELDS as ReadonlyArray<string>).includes(field),
  );
  if (extra !== undefined) {
    return { ok: false, reason: `\`${at}\` has \`${extra}\`, which the record does not name` };
  }
  const commandId = decodeCommandId(raw.commandId);
  if (Result.isFailure(commandId)) {
    return { ok: false, reason: issueReason(`${at}.commandId`, commandId.failure) };
  }
  const item = decodeStreamItem({ kind: "event", sequence: raw.sequence, event: raw.event });
  if (Result.isFailure(item)) return { ok: false, reason: issueReason(at, item.failure) };
  const decoded = item.success;
  // The event decodes as the wire's `event` item, so it is that or an unknown one.
  if (decoded.kind === "unknown-event") {
    const rawThread = Predicate.isObject(raw.event) ? raw.event.threadId : undefined;
    if (rawThread !== threadId) {
      return { ok: false, reason: `\`${at}.event.threadId\` is not the record's thread` };
    }
    return { ok: true, value: decoded };
  }
  if (decoded.kind !== "event") return { ok: false, reason: `\`${at}\` is not a stored event` };
  if (decoded.event.threadId !== threadId) {
    return { ok: false, reason: `\`${at}.event.threadId\` is not the record's thread` };
  }
  return {
    ok: true,
    value: {
      kind: "event",
      sequence: decoded.sequence,
      commandId: commandId.success,
      event: decoded.event,
    },
  };
}

const CSP_KEYS = ["connectDomains", "resourceDomains", "frameDomains", "baseUriDomains"] as const;

/** Whether `readMcpAppCsp` keeps the policy whole: nothing in it an app's reader would drop. */
function keptWhole(csp: McpAppCsp): boolean {
  const kept = readMcpAppCsp(csp) ?? {};
  return CSP_KEYS.every((key) => {
    const given = csp[key];
    const read = kept[key];
    if (given === undefined) return read === undefined;
    return (
      read !== undefined &&
      read.length === given.length &&
      read.every((domain, index) => domain === given[index])
    );
  });
}

/**
 * Reads a record, parsed from JSON: its frame strictly, its events as the wire reads them. An
 * unknown `format` or `version`, a frame field missing, one the record does not name, or one that
 * is not what it names, and an event that is malformed, of another thread, out of order, or not
 * the thread's creation where it must be are each refused with a reason that names the field.
 * Never throws.
 */
export function readConversationRecord(value: unknown): ConversationRecordRead {
  if (!Predicate.isObject(value) || Array.isArray(value)) {
    return refused("the record is not an object");
  }
  if (value.format !== CONVERSATION_RECORD_FORMAT) {
    return refused("`format` is not a conversation record's");
  }
  if (value.version !== CONVERSATION_RECORD_VERSION) {
    return refused(
      `\`version\` is not one this reader reads (it reads ${CONVERSATION_RECORD_VERSION})`,
    );
  }
  if (!Object.hasOwn(value, "events")) return refused("the record has no `events`");
  const { events, ...frameFields } = value;
  if (!Array.isArray(events)) return refused("`events` is not a list");

  const frame = decodeFrame(frameFields);
  if (Result.isFailure(frame)) return refused(issueReason("", frame.failure));
  const { threadId, appDocuments, cutOff } = frame.success;

  const read: ConversationRecordEvent[] = [];
  for (const [index, raw] of events.entries()) {
    const event = readEvent(raw, index, threadId);
    if (!event.ok) return refused(event.reason);
    const previous = read.at(-1);
    if (previous !== undefined && event.value.sequence <= previous.sequence) {
      return refused(`\`events[${index}].sequence\` does not come after the event before it`);
    }
    if (
      index === 0 &&
      (event.value.kind !== "event" || event.value.event.type !== "thread.created")
    ) {
      return refused("`events[0]` is not the thread's creation (`thread.created`)");
    }
    read.push(event.value);
  }
  if (read.length === 0 && cutOff === null) {
    return refused("`events` is empty, but `cutOff` says the record is whole");
  }

  const attachmentIds = new Set<string>();
  for (const [index, saved] of appDocuments.entries()) {
    if (attachmentIds.has(saved.attachmentId)) {
      return refused(`\`appDocuments[${index}].attachmentId\` repeats another document's`);
    }
    attachmentIds.add(saved.attachmentId);
    if (saved.csp !== undefined && !keptWhole(saved.csp)) {
      return refused(`\`appDocuments[${index}].csp\` holds what an MCP app's policy may not`);
    }
  }

  return { ok: true, value: { ...frame.success, events: read } };
}

/** One stored event as a record holds it: the wire's JSON of `{ sequence, commandId, event }`. */
export function encodeConversationRecordEvent(stored: OrchestrationV2StoredEvent): unknown {
  return encodeStoredEvent(stored);
}

/**
 * A record in JSON, ready for `JSON.stringify`, its fields in the order they become known: the
 * head (`format`, `version`, `threadId`, `startedAt`) as the copy begins, then the events and the
 * documents as the session stores them, then the end (`endedAt`, `cutOff`) once it is sealed.
 * Throws on input its own types allow but the record does not (a blank id, say).
 */
export function encodeConversationRecord(input: ConversationRecordInput): ConversationRecordJson {
  const frame = encodeFrame({
    format: CONVERSATION_RECORD_FORMAT,
    version: CONVERSATION_RECORD_VERSION,
    threadId: input.threadId,
    startedAt: input.startedAt,
    appDocuments: input.appDocuments ?? [],
    endedAt: input.endedAt,
    cutOff: input.cutOff,
  });
  return {
    format: frame.format,
    version: frame.version,
    threadId: frame.threadId,
    startedAt: frame.startedAt,
    events: input.events.map(encodeConversationRecordEvent),
    appDocuments: frame.appDocuments,
    endedAt: frame.endedAt,
    cutOff: frame.cutOff,
  };
}

/** The thread as its creation leaves it: what a client joining right then is sent. */
function createdThread(
  created: Extract<OrchestrationV2DomainEvent, { readonly type: "thread.created" }>,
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
  if (first?.kind !== "event" || first.event.type !== "thread.created") return [];
  const snapshot: OrchestrationV2ThreadStreamItem = {
    kind: "snapshot",
    snapshotSequence: first.sequence,
    projection: createdThread(first.event),
  };
  return [
    snapshot,
    ...rest.map((stored): OrchestrationV2ThreadStreamItem =>
      stored.kind === "event"
        ? { kind: "event", sequence: stored.sequence, event: stored.event }
        : stored,
    ),
  ];
}
