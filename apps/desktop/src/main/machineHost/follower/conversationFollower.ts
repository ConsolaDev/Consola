import { EnvironmentId, MessageId, ThreadId } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import {
  latestExecutedRun,
  usageLimitBlockedRun,
} from '@consola/conversation/orchestrationV2ThreadError';
import { createOrchestrationV2TurnItemVisibility } from '@consola/conversation/orchestrationV2Timeline';
import {
  ConnectionTransientError,
  Connectivity,
  EnvironmentSupervisor,
  HostConnectionTarget,
  MessagePortConnection,
  Wakeups,
} from '@consola/conversation-client/connection';
import type {
  ConnectionAttemptError,
  HostPort,
  PortProvider,
} from '@consola/conversation-client/connection';
import { startThreadTurn } from '@consola/conversation-client/operations';
import { followThread } from '@consola/conversation-client/state/thread';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import type {
  ConversationFacts,
  ConversationFollower,
  ConversationFollowerModule,
  ConversationStop,
  FollowConversationOptions,
} from '../followerContract';

/**
 * Main's headless follower of one conversation on the machine host (42.38, CON-206).
 *
 * `@consola/conversation-client` as a window runs it, with no view: the supervisor over
 * `MessagePortConnection`, on ports main relays to the session's socket, and the thread followed
 * from its last sequence (`followThread`). Each change of the thread's projection is read down to
 * the few facts main derives attention, usage limits and names from (`conversationFacts`), so the
 * thread's own state stands where a terminal's screen and its CLI's hooks stand for a terminal.
 *
 * Bundled on its own (`scripts/bundle-follower.mjs`), since main's CommonJS cannot load the
 * client's TypeScript source; `followerContract.ts` is the seam. It sends the host nothing of its
 * own: no answer, no stop. Only the person answers a conversation. The one command it carries is
 * a conductor's prompt (`send`), queued behind whatever runs.
 */

/** How the client names the host in its sentences. */
const HOST_LABEL = 'This conversation';
/** How long a prompt main sends may take to reach the host. */
const SEND_TIMEOUT = Duration.seconds(30);

/** A run under way, as the composer counts one (`@consola/conversation-ui`'s `composerFacts`). */
const ACTIVE_RUN: ReadonlySet<string> = new Set(['preparing', 'starting', 'running', 'waiting']);
/** A request item that still waits for its answer. */
const WAITING_ITEM: ReadonlySet<string> = new Set(['pending', 'waiting', 'running']);
/** Where a message the person sends from a composer comes from. */
const PERSON_SOURCES: ReadonlySet<string> = new Set(['web', 'mobile']);

const epochMs = (at: DateTime.Utc | null, fallback: DateTime.Utc): number =>
  DateTime.toEpochMillis(at ?? fallback);

/**
 * Whether the thread waits on the person: an approval or a question the composer would show,
 * still pending, that someone can still answer. Read as the composer reads it, over the items the
 * timeline shows, one request once.
 */
function waitsOnPerson(projection: OrchestrationV2ThreadProjection): boolean {
  const items = projection.visibleTurnItems.map((row) => row.item);
  const visible = createOrchestrationV2TurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items,
  });
  const requests = new Map(projection.runtimeRequests.map((request) => [request.id, request]));
  for (const item of items) {
    if (item.type !== 'approval_request' && item.type !== 'user_input_request') continue;
    if (!WAITING_ITEM.has(item.status) || !visible(item)) continue;
    if (item.type === 'user_input_request' && item.questionAnswer !== undefined) continue;
    const request = requests.get(item.requestId);
    // A request the projection does not list yet is the provider's live one.
    if (request === undefined) return true;
    if (request.status !== 'pending') continue;
    // One the provider can no longer take an answer for waits on nobody.
    if (request.responseCapability.type !== 'not_resumable') return true;
  }
  return false;
}

/** The text of the thread's first message: its first run's. */
function firstMessageOf(projection: OrchestrationV2ThreadProjection): string | null {
  let first: OrchestrationV2ThreadProjection['runs'][number] | undefined;
  for (const run of projection.runs) {
    if (first === undefined || run.ordinal < first.ordinal) first = run;
  }
  if (first === undefined) return null;
  const message = projection.messages.find((candidate) => candidate.id === first.userMessageId);
  return message?.role === 'user' && message.text.trim() !== '' ? message.text : null;
}

/**
 * The title the host generated, once it has: not the seed it holds meanwhile, nor a rename. A
 * generated title is the one thing that sets `titleRenamed` to false (t3's orchestrator, as a
 * title generation completes with a title); a rename sets it true, and a thread never titled has
 * none. A regeneration someone asked for also says `renamed` in its outcome.
 */
function generatedTitleOf(projection: OrchestrationV2ThreadProjection): string | null {
  const { thread } = projection;
  if (thread.titleRenamed === true || (thread.titleRegeneration ?? null) !== null) return null;
  return thread.titleRenamed === false || thread.lastTitleRegeneration?.status === 'renamed'
    ? thread.title
    : null;
}

/** The person's acts in the thread: messages they sent from a composer, and requests answered. */
function personActionsOf(projection: OrchestrationV2ThreadProjection): number {
  let acts = 0;
  for (const message of projection.messages) {
    if (
      message.role === 'user' &&
      message.createdBy === 'user' &&
      PERSON_SOURCES.has(message.creationSource) &&
      message.context?.app === undefined &&
      message.notification === undefined
    ) {
      acts += 1;
    }
  }
  for (const request of projection.runtimeRequests) {
    if (request.status === 'resolved') acts += 1;
  }
  return acts;
}

