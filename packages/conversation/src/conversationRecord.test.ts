import { describe, expect, it } from "@effect/vitest";
import {
  APP_DOCUMENT_POLICY_DOMAIN_MAX,
  APP_DOCUMENT_POLICY_DOMAINS_MAX,
  APP_DOCUMENT_POLICY_KEYS,
  readConversationRecordAppDocument,
  readConversationRecordFrame,
} from "@consola/runner-protocol";
import * as Schema from "effect/Schema";

import {
  CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES,
  CONVERSATION_RECORD_CUT_OFF_REASONS,
  CONVERSATION_RECORD_FORMAT,
  CONVERSATION_RECORD_VERSION,
  conversationRecordStream,
  encodeConversationRecord,
  encodeConversationRecordEvent,
  readConversationRecord,
} from "./conversationRecord.ts";
import type { ConversationRecord, ConversationRecordAppDocument } from "./conversationRecord.ts";
import { injectMcpAppCsp, MCP_APP_MAX_HTML_BYTES, readMcpAppCsp } from "./mcpApp.ts";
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

const appDocument: ConversationRecordAppDocument = {
  attachmentId: "thread-sprocket-catalog-portal-html-1",
  sha256: "a".repeat(64),
  bytes: 2048,
  csp: { connectDomains: ["https://api.sprocket.example"] },
};

