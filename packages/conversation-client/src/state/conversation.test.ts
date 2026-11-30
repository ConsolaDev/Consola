/**
 * A conversation opened from its stored record alone, read through a source the test plays the
 * record route with (`ConversationRecordAnswer`), on Effect's test clock: the reads while the
 * record is not sealed, the stop past the grace, every way a record shows when it cannot be
 * shown whole, and the refusal of a command. The switch from a live host is `../conversation.test.ts`'s.
 */
import { EnvironmentId, ThreadId } from '@consola/conversation';
import {
  CONVERSATION_RECORD_CUT_OFF_REASONS,
  CONVERSATION_RECORD_FORMAT,
  CONVERSATION_RECORD_VERSION,
  readConversationRecord,
} from '@consola/conversation/conversationRecord';
import { describe, expect, it } from '@effect/vitest';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as TestClock from 'effect/testing/TestClock';

import { AVAILABLE_CONNECTION_STATE, HostConnectionTarget } from '../connection/model.ts';
import type { PreparedConnection } from '../connection/model.ts';
import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import { errorDisplayMessage } from '../errors/translatable.ts';
import type { RpcSession } from '../rpc/session.ts';
import {
  ConversationRecordReadError,
  foldConversationRecord,
  openLiveConversation,
  openStoredConversation,
  RECORD_READ_GRACE,
  RECORD_READ_INTERVAL,
  RECORD_READ_TIMEOUT,
  withSealedRecord,
} from './conversation.ts';
import type { Conversation, ConversationRecordAnswer, ConversationState } from './conversation.ts';
import { initialThreadStreamState } from './threadStream.ts';

const THREAD = 'thread-sprocket-catalog-portal';
const threadId = ThreadId.make(THREAD);
const time = (minute: number) => `2026-11-28T10:${String(minute).padStart(2, '0')}:00.000Z`;

const thread = (title: string, minute: number) => ({
  createdBy: 'user',
  creationSource: 'web',
  id: THREAD,
  projectId: 'project-catalog-portal',
  title,
  providerInstanceId: 'claude',
  modelSelection: { instanceId: 'claude', model: 'claude-sonnet-4-5' },
  runtimeMode: 'full-access',
  interactionMode: 'default',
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

/** A short thread's stored events, as a record holds them: created, a notice, renamed. */
const events = () => [
  {
    sequence: 2,
    commandId: 'command:thread-create',
    event: {
      id: 'event-2',
      type: 'thread.created',
      threadId: THREAD,
      occurredAt: time(0),
      payload: thread('Catalog portal', 0),
    },
  },
  {
    sequence: 5,
    commandId: null,
    event: {
      id: 'event-5',
      type: 'turn-item.updated',
      threadId: THREAD,
      occurredAt: time(2),
      payload: {
        id: 'item-notice',
        type: 'system_notice',
        threadId: THREAD,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: 'completed',
        title: null,
        startedAt: null,
        completedAt: null,
        updatedAt: time(2),
        message: 'The catalog portal builds.',
      },
    },
  },
  {
    sequence: 6,
    commandId: 'command:thread-rename',
    event: {
      id: 'event-6',
      type: 'thread.metadata-updated',
      threadId: THREAD,
      occurredAt: time(3),
      payload: thread('Catalog portal search', 3),
    },
  },
];

const appDocument = {
  attachmentId: 'thread-sprocket-catalog-portal-html-1',
  sha256: 'a'.repeat(64),
  bytes: 2048,
  csp: { connectDomains: ['https://api.sprocket.example'] },
};

/** A record as cloud-api's route hands it over: its sealer's JSON, parsed. */
const record = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  format: CONVERSATION_RECORD_FORMAT,
  version: CONVERSATION_RECORD_VERSION,
  threadId: THREAD,
  startedAt: time(0),
  events: events(),
  appDocuments: [appDocument],
  endedAt: time(15),
  cutOff: null,
  ...overrides,
});

