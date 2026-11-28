import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";
import {
  CONVERSATION_RECORD_CUT_OFF_REASONS,
  CONVERSATION_RECORD_FORMAT,
  CONVERSATION_RECORD_VERSION,
  conversationRecordStream,
  encodeConversationRecord,
  encodeConversationRecordEvent,
  readConversationRecord,
} from "./conversationRecord.ts";
import type { ConversationRecord, ConversationRecordAppDocument } from "./conversationRecord.ts";
import { MCP_APP_MAX_HTML_BYTES } from "./mcpApp.ts";
import { OrchestrationV2StoredEvent } from "./orchestrationV2.ts";

const THREAD = "thread-sprocket-catalog-portal";
const time = (minute: number) => `2026-11-28T10:${String(minute).padStart(2, "0")}:00.000Z`;

const thread = (title: string, minute: number) => ({
  createdBy: "user",
  creationSource: "web",
  id: THREAD,
  projectId: "project-catalog-portal",
  title,
  providerInstanceId: "claude",
  modelSelection: { instanceId: "claude", model: "claude-sonnet-4-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: THREAD },
  forkedFrom: null,
  createdAt: time(0),
  updatedAt: time(minute),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const notice = (id: string, message: unknown, type = "system_notice") => ({
  id,
  type,
  threadId: THREAD,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed",
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: time(2),
  message,
});

/** A short thread, as the wire's JSON holds its stored events (the project's came first). */
const wireEvents = () => [
  {
    sequence: 2,
    commandId: "command:thread-create",
    event: {
      id: "event-2",
      type: "thread.created",
      threadId: THREAD,
      occurredAt: time(0),
      payload: thread("Catalog portal", 0),
    },
  },
  {
    sequence: 5,
    commandId: null,
    event: {
      id: "event-5",
      type: "turn-item.updated",
      threadId: THREAD,
      occurredAt: time(2),
      payload: notice("item-notice", "The catalog portal builds."),
    },
  },
  {
    sequence: 6,
    commandId: "command:thread-rename",
    event: {
      id: "event-6",
      type: "thread.metadata-updated",
      threadId: THREAD,
      occurredAt: time(3),
      payload: thread("Catalog portal search", 3),
    },
  },
  {
    sequence: 9,
    commandId: null,
    event: {
      id: "event-9",
      type: "provider-session.detached",
      threadId: THREAD,
      occurredAt: time(4),
      payload: { providerSessionId: "provider-session-1", detachedAt: time(4) },
    },
  },
];

const decodeStored = Schema.decodeUnknownSync(
  Schema.Array(Schema.toCodecJson(OrchestrationV2StoredEvent)),
);
const storedEvents = () => decodeStored(wireEvents());

const document: ConversationRecordAppDocument = {
  attachmentId: "thread-sprocket-catalog-portal-html-1",
  sha256: "a".repeat(64),
  bytes: 2048,
  csp: { connectDomains: ["https://api.sprocket.example"] },
};

const written = (
  overrides: { cutOff?: (typeof CONVERSATION_RECORD_CUT_OFF_REASONS)[number] } = {},
) =>
  encodeConversationRecord({
    threadId: ThreadId.make(THREAD),
    startedAt: DateTime.makeUnsafe(time(0)),
    events: storedEvents(),
    appDocuments: [document],
    endedAt: DateTime.makeUnsafe(time(15)),
    cutOff: overrides.cutOff ?? null,
  });

/** What a reader receives: the record after `JSON.stringify` and `JSON.parse`. */
const overJson = (value: unknown): Record<string, unknown> =>
  JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

const readOk = (value: unknown): ConversationRecord => {
  const read = readConversationRecord(value);
  if (!read.ok) throw new Error(read.reason);
  return read.value;
};

const reasonFor = (value: unknown): string => {
  const read = readConversationRecord(value);
  if (read.ok) throw new Error("the record was read");
  return read.reason;
};

/** The written record, through JSON, with `change` applied to it. */
const changed = (change: (record: Record<string, unknown>) => void) => {
  const record = overJson(written());
  change(record);
  return record;
};

const eventsOf = (record: Record<string, unknown>) =>
  record.events as Array<Record<string, unknown>>;
const eventAt = (record: Record<string, unknown>, index: number) =>
  eventsOf(record)[index] as Record<string, unknown> & { event: Record<string, unknown> };

describe("an ended session's record", () => {
  it("reads back what was written, after JSON both ways", () => {
    const record = readOk(overJson(written()));
    expect(record.format).toBe(CONVERSATION_RECORD_FORMAT);
    expect(record.version).toBe(CONVERSATION_RECORD_VERSION);
    expect(record.threadId).toBe(THREAD);
    expect(DateTime.formatIso(record.startedAt)).toBe(time(0));
    expect(DateTime.formatIso(record.endedAt)).toBe(time(15));
    expect(record.cutOff).toBeNull();
    expect(record.appDocuments).toEqual([document]);
    expect(record.events).toEqual(storedEvents().map((stored) => ({ kind: "event", ...stored })));
    // The JSON a writer hands on is plain JSON: nothing in it changes through a round trip.
    expect(overJson(written())).toEqual(written());
  });

  it("writes its fields in the order they become known: the head, the body, then the end", () => {
    expect(Object.keys(written())).toEqual([
      "format",
      "version",
      "threadId",
      "startedAt",
      "events",
      "appDocuments",
      "endedAt",
      "cutOff",
    ]);
    // Each event is what the wire's JSON says of it, so the record holds it as the wire did.
    expect(written().events).toEqual(storedEvents().map(encodeConversationRecordEvent));
    expect(written().events).toEqual(wireEvents());
  });

  it.each(CONVERSATION_RECORD_CUT_OFF_REASONS)("reads a record cut off as %s", (cutOff) => {
    expect(readOk(overJson(written({ cutOff }))).cutOff).toBe(cutOff);
  });

  it("reads a record cut off before any event, which replays as nothing", () => {
    const record = readOk(
      overJson(
        encodeConversationRecord({
          threadId: ThreadId.make(THREAD),
          startedAt: DateTime.makeUnsafe(time(0)),
          events: [],
          endedAt: DateTime.makeUnsafe(time(1)),
          cutOff: "unfinished",
        }),
      ),
    );
    expect(record.events).toEqual([]);
    expect(record.appDocuments).toEqual([]);
    expect(conversationRecordStream(record)).toEqual([]);
  });

  it("skips an event or a turn item of a type it does not know, as the wire does", () => {
    const record = readOk(
      changed((json) => {
        eventsOf(json).push(
          {
            sequence: 11,
            commandId: null,
            event: {
              id: "event-11",
              type: "run.from-a-future-host",
              threadId: THREAD,
              occurredAt: time(5),
              payload: { runId: "run-1" },
            },
          },
          {
            sequence: 12,
            commandId: null,
            event: {
              id: "event-12",
              type: "turn-item.updated",
              threadId: THREAD,
              occurredAt: time(6),
              payload: notice("item-future", "A newer kind of item.", "hologram"),
            },
          },
        );
        // A field a newer host added to a known item is left out, as the wire leaves it out.
        (eventAt(json, 1).event.payload as Record<string, unknown>).glow = "bright";
      }),
    );
    expect(record.events.slice(-2)).toEqual([
      { kind: "unknown-event", sequence: 11, eventType: "run.from-a-future-host" },
      { kind: "unknown-event", sequence: 12, eventType: "turn-item.updated" },
    ]);
    expect(record.events[1]).toEqual({ kind: "event", ...storedEvents()[1] });
  });

  it("replays as the thread stream a client joining at the thread's creation reads", () => {
    const record = readOk(
      changed((json) => {
        eventsOf(json).push({
          sequence: 11,
          commandId: null,
          event: {
            id: "event-11",
            type: "run.from-a-future-host",
            threadId: THREAD,
            occurredAt: time(5),
            payload: {},
          },
        });
      }),
    );
    const [created, ...later] = storedEvents();
    if (created?.event.type !== "thread.created") throw new Error("no thread.created");
    expect(conversationRecordStream(record)).toEqual([
      {
        kind: "snapshot",
        snapshotSequence: created.sequence,
        projection: {
          thread: created.event.payload,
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
          updatedAt: created.event.occurredAt,
        },
      },
      ...later.map(({ sequence, event }) => ({ kind: "event", sequence, event })),
      { kind: "unknown-event", sequence: 11, eventType: "run.from-a-future-host" },
    ]);
  });

  it.each([
    ["null", null, "the record is not an object"],
    ["a list", [], "the record is not an object"],
    ["text", "a record", "the record is not an object"],
  ])("refuses %s", (_name, value, reason) => {
    expect(reasonFor(value)).toBe(reason);
  });

  it.each<[string, (record: Record<string, unknown>) => void, string | RegExp]>([
    ["no format", (json) => delete json.format, "`format` is not a conversation record's"],
    [
      "another format",
      (json) => (json.format = "consola.runner-message"),
      "`format` is not a conversation record's",
    ],
    [
      "no version",
      (json) => delete json.version,
      "`version` is not one this reader reads (it reads 1)",
    ],
    [
      "a newer version",
      (json) => (json.version = 2),
      "`version` is not one this reader reads (it reads 1)",
    ],
    [
      "a version as text",
      (json) => (json.version = "1"),
      "`version` is not one this reader reads (it reads 1)",
    ],
    ["no events", (json) => delete json.events, "the record has no `events`"],
    ["events that are not a list", (json) => (json.events = {}), "`events` is not a list"],
    ["no thread", (json) => delete json.threadId, /^`threadId`: /],
    ["a blank thread", (json) => (json.threadId = "  "), /^`threadId`: /],
    ["no start", (json) => delete json.startedAt, /^`startedAt`: /],
    ["a start that is no time", (json) => (json.startedAt = "yesterday"), /^`startedAt`: /],
    ["no end", (json) => delete json.endedAt, /^`endedAt`: /],
    ["no cutOff", (json) => delete json.cutOff, /^`cutOff`: /],
    ["an unknown cutOff", (json) => (json.cutOff = "lost"), /^`cutOff`: /],
    ["no appDocuments", (json) => delete json.appDocuments, /^`appDocuments`: /],
    ["a field the record does not name", (json) => (json.title = "Catalog portal"), /^`title`: /],
    [
      "an event that is not an object",
      (json) => (eventsOf(json)[1] = 5 as never),
      "`events[1]` is not an object",
    ],
    [
      "an event with no command",
      (json) => delete eventAt(json, 1).commandId,
      "`events[1]` has no `commandId`",
    ],
    [
      "an event with a field the record does not name",
      (json) => (eventAt(json, 1).kind = "event"),
      "`events[1]` has `kind`, which the record does not name",
    ],
    [
      "an event whose command is blank",
      (json) => (eventAt(json, 2).commandId = " "),
      /^`events\[2\]\.commandId`: /,
    ],
    [
      "an event whose sequence is negative",
      (json) => (eventAt(json, 1).sequence = -1),
      /^`events\[1\]\.sequence`: /,
    ],
    [
      "a known event that does not decode in full",
      (json) => ((eventAt(json, 1).event.payload as Record<string, unknown>).message = 7),
      "`events[1].event.payload.message`: Expected string",
    ],
    [
      "a known event whose payload is of another type",
      (json) => {
        const payload = eventAt(json, 3).event.payload as Record<string, unknown>;
        payload.providerSessionId = 5;
      },
      "`events[3].event.payload.providerSessionId`: Expected string",
    ],
    ["an event with no type", (json) => delete eventAt(json, 3).event.type, /^`events\[3\]\.event/],
    [
      "an event that repeats a sequence",
      (json) => (eventAt(json, 2).sequence = 5),
      "`events[2].sequence` does not come after the event before it",
    ],
    [
      "events out of order",
      (json) => (eventAt(json, 3).sequence = 3),
      "`events[3].sequence` does not come after the event before it",
    ],
    [
      "an event of another thread",
      (json) => {
        eventAt(json, 3).event.threadId = "thread-sprocket-other";
      },
      "`events[3].event.threadId` is not the record's thread",
    ],
    [
      "an unknown event of another thread",
      (json) =>
        eventsOf(json).push({
          sequence: 11,
          commandId: null,
          event: {
            id: "event-11",
            type: "run.from-a-future-host",
            threadId: "thread-sprocket-other",
            occurredAt: time(5),
          },
        }),
      "`events[4].event.threadId` is not the record's thread",
    ],
    [
      "a first event that is not the thread's creation",
      (json) => eventsOf(json).shift(),
      "`events[0]` is not the thread's creation (`thread.created`)",
    ],
    [
      "a whole record with no event",
      (json) => (json.events = []),
      "`events` is empty, but `cutOff` says the record is whole",
    ],
    [
      "a document with no hash",
      (json) => delete (json.appDocuments as Array<Record<string, unknown>>)[0]!.sha256,
      /^`appDocuments\[0\]\.sha256`: /,
    ],
    [
      "a document whose hash is not SHA-256 in lowercase hex",
      (json) => ((json.appDocuments as Array<Record<string, unknown>>)[0]!.sha256 = "A".repeat(64)),
      /^`appDocuments\[0\]\.sha256`: /,
    ],
    [
      "a document larger than an app's document may be",
      (json) =>
        ((json.appDocuments as Array<Record<string, unknown>>)[0]!.bytes =
          MCP_APP_MAX_HTML_BYTES + 1),
      /^`appDocuments\[0\]\.bytes`: /,
    ],
    [
      "a document with a field the record does not name",
      (json) => ((json.appDocuments as Array<Record<string, unknown>>)[0]!.html = "<p>app</p>"),
      /^`appDocuments\[0\]\.html`: /,
    ],
    [
      "a document named twice",
      (json) => (json.appDocuments as Array<unknown>).push(document),
      "`appDocuments[1].attachmentId` repeats another document's",
    ],
    [
      "a document whose policy holds a domain an app's policy may not",
      (json) =>
        ((json.appDocuments as Array<Record<string, unknown>>)[0]!.csp = {
          connectDomains: ["javascript:alert(1)"],
        }),
      "`appDocuments[0].csp` holds what an MCP app's policy may not",
    ],
  ])("refuses %s", (_name, change, reason) => {
    const refusal = reasonFor(changed(change));
    if (typeof reason === "string") expect(refusal).toBe(reason);
    else expect(refusal).toMatch(reason);
  });

  it("names the field in a reason, never what the field held", () => {
    const secret = "sprocket-secret-4f2a";
    const reasons = [
      reasonFor(changed((json) => (json.cutOff = secret))),
      reasonFor(changed((json) => (json.startedAt = secret))),
      reasonFor(changed((json) => (eventAt(json, 2).commandId = { secret }))),
      reasonFor(
        changed((json) => {
          (eventAt(json, 1).event.payload as Record<string, unknown>).status = secret;
        }),
      ),
      reasonFor(
        changed(
          (json) => ((json.appDocuments as Array<Record<string, unknown>>)[0]!.sha256 = secret),
        ),
      ),
    ];
    for (const reason of reasons) expect(reason).not.toContain(secret);
  });

  it("never throws on what it reads", () => {
    const values: unknown[] = [
      undefined,
      0,
      true,
      { format: CONVERSATION_RECORD_FORMAT, version: CONVERSATION_RECORD_VERSION, events: [null] },
      { ...overJson(written()), events: [[], {}, "event"] },
      { ...overJson(written()), appDocuments: null },
      { ...overJson(written()), appDocuments: [{ csp: { connectDomains: 5 } }] },
    ];
    for (const value of values) {
      expect(() => readConversationRecord(value)).not.toThrow();
      expect(readConversationRecord(value).ok).toBe(false);
    }
  });
});