const written = (
  overrides: { cutOff?: (typeof CONVERSATION_RECORD_CUT_OFF_REASONS)[number] } = {},
) =>
  encodeConversationRecord({
    threadId: THREAD,
    startedAt: time(0),
    events: storedEvents(),
    appDocuments: [appDocument],
    endedAt: time(15),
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

/**
 * A message whose image's source carries an accessibility tree `depth` nodes deep: deeper than
 * Effect's decoder can walk on the stack (`SnapShotAccessibilityNode` is recursive).
 */
const deepMessage = (depth: number) => {
  let node: Record<string, unknown> = { role: "leaf", bounds: null, children: [] };
  for (let level = 0; level < depth; level += 1) {
    node = { role: "group", bounds: null, children: [node] };
  }
  return {
    sequence: 11,
    commandId: null,
    event: {
      id: "event-11",
      type: "message.updated",
      threadId: THREAD,
      occurredAt: time(5),
      payload: {
        createdBy: "user",
        creationSource: "web",
        id: "message-1",
        threadId: THREAD,
        runId: null,
        nodeId: null,
        role: "user",
        text: "Here is the catalog page.",
        attachments: [
          {
            type: "image",
            id: "image-1",
            name: "catalog.png",
            mimeType: "image/png",
            sizeBytes: 10,
            source: {
              kind: "snap-shot",
              capturedAt: time(5),
              appName: "Catalog portal",
              windowTitle: "Catalog portal",
              accessibility: {
                format: "element-tree",
                coordinateSpace: "captured-image",
                imageSize: { width: 10, height: 10 },
                truncated: false,
                root: node,
              },
            },
          },
        ],
        streaming: false,
        createdAt: time(5),
        updatedAt: time(5),
      },
    },
  };
};

describe("an ended session's record", () => {
  it("reads back what was written, after JSON both ways", () => {
    const record = readOk(overJson(written()));
    expect(record).toEqual({
      format: CONVERSATION_RECORD_FORMAT,
      version: CONVERSATION_RECORD_VERSION,
      threadId: THREAD,
      startedAt: time(0),
      events: storedEvents().map((stored) => ({ kind: "event", ...stored })),
      appDocuments: [appDocument],
      endedAt: time(15),
      cutOff: null,
      droppedAppDocuments: [],
    });
    // The JSON a writer hands on is plain JSON: nothing in it changes through a round trip.
    expect(overJson(written())).toEqual(written());
  });

  it("is runner-protocol's frame around the events, each in the wire's JSON", () => {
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
    expect(written().events).toEqual(storedEvents().map(encodeConversationRecordEvent));
    expect(written().events).toEqual(wireEvents());
    // A side that never opens an item reads the same frame, and the events as JSON values.
    const frame = readConversationRecordFrame(overJson(written()));
    expect(frame.ok && frame.value.events).toEqual(wireEvents());
  });

  it.each(CONVERSATION_RECORD_CUT_OFF_REASONS)("reads a record cut off as %s", (cutOff) => {
    expect(readOk(overJson(written({ cutOff }))).cutOff).toBe(cutOff);
  });

  it("reads a record cut off before any event, which replays as nothing", () => {
    const record = readOk(
      overJson(
        encodeConversationRecord({
          threadId: THREAD,
          startedAt: time(0),
          events: [],
          endedAt: time(1),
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
      }),
    );
    expect(record.events.slice(-2)).toEqual([
      { kind: "unknown-event", sequence: 11, eventType: "run.from-a-future-host" },
      { kind: "unknown-event", sequence: 12, eventType: "turn-item.updated" },
    ]);
  });

  it("leaves out a field it does not name, wherever a newer writer added one", () => {
    const record = readOk(
      changed((json) => {
        json.title = "Catalog portal";
        eventAt(json, 1).storedBy = "a newer host";
        (eventAt(json, 1).event.payload as Record<string, unknown>).glow = "bright";
        const documents = json.appDocuments as Array<Record<string, unknown>>;
        (documents[0]!.csp as Record<string, unknown>).workerDomains = [
          "https://worker.sprocket.example",
        ];
      }),
    );
    expect(record).toEqual(readOk(overJson(written())));
  });

  it("leaves out a document it cannot keep, and reads the rest of the record", () => {
    const record = readOk(
      changed((json) => {
        const documents = json.appDocuments as Array<Record<string, unknown>>;
        documents.push(
          { ...appDocument, bytes: 1 },
          { ...appDocument, attachmentId: "html-2", bytes: MCP_APP_MAX_HTML_BYTES * 2 },
          { ...appDocument, attachmentId: "html-3", csp: { connectDomains: ["javascript:x"] } },
        );
      }),
    );
    expect(record.appDocuments).toEqual([appDocument]);
    expect(record.droppedAppDocuments.map(({ index }) => index)).toEqual([1, 2, 3]);
    expect(record.events).toHaveLength(wireEvents().length);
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

  it.each<[string, (record: Record<string, unknown>) => void, string | RegExp]>([
    // The frame's refusals are runner-protocol's, given as it words them.
    [
      "a newer version",
      (json) => (json.version = 2),
      "`version` is not one this reader reads (it reads 1)",
    ],
    ["no end", (json) => delete json.endedAt, "the record has no `endedAt`"],
    ["events that are not a list", (json) => (json.events = {}), "`events` is not a list"],
    // The events' refusals are this package's.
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
        (eventAt(json, 3).event.payload as Record<string, unknown>).providerSessionId = 5;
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
      (json) => (eventAt(json, 3).event.threadId = "thread-sprocket-other"),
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
  ])("refuses %s", (_name, change, reason) => {
    const refusal = reasonFor(changed(change));
    if (typeof reason === "string") expect(refusal).toBe(reason);
    else expect(refusal).toMatch(reason);
  });

  it("refuses an event that nests deeper than a decoder's stack, and does not throw", () => {
    const record = changed((json) => eventsOf(json).push(deepMessage(3_000)));
    expect(() => readConversationRecord(record)).not.toThrow();
    expect(reasonFor(record)).toBe("`events[4]` could not be decoded (it may nest too deeply)");
    // The same message, shallow, reads: what refused it was its depth.
    expect(readOk(changed((json) => eventsOf(json).push(deepMessage(3)))).events).toHaveLength(5);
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
    ];
    for (const reason of reasons) expect(reason).not.toContain(secret);
  });

  it("quotes at most a key's first characters, since a record's keys can be the host's", () => {
    const record = changed((json) => {
      eventsOf(json).push({
        sequence: 11,
        commandId: null,
        event: {
          id: "event-11",
          type: "turn-item.updated",
          threadId: THREAD,
          occurredAt: time(5),
          payload: {
            ...notice("item-question", null, "user_input_request"),
            requestId: "request-1",
            questions: [],
            questionAnswer: {
              requestId: "request-1",
              // A question's id is the host's to choose; its text must be text.
              questionTextById: { ["k".repeat(500)]: 5 },
              answers: {},
              attachmentsByQuestionId: {},
            },
          },
        },
      });
    });
    expect(reasonFor(record)).toBe(
      `\`events[4].event.payload.questionAnswer.questionTextById.${"k".repeat(63)}…\`: Expected string`,
    );
  });

  it("never throws on what it reads", () => {
    const values: unknown[] = [
      undefined,
      0,
      true,
      { format: CONVERSATION_RECORD_FORMAT, version: CONVERSATION_RECORD_VERSION, events: [null] },
      { ...overJson(written()), events: [[], {}, "event"] },
      { ...overJson(written()), appDocuments: null },
      { ...overJson(written()), events: [deepMessage(10_000)] },
    ];
    for (const value of values) {
      expect(() => readConversationRecord(value)).not.toThrow();
      expect(readConversationRecord(value).ok).toBe(false);
    }
  });
});

/** Every list of a policy at its fullest: as many domains as t3 keeps, each as long as it keeps. */
const fullestPolicy = () =>
  Object.fromEntries(
    APP_DOCUMENT_POLICY_KEYS.map((key) => [
      key,
      Array.from({ length: APP_DOCUMENT_POLICY_DOMAINS_MAX }, (_, index) => {
        const head = `https://${key.toLowerCase()}${index}.`;
        return `${head}${"a".repeat(APP_DOCUMENT_POLICY_DOMAIN_MAX - head.length)}`;
      }),
    ]),
  );

describe("the frame's MCP app documents, held to t3's own checks", () => {
  it.each<[string, unknown]>([
    ["one list", { connectDomains: ["https://api.sprocket.example"] }],
    ["a wildcard and a port", { resourceDomains: ["https://*.sprocket.example:8443"] }],
    ["sockets", { connectDomains: ["wss://live.sprocket.example"] }],
    ["every list at its fullest", fullestPolicy()],
    ["a domain t3 drops", { connectDomains: ["https://api.sprocket.example", "ftp://files"] }],
    ["a script URL", { frameDomains: ["javascript:alert(1)"] }],
    ["a path", { baseUriDomains: ["https://sprocket.example/app"] }],
    ["an empty list", { connectDomains: [] }],
    [
      "one domain too many",
      {
        connectDomains: Array.from(
          { length: APP_DOCUMENT_POLICY_DOMAINS_MAX + 1 },
          (_, index) => `https://api${index}.sprocket.example`,
        ),
      },
    ],
    [
      "a domain one character too long",
      { connectDomains: [`https://${"a".repeat(APP_DOCUMENT_POLICY_DOMAIN_MAX)}.example`] },
    ],
    ["a list that is not a list", { connectDomains: "https://api.sprocket.example" }],
    ["a list t3 does not name", { workerDomains: ["https://worker.sprocket.example"] }],
    ["no list at all", {}],
  ])("keeps a policy with %s exactly when t3's reader keeps it whole", (_name, csp) => {
    const read = readConversationRecordAppDocument({ ...appDocument, csp });
    const kept = readMcpAppCsp(csp);
    // t3's reader keeps a policy whole when it drops none of the lists t3 names, nor a domain.
    const whole = APP_DOCUMENT_POLICY_KEYS.every((key) => {
      const given = (csp as Record<string, unknown>)[key];
      return given === undefined || JSON.stringify(kept?.[key]) === JSON.stringify(given);
    });
    expect(read.ok).toBe(whole);
    if (read.ok) expect(read.value.csp).toEqual(kept);
  });

  it("holds the largest document t3 can save under the frame's cap", () => {
    // t3 caps the tool's document, then saves it with the policy written in (`McpAppSnapshot`).
    const largest = injectMcpAppCsp(
      "x".repeat(MCP_APP_MAX_HTML_BYTES),
      readMcpAppCsp(fullestPolicy()),
    );
    const bytes = new TextEncoder().encode(largest).byteLength;
    expect(bytes).toBeGreaterThan(MCP_APP_MAX_HTML_BYTES);
    expect(bytes).toBeLessThanOrEqual(CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES);
    expect(
      readConversationRecordAppDocument({ ...appDocument, bytes, csp: fullestPolicy() }).ok,
    ).toBe(true);
  });
});