const sealed = (
  value: unknown = record(),
  extra: Partial<Extract<ConversationRecordAnswer, { state: 'sealed' }>> = {},
): ConversationRecordAnswer => ({
  state: 'sealed',
  sealedBy: 'runner',
  refusal: null,
  record: value,
  droppedAppDocuments: [],
  ...extra,
});

/**
 * The route, played: each read answers the next of `answers` (the last one again once they run
 * out), or fails when it is an error. Counts the reads.
 */
const playedRoute = Effect.fnUntraced(function* (
  answers: ReadonlyArray<ConversationRecordAnswer | ConversationRecordReadError>,
) {
  const reads = yield* Ref.make(0);
  const read = Effect.gen(function* () {
    const count = yield* Ref.getAndUpdate(reads, (n) => n + 1);
    const answer = answers[Math.min(count, answers.length - 1)];
    if (answer === undefined) throw new Error('no answer to play');
    return Schema.is(ConversationRecordReadError)(answer) ? yield* answer : answer;
  });
  return { source: { read }, reads: Ref.get(reads) };
});

const stateWhere = (conversation: Conversation, holds: (state: ConversationState) => boolean) =>
  SubscriptionRef.changes(conversation.state).pipe(
    Stream.filter(holds),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const projectionOf = (value: unknown) => {
  const read = readConversationRecord(value);
  if (!read.ok) throw new Error(read.reason);
  return foldConversationRecord(read.value).projection;
};

/** The session ended at the test clock's start, so its grace runs from now. */
const endedNow = DateTime.makeUnsafe(0);

describe('switching from what was seen live to the sealed record', () => {
  const readRecord = (value: unknown) => {
    const read = readConversationRecord(value);
    if (!read.ok) throw new Error(read.reason);
    return read.value;
  };
  const sealedState = {
    kind: 'sealed',
    sealedBy: 'runner',
    refusal: null,
    cutOff: null,
    startedAt: time(0),
    endedAt: time(15),
    appDocuments: [],
    droppedAppDocuments: [],
  } as const;
  /** A conversation that saw `seen` of the thread live, then ended. */
  const endedHaving = (seen: ReturnType<typeof foldConversationRecord>): ConversationState => ({
    threadId,
    phase: 'ended',
    thread: null,
    error: null,
    record: { kind: 'waiting', answer: 'copying', error: null },
    projectionFrom: seen.projection === null ? null : 'host',
    stream: seen,
  });
  const whole = foldConversationRecord(readRecord(record()));
  const firstTwo = foldConversationRecord(
    readRecord(record({ events: events().slice(0, 2), cutOff: 'copy-fell-behind' })),
  );

  it('takes a record that holds what was seen, and the projection is the same', () => {
    const next = withSealedRecord(endedHaving(whole), whole, sealedState);
    expect(next).toMatchObject({ phase: 'stored', projectionFrom: 'record', record: sealedState });
    expect(next.stream.projection).toEqual(whole.projection);
  });

  it('takes a record that holds more than was seen (the page missed the end)', () => {
    const next = withSealedRecord(endedHaving(firstTwo), whole, sealedState);
    expect(next.projectionFrom).toBe('record');
    expect(next.stream.sequence).toBe(6);
  });

  it('keeps what was seen when a cut-off record holds less, and says it was cut off', () => {
    const cutOff = { ...sealedState, cutOff: 'copy-fell-behind' } as const;
    const next = withSealedRecord(endedHaving(whole), firstTwo, cutOff);
    expect(next).toMatchObject({ phase: 'stored', projectionFrom: 'host', record: cutOff });
    expect(next.stream).toBe(whole);
  });

  it('takes the record when nothing was seen', () => {
    const next = withSealedRecord(endedHaving(initialThreadStreamState), firstTwo, sealedState);
    expect(next.projectionFrom).toBe('record');
    expect(next.stream).toBe(firstTwo);
  });
});

/**
 * A supervisor that never connects, so a live conversation stays live with no host, and that
 * counts what asks it to let its host go.
 */
const idleSupervisor = Effect.fnUntraced(function* () {
  const disconnects = yield* Ref.make(0);
  const service = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new HostConnectionTarget({
      environmentId: EnvironmentId.make(THREAD),
      label: "Sprocket's host",
    }),
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: yield* SubscriptionRef.make(Option.none<RpcSession>()),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Ref.update(disconnects, (count) => count + 1),
    retryNow: Effect.void,
  });
  return { service, disconnects: Ref.get(disconnects) };
});

