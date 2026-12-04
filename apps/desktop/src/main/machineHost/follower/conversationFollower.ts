import { CommandId, EnvironmentId, MessageId, RunId, ThreadId } from '@consola/conversation';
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
import { followSideChats } from '@consola/conversation-client/state/side-chats';
import { followThread } from '@consola/conversation-client/state/thread';
import { backgroundWorkHoldsTurn } from '@consola/conversation-client/state/thread-execution';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import { isPersonMessage, retainForFacts, WAITING_ITEM } from './retainForFacts';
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
 * own: no answer, no stop. Only the person answers a conversation. It carries two commands: a
 * conductor's prompt (`send`), queued behind whatever runs, and the person's resume of a run a
 * usage limit stopped, once the limit reset (`resumeAfterLimit`).
 */

/** How the client names the host in its sentences. */
const HOST_LABEL = 'This conversation';
/** How long a prompt main sends may take to reach the host. */
const SEND_TIMEOUT = Duration.seconds(30);

/** A run under way, as the composer counts one (`@consola/conversation-ui`'s `composerFacts`). */
const ACTIVE_RUN: ReadonlySet<string> = new Set(['preparing', 'starting', 'running', 'waiting']);

const epochMs = (at: DateTime.Utc | null, fallback: DateTime.Utc): number =>
  DateTime.toEpochMillis(at ?? fallback);

/**
 * When the newest question the thread waits on was asked (epoch ms), or null when it waits on
 * none: an approval or a question the composer would show, still pending, that someone can still
 * answer. Read as the composer reads it, over the items the timeline shows, one request once.
 */
function askedAtOf(projection: OrchestrationV2ThreadProjection): number | null {
  const items = projection.visibleTurnItems.map((row) => row.item);
  const visible = createOrchestrationV2TurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items,
  });
  const requests = new Map(projection.runtimeRequests.map((request) => [request.id, request]));
  let asked: number | null = null;
  for (const item of items) {
    if (item.type !== 'approval_request' && item.type !== 'user_input_request') continue;
    if (!WAITING_ITEM.has(item.status) || !visible(item)) continue;
    if (item.type === 'user_input_request' && item.questionAnswer !== undefined) continue;
    const request = requests.get(item.requestId);
    // A request the projection does not list yet is the provider's live one.
    if (request !== undefined && request.status !== 'pending') continue;
    // One the provider can no longer take an answer for waits on nobody.
    if (request !== undefined && request.responseCapability.type === 'not_resumable') continue;
    const at = epochMs(request?.createdAt ?? item.startedAt ?? null, item.updatedAt);
    asked = asked === null ? at : Math.max(asked, at);
  }
  return asked;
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

/**
 * When the person last acted in the thread (epoch ms): a message they sent from a composer, or a
 * request answered. A time rather than a count, so it reads the same of the little the follower
 * keeps (`retainForFacts`) as of the whole thread.
 */
function lastPersonActAtOf(projection: OrchestrationV2ThreadProjection): number | null {
  let last: number | null = null;
  const saw = (at: number) => {
    last = last === null ? at : Math.max(last, at);
  };
  for (const message of projection.messages) {
    if (isPersonMessage(message)) saw(DateTime.toEpochMillis(message.createdAt));
  }
  for (const request of projection.runtimeRequests) {
    if (request.status === 'resolved' && request.resolvedAt !== null) {
      saw(DateTime.toEpochMillis(request.resolvedAt));
    }
  }
  return last;
}

/**
 * How long a subagent's result that came after its run ended holds the turn open for the agent's
 * wake turn on it. The agent takes that turn on its own within moments; one that never comes (its
 * provider session gone) leaves the conversation ready once this has passed.
 */
export const WAKE_GRACE_MS = 30_000;

/**
 * Until when (epoch ms) the agent owes a wake turn: the latest run completed while a subagent it
 * launched worked on, and that subagent has since finished, so the agent takes a turn on its
 * result. A hook's `Stop` holds a terminal there too, until a later `Stop` lists none. Null when no
 * such result is waiting.
 */