/** The facts main reads of a thread's projection. Pure. */
export function conversationFacts(projection: OrchestrationV2ThreadProjection): ConversationFacts {
  // The thread's own instance's latest session, as t3's runtime summary reads its error.
  let sessionError: string | null = null;
  for (const session of projection.providerSessions) {
    if (session.providerInstanceId === projection.thread.providerInstanceId) {
      sessionError = session.lastError;
    }
  }
  const limited = usageLimitBlockedRun(projection.runs, projection.turnItems, sessionError);
  const latest = latestExecutedRun(projection.runs);
  const stopOf = (run: NonNullable<typeof latest>): ConversationStop => ({
    runId: run.id,
    at: epochMs(run.completedAt, projection.updatedAt),
  });
  return {
    status: waitsOnPerson(projection)
      ? 'needs-attention'
      : projection.runs.some((run) => ACTIVE_RUN.has(run.status))
        ? 'working'
        : 'ready',
    limitStop: limited === null ? null : stopOf(limited),
    failure: limited === null && latest?.status === 'failed' ? stopOf(latest) : null,
    firstMessage: firstMessageOf(projection),
    generatedTitle: generatedTitleOf(projection),
    personActions: personActionsOf(projection),
    hasRuns: projection.runs.length > 0,
  };
}

/** Whether two readings say the same. */
export function sameFacts(a: ConversationFacts, b: ConversationFacts): boolean {
  const sameStop = (x: ConversationStop | null, y: ConversationStop | null) =>
    x === y || (x !== null && y !== null && x.runId === y.runId && x.at === y.at);
  return (
    a.status === b.status &&
    sameStop(a.limitStop, b.limitStop) &&
    sameStop(a.failure, b.failure) &&
    a.firstMessage === b.firstMessage &&
    a.generatedTitle === b.generatedTitle &&
    a.personActions === b.personActions &&
    a.hasRuns === b.hasRuns
  );
}

/**
 * Follows the session's thread until `close`: one port per attempt from `openPort`, a failure of
 * which is tried again with backoff, and each change of the facts to `onFacts`.
 */
export function followConversation(options: FollowConversationOptions): ConversationFollower {
  const port: PortProvider = Effect.callback<HostPort, ConnectionAttemptError>((resume) => {
    const asking = new AbortController();
    options.openPort(asking.signal).then(
      (opened) => {
        if (asking.signal.aborted) {
          (opened as { close?: () => void } | null)?.close?.();
          return;
        }
        resume(Effect.succeed(opened as HostPort));
      },
      (error: unknown) => {
        if (asking.signal.aborted) return;
        resume(
          Effect.fail(
            new ConnectionTransientError({
              reason: 'remote-unavailable',
              detail: error instanceof Error ? error.message : 'No port to the conversation.',
            }),
          ),
        );
      },
    );
    return Effect.sync(() => asking.abort());
  });

  const runtime = ManagedRuntime.make(
    EnvironmentSupervisor.layer(
      new HostConnectionTarget({
        environmentId: EnvironmentId.make(options.hostSessionId),
        label: HOST_LABEL,
        local: true,
      }),
    ).pipe(
      Layer.provide(MessagePortConnection.layer({ port })),
      Layer.provide(Layer.mergeAll(Connectivity.layerUnknown, Wakeups.layerNone)),
      Layer.provideMerge(SecureRandom.layerWebCrypto),
    ),
  );

  let closed = false;
  let last: ConversationFacts | null = null;
  runtime.runFork(
    Effect.gen(function* () {
      const thread = yield* followThread(ThreadId.make(options.hostSessionId));
      yield* thread.projections.pipe(
        Stream.runForEach((projection) =>
          Effect.sync(() => {
            if (closed) return;
            const facts = conversationFacts(projection);
            if (last !== null && sameFacts(last, facts)) return;
            last = facts;
            options.onFacts(facts);
          }),
        ),
      );
    }).pipe(
      Effect.scoped,
      Effect.catchCause((cause) =>
        Effect.sync(() => options.log?.(`Stopped following a conversation: ${String(cause)}`)),
      ),
    ),
  );

  return {
    async send(text) {
      if (closed) throw new Error('The conversation is no longer followed.');
      // A first message seeds the thread's title, as the composer's does.
      const first = last === null || !last.hasRuns;
      await runtime.runPromise(
        startThreadTurn({
          threadId: ThreadId.make(options.hostSessionId),
          message: {
            messageId: MessageId.make(globalThis.crypto.randomUUID()),
            role: 'user',
            text,
            attachments: [],
          },
          creationSource: 'mcp',
          dispatchMode: 'queue',
          ...(first ? { titleSeed: text } : {}),
        }).pipe(
          Effect.timeoutOrElse({
            duration: SEND_TIMEOUT,
            orElse: () => Effect.fail(new Error('The conversation did not take the message.')),
          }),
        ),
      );
    },
    close() {
      if (closed) return;
      closed = true;
      void runtime.dispose();
    },
  };
}

/** What the bundle exports, held to the contract main loads it by. */
export const followerModule = {
  followConversation,
} satisfies ConversationFollowerModule;