describe('a live conversation once its session ends', () => {
  it.effect(
    'takes commands until the app says the session ended, lets its host go, and reads for the grace from then',
    () =>
      Effect.gen(function* () {
        // The client's clock is wherever it is: the grace counts from the app's word, on it.
        yield* TestClock.adjust('1 hour');
        const route = yield* playedRoute([{ state: 'copying' }]);
        const supervisor = yield* idleSupervisor();
        yield* Effect.gen(function* () {
          const conversation = yield* openLiveConversation(threadId, { source: route.source });
          const live = yield* SubscriptionRef.get(conversation.state);
          expect(live).toMatchObject({
            phase: 'live',
            thread: 'loading',
            record: { kind: 'not-read' },
          });

          // While live, a command runs on the session's supervisor.
          const label = yield* conversation.command(
            Effect.map(
              Effect.service(EnvironmentSupervisor.EnvironmentSupervisor),
              (service) => service.target.label,
            ),
          );
          expect(label).toBe("Sprocket's host");
          // And nothing reads the record.
          yield* TestClock.adjust(RECORD_READ_GRACE);
          expect(yield* route.reads).toBe(0);

          yield* conversation.ended;
          yield* conversation.ended;
          expect(yield* supervisor.disconnects).toBe(1);
          const ended = yield* SubscriptionRef.get(conversation.state);
          expect(ended).toMatchObject({ phase: 'ended', thread: null });
          const refused = yield* conversation.command(Effect.void).pipe(Effect.flip);
          expect(refused._tag).toBe('ConversationEndedError');

          yield* TestClock.adjust(RECORD_READ_GRACE);
          const neverKept = yield* stateWhere(
            conversation,
            (state) => state.record.kind === 'never-kept',
          );
          expect(neverKept.record).toEqual({ kind: 'never-kept', answer: 'copying' });
          expect(yield* route.reads).toBe(
            1 + Duration.toMillis(RECORD_READ_GRACE) / Duration.toMillis(RECORD_READ_INTERVAL),
          );
          expect(yield* supervisor.disconnects).toBe(1);
        }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor.service),
        );
      }),
  );
});