function wakeDueUntil(projection: OrchestrationV2ThreadProjection): number | null {
  const latest = latestExecutedRun(projection.runs);
  if (latest?.status !== 'completed' || latest.completedAt === null) return null;
  const ended = DateTime.toEpochMillis(latest.completedAt);
  let due: number | null = null;
  for (const item of projection.turnItems) {
    if (item.type !== 'subagent' || item.runId !== latest.id || item.completedAt === null) continue;
    const finished = DateTime.toEpochMillis(item.completedAt);
    if (finished > ended) due = Math.max(due ?? 0, finished + WAKE_GRACE_MS);
  }
  return due;
}

/** A reading of a thread: its facts, and when to read it again (epoch ms) if time alone changes them. */
export interface ConversationReading {
  readonly facts: ConversationFacts;
  readonly readAgainAt: number | null;
}

/** Reads a thread's projection at `now`. Pure. */
export function readConversation(
  projection: OrchestrationV2ThreadProjection,
  now: number,
): ConversationReading {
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
  const wakeDue = wakeDueUntil(projection);
  const owesWake = wakeDue !== null && now < wakeDue;
  const askedAt = askedAtOf(projection);
  return {
    facts: {
      status:
        askedAt !== null
          ? 'needs-attention'
          : // A run that ended while the agent's background subagent (or work it awaits) runs on
            // is a paused turn, as a hook's `Stop` listing it is: the agent takes a turn on each
            // result, so the conversation reads working until that turn has run.
            projection.runs.some((run) => ACTIVE_RUN.has(run.status)) ||
              backgroundWorkHoldsTurn(projection) ||
              owesWake
            ? 'working'
            : 'ready',
      askedAt,
      limitStop: limited === null ? null : stopOf(limited),
      failure: limited === null && latest?.status === 'failed' ? stopOf(latest) : null,
      firstMessage: firstMessageOf(projection),
      generatedTitle: generatedTitleOf(projection),
      lastPersonActAt: lastPersonActAtOf(projection),
      hasRuns: projection.runs.length > 0,
      worktreePath: projection.thread.worktreePath ?? null,
      branch: projection.thread.branch ?? null,
    },
    readAgainAt: owesWake ? wakeDue : null,
  };
}

/** The facts main reads of a thread's projection now. */
export function conversationFacts(
  projection: OrchestrationV2ThreadProjection,
  now: number = Date.now(),
): ConversationFacts {
  return readConversation(projection, now).facts;
}

/** How much each status asks of the person: a question first, then a turn under way. */
const URGENCY = { 'needs-attention': 2, working: 1, ready: 0 } as const;

/**
 * The session's facts with its side chats' (CON-262): a side chat is the session's own, and an
 * approval or a question in one waits on the person as one in its thread does, so the session
 * needs attention while any of them asks (since the newest question), and is working while any
 * of them runs. The person's act in a side chat (a message, an answer) is theirs too. Everything
 * else (a usage-limit stop, a failure, the first message, the title, whether it ran, the folder it
 * works in) is the session's thread's alone: a side chat's turn neither names, stops nor moves the
 * session.
 */
export function withSideChats(
  session: ConversationFacts,
  sideChats: readonly ConversationFacts[],
): ConversationFacts {
  if (sideChats.length === 0) return session;
  const all = [session, ...sideChats];
  const status = all.reduce(
    (most, facts) => (URGENCY[facts.status] > URGENCY[most] ? facts.status : most),
    session.status,
  );
  const newest = (values: ReadonlyArray<number | null>) =>
    values.reduce<number | null>(
      (latest, value) => (value !== null && (latest === null || value > latest) ? value : latest),
      null,
    );
  return {
    ...session,
    status,
    askedAt:
      status === 'needs-attention'
        ? newest(all.filter((facts) => facts.status === 'needs-attention').map((f) => f.askedAt))
        : null,
    lastPersonActAt: newest(all.map((facts) => facts.lastPersonActAt)),
  };
}