describe('a conversation read from its stored record', () => {
  it.effect(
    'draws an ended session from its sealed record, with no host, and takes no command',
    () =>
      Effect.gen(function* () {
        const route = yield* playedRoute([sealed()]);
        const conversation = yield* openStoredConversation(threadId, {
          source: route.source,
          endedAt: endedNow,
        });
        const stored = yield* stateWhere(conversation, (state) => state.phase === 'stored');

        expect(stored.projectionFrom).toBe('record');
        expect(stored.thread).toBeNull();
        expect(stored.stream.sequence).toBe(6);
        expect(stored.stream.projection).toEqual(projectionOf(record()));
        expect(stored.stream.projection?.thread.title).toBe('Catalog portal search');
        expect(stored.stream.projection?.turnItems.map((item) => item.id)).toEqual(['item-notice']);
        expect(stored.record).toEqual({
          kind: 'sealed',
          sealedBy: 'runner',
          refusal: null,
          cutOff: null,
          startedAt: time(0),
          endedAt: time(15),
          appDocuments: [appDocument],
          droppedAppDocuments: [],
        });

        // A sealed record never changes: it is read once.
        yield* TestClock.adjust(RECORD_READ_GRACE);
        expect(yield* route.reads).toBe(1);

        // Sending is refused in words, and nothing runs.
        const ran = yield* Ref.make(false);
        const refused = yield* conversation.command(Ref.set(ran, true)).pipe(Effect.flip);
        expect(refused._tag).toBe('ConversationEndedError');
        expect(refused.threadId).toBe(THREAD);
        expect(errorDisplayMessage(refused)).toBe(
          'This session has ended: its conversation can be read, but it takes no more messages.',
        );
        expect(yield* Ref.get(ran)).toBe(false);
      }),
  );

  it.effect('reads a record not sealed yet again, until it is sealed', () =>
    Effect.gen(function* () {
      const route = yield* playedRoute([{ state: 'none' }, { state: 'copying' }, sealed()]);
      const conversation = yield* openStoredConversation(threadId, {
        source: route.source,
        endedAt: endedNow,
      });
      const none = yield* stateWhere(
        conversation,
        (state) => state.record.kind === 'waiting' && state.record.answer === 'none',
      );
      // Not sealed yet is not an empty conversation: there is no projection, and it says why.
      expect(none.stream.projection).toBeNull();
      expect(none.phase).toBe('ended');

      yield* TestClock.adjust(RECORD_READ_INTERVAL);
      const copying = yield* stateWhere(
        conversation,
        (state) => state.record.kind === 'waiting' && state.record.answer === 'copying',
      );
      expect(copying.record).toEqual({ kind: 'waiting', answer: 'copying', error: null });

      yield* TestClock.adjust(RECORD_READ_INTERVAL);
      const stored = yield* stateWhere(conversation, (state) => state.phase === 'stored');
      expect(stored.stream.projection).toEqual(projectionOf(record()));
      expect(yield* route.reads).toBe(3);
    }),
  );

  it.effect('stops reading past the grace, and says the record was never kept', () =>
    Effect.gen(function* () {
      const route = yield* playedRoute([{ state: 'copying' }]);
      const conversation = yield* openStoredConversation(threadId, {
        source: route.source,
        endedAt: endedNow,
      });
      yield* TestClock.adjust(RECORD_READ_GRACE);
      const neverKept = yield* stateWhere(
        conversation,
        (state) => state.record.kind === 'never-kept',
      );
      expect(neverKept.record).toEqual({ kind: 'never-kept', answer: 'copying' });
      expect(neverKept.stream.projection).toBeNull();
      const reads = yield* route.reads;
      // One read at the end, then one every interval through the grace.
      expect(reads).toBe(
        1 + Duration.toMillis(RECORD_READ_GRACE) / Duration.toMillis(RECORD_READ_INTERVAL),
      );

      // The reads have stopped,
      yield* TestClock.adjust(RECORD_READ_GRACE);
      expect(yield* route.reads).toBe(reads);
      // until a person asks again.
      yield* conversation.readRecordNow;
      while ((yield* route.reads) === reads) yield* Effect.yieldNow;
      expect(yield* route.reads).toBe(reads + 1);
      expect((yield* SubscriptionRef.get(conversation.state)).record.kind).toBe('never-kept');
    }),
  );

  it.effect('opened long after its end, a record that was never kept says so at once', () =>
    Effect.gen(function* () {
      const route = yield* playedRoute([{ state: 'none' }]);
      yield* TestClock.adjust('1 hour');
      const conversation = yield* openStoredConversation(threadId, {
        source: route.source,
        endedAt: endedNow,
      });
      const neverKept = yield* stateWhere(
        conversation,
        (state) => state.record.kind === 'never-kept',
      );
      expect(neverKept.record).toEqual({ kind: 'never-kept', answer: 'none' });
      yield* TestClock.adjust(RECORD_READ_GRACE);
      expect(yield* route.reads).toBe(1);
    }),
  );

  it.effect(
    "a server end ahead of the client's clock never stretches the reads past the grace",
    () =>
      Effect.gen(function* () {
        const route = yield* playedRoute([{ state: 'copying' }]);
        // The browser's clock is an hour behind the server's, which wrote the end just now.
        const conversation = yield* openStoredConversation(threadId, {
          source: route.source,
          endedAt: DateTime.makeUnsafe(Duration.toMillis('1 hour')),
        });
        yield* TestClock.adjust(RECORD_READ_GRACE);
        const neverKept = yield* stateWhere(
          conversation,
          (state) => state.record.kind === 'never-kept',
        );
        expect(neverKept.record).toEqual({ kind: 'never-kept', answer: 'copying' });
        const reads = yield* route.reads;
        expect(reads).toBe(
          1 + Duration.toMillis(RECORD_READ_GRACE) / Duration.toMillis(RECORD_READ_INTERVAL),
        );
        yield* TestClock.adjust('1 hour');
        expect(yield* route.reads).toBe(reads);
      }),
  );

  it.effect(
    'a read that stalls fails at its timeout, and a Retry asked meanwhile reads at once',
    () =>
      Effect.gen(function* () {
        const reads = yield* Ref.make(0);
        const conversation = yield* openStoredConversation(threadId, {
          source: {
            read: Ref.update(reads, (count) => count + 1).pipe(Effect.andThen(Effect.never)),
          },
          endedAt: endedNow,
        });
        while ((yield* Ref.get(reads)) === 0) yield* Effect.yieldNow;
        yield* conversation.readRecordNow;
        yield* TestClock.adjust(RECORD_READ_TIMEOUT);
        const failed = yield* stateWhere(
          conversation,
          (state) => state.record.kind === 'waiting' && state.record.error !== null,
        );
        expect(failed.record).toEqual({
          kind: 'waiting',
          answer: null,
          error: "The conversation's record did not come within 30 seconds.",
        });
        // The Retry was not held behind the stalled read: it reads now, not an interval later.
        while ((yield* Ref.get(reads)) === 1) yield* Effect.yieldNow;
        expect(yield* Ref.get(reads)).toBe(2);

        // Stalled reads end too: past the grace the reads stop, saying why.
        yield* TestClock.adjust(RECORD_READ_GRACE);
        yield* TestClock.adjust(RECORD_READ_TIMEOUT);
        const unavailable = yield* stateWhere(
          conversation,
          (state) => state.record.kind === 'unavailable',
        );
        expect(unavailable.record).toEqual({
          kind: 'unavailable',
          error: "The conversation's record did not come within 30 seconds.",
        });
      }),
  );

  it.effect('a read that fails says why, is tried again through the grace, then stops', () =>
    Effect.gen(function* () {
      const unreachable = new ConversationRecordReadError({
        message: 'Consola could not be reached.',
      });
      const route = yield* playedRoute([{ state: 'copying' }, unreachable]);
      const conversation = yield* openStoredConversation(threadId, {
        source: route.source,
        endedAt: endedNow,
      });
      yield* TestClock.adjust(RECORD_READ_INTERVAL);
      const failed = yield* stateWhere(
        conversation,
        (state) => state.record.kind === 'waiting' && state.record.error !== null,
      );
      // The last answer stays beside the failure.
      expect(failed.record).toEqual({
        kind: 'waiting',
        answer: 'copying',
        error: 'Consola could not be reached.',
      });

      yield* TestClock.adjust(RECORD_READ_GRACE);
      const unavailable = yield* stateWhere(
        conversation,
        (state) => state.record.kind === 'unavailable',
      );
      expect(unavailable.record).toEqual({
        kind: 'unavailable',
        error: 'Consola could not be reached.',
      });
    }),
  );

  it.effect('a read that dies is not shown in its own words', () =>
    Effect.gen(function* () {
      const conversation = yield* openStoredConversation(threadId, {
        source: { read: Effect.die(new Error('secret-token-in-a-stack')) },
        endedAt: endedNow,
      });
      const failed = yield* stateWhere(
        conversation,
        (state) => state.record.kind === 'waiting' && state.record.error !== null,
      );
      expect(failed.record).toEqual({
        kind: 'waiting',
        answer: null,
        error: "The conversation's record could not be read.",
      });
    }),
  );

  describe('a record that cannot be read whole shows as such', () => {
    /** The state once the one answer `answer` settles the record. */
    const settled = Effect.fn('settled')(function* (answer: ConversationRecordAnswer) {
      const route = yield* playedRoute([answer]);
      const conversation = yield* openStoredConversation(threadId, {
        source: route.source,
        endedAt: endedNow,
      });
      return yield* stateWhere(conversation, (state) => state.record.kind !== 'waiting');
    });

    it.effect('Consola could not put it together', () =>
      Effect.gen(function* () {
        const state = yield* settled({
          state: 'unreadable',
          reason: '`part.events` is not a list',
        });
        expect(state.record).toEqual({
          kind: 'unreadable',
          by: 'consola',
          reason: '`part.events` is not a list',
        });
        expect(state.phase).toBe('ended');
        expect(state.stream.projection).toBeNull();
      }),
    );

    it.effect('its reader refuses it, naming the field', () =>
      Effect.gen(function* () {
        const broken = record();
        (broken.events as Array<Record<string, unknown>>)[1] = { sequence: 5, commandId: null };
        const state = yield* settled(sealed(broken));
        expect(state.record).toEqual({
          kind: 'unreadable',
          by: 'reader',
          reason: '`events[1]` has no `event`',
        });
        expect(state.stream.projection).toBeNull();
      }),
    );

    it.effect("it is another conversation's", () =>
      Effect.gen(function* () {
        const other = record({ threadId: 'thread-sprocket-other' });
        for (const stored of other.events as Array<{ event: { threadId: string } }>) {
          stored.event.threadId = 'thread-sprocket-other';
        }
        const state = yield* settled(sealed(other));
        expect(state.record).toMatchObject({ kind: 'unreadable', by: 'reader' });
        expect(state.stream.projection).toBeNull();
      }),
    );

    it.effect('each reason a record is cut off, with what it holds', () =>
      Effect.gen(function* () {
        for (const cutOff of CONVERSATION_RECORD_CUT_OFF_REASONS) {
          const state = yield* settled(
            sealed(record({ cutOff }), {
              sealedBy: 'consola',
              refusal: cutOff === 'too-large' ? 'the record would pass its size cap' : null,
            }),
          );
          expect(state.phase).toBe('stored');
          expect(state.record).toMatchObject({ kind: 'sealed', cutOff, sealedBy: 'consola' });
          expect(state.stream.projection).toEqual(projectionOf(record({ cutOff })));
        }
      }),
    );

    it.effect('cut off before any event: sealed, with nothing to draw', () =>
      Effect.gen(function* () {
        const state = yield* settled(sealed(record({ events: [], cutOff: 'unfinished' })));
        expect(state.phase).toBe('stored');
        expect(state.record).toMatchObject({ kind: 'sealed', cutOff: 'unfinished' });
        expect(state.projectionFrom).toBeNull();
        expect(state.stream.projection).toBeNull();
      }),
    );

    it.effect('the app documents its sealer and its reader left out', () =>
      Effect.gen(function* () {
        const kept = record({
          appDocuments: [appDocument, { ...appDocument, attachmentId: 'html-2', sha256: 'nope' }],
        });
        const state = yield* settled(
          sealed(kept, {
            droppedAppDocuments: [{ index: 3, reason: '`csp.connectDomains[0]` is not an origin' }],
          }),
        );
        expect(state.record).toMatchObject({ kind: 'sealed', appDocuments: [appDocument] });
        expect(state.record.kind === 'sealed' && state.record.droppedAppDocuments).toEqual([
          { by: 'sealer', index: 3, reason: '`csp.connectDomains[0]` is not an origin' },
          { by: 'reader', index: 1, reason: expect.stringContaining('sha256') },
        ]);
        // The rest reads: the tool shows as a plain row.
        expect(state.stream.projection).not.toBeNull();
      }),
    );
  });
});