/** Whether two readings say the same. */
export function sameFacts(a: ConversationFacts, b: ConversationFacts): boolean {
  const sameStop = (x: ConversationStop | null, y: ConversationStop | null) =>
    x === y || (x !== null && y !== null && x.runId === y.runId && x.at === y.at);
  return (
    a.status === b.status &&
    a.askedAt === b.askedAt &&
    sameStop(a.limitStop, b.limitStop) &&
    sameStop(a.failure, b.failure) &&
    a.firstMessage === b.firstMessage &&
    a.generatedTitle === b.generatedTitle &&
    a.lastPersonActAt === b.lastPersonActAt &&
    a.hasRuns === b.hasRuns &&
    a.worktreePath === b.worktreePath &&
    a.branch === b.branch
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
  /** The session's thread's own facts, and each side chat's, as last read. */
  let sessionFacts: ConversationFacts | null = null;
  const sideChatFacts = new Map<string, ConversationFacts>();
  const emit = () => {
    if (closed || sessionFacts === null) return;
    const facts = withSideChats(sessionFacts, [...sideChatFacts.values()]);
    if (last !== null && sameFacts(last, facts)) return;
    last = facts;
    options.onFacts(facts);
  };
  /** A read again when time alone changes the facts (a wake turn that never came). */
  let readAgain: ReturnType<typeof setTimeout> | null = null;
  const read = (projection: OrchestrationV2ThreadProjection) => {
    if (closed) return;
    if (readAgain !== null) clearTimeout(readAgain);
    readAgain = null;
    const now = Date.now();
    const { facts, readAgainAt } = readConversation(projection, now);
    if (readAgainAt !== null) {
      readAgain = setTimeout(() => read(projection), Math.max(0, readAgainAt - now) + 1);
      readAgain.unref?.();
    }
    sessionFacts = facts;
    emit();
  };
  runtime.runFork(
    Effect.gen(function* () {
      // Followed for as long as the session is open, so only what the facts read is kept.
      const thread = yield* followThread(ThreadId.make(options.hostSessionId), {
        retain: retainForFacts,
      });
      // Each of the session's side chats, followed as its thread is, for as long as the host
      // lists it (CON-262): a side chat's question waits on the person too.
      const followed = new Map<string, Fiber.Fiber<void>>();
      const sideChats = yield* followSideChats();
      yield* SubscriptionRef.changes(sideChats.sideChats).pipe(
        Stream.runForEach((listed) =>
          Effect.gen(function* () {
            const ids = new Set<string>(listed.map((chat) => chat.threadId));
            for (const [id, fiber] of followed) {
              if (ids.has(id)) continue;
              followed.delete(id);
              sideChatFacts.delete(id);
              yield* Fiber.interrupt(fiber);
            }
            for (const chat of listed) {
              if (followed.has(chat.threadId)) continue;
              const fiber = yield* Effect.scoped(
                Effect.gen(function* () {
                  const sideChat = yield* followThread(chat.threadId, { retain: retainForFacts });
                  yield* sideChat.projections.pipe(
                    Stream.runForEach((projection) =>
                      Effect.sync(() => {
                        sideChatFacts.set(chat.threadId, conversationFacts(projection));
                        emit();
                      }),
                    ),
                  );
                }),
              ).pipe(Effect.forkScoped);
              followed.set(chat.threadId, fiber);
            }
            emit();
          }),
        ),
        Effect.forkScoped,
      );
      yield* thread.projections.pipe(
        Stream.runForEach((projection) => Effect.sync(() => read(projection))),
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
    async resumeAfterLimit(runId) {
      if (closed) throw new Error('The conversation is no longer followed.');
      await runtime.runPromise(
        startThreadTurn({
          threadId: ThreadId.make(options.hostSessionId),
          // Made of the run's id: a resume the host took already is not run again.
          commandId: CommandId.make(`resume-at-reset:${runId}`),
          // Empty: the client sends t3's own words, and the orchestrator draws it as a resume.
          message: {
            messageId: MessageId.make(`resume-at-reset:${runId}`),
            role: 'user',
            text: '',
            attachments: [],
          },
          manualContinuationOfRunId: RunId.make(runId),
          // The person's own act: they chose it from the conversation's strip.
          creationSource: 'web',
          dispatchMode: 'start',
        }).pipe(
          Effect.timeoutOrElse({
            duration: SEND_TIMEOUT,
            orElse: () => Effect.fail(new Error('The conversation did not take the resume.')),
          }),
        ),
      );
    },
    close() {
      if (closed) return;
      closed = true;
      if (readAgain !== null) clearTimeout(readAgain);
      readAgain = null;
      void runtime.dispose();
    },
  };
}

/** What the bundle exports, held to the contract main loads it by. */
export const followerModule = {
  followConversation,
} satisfies ConversationFollowerModule;
