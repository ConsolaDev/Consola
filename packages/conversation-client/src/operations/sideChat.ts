/**
 * A side chat's start (CON-262): what `/side` and `/btw` do, as t3's chat's `useSideChat` did it,
 * without its atoms. It forks the session's thread at its last settled point into a new thread
 * titled "Side chat" (`forkSideChat`), waits for that thread to reach this client (it follows it on
 * the supervisor's session until the host has served it), sets its access mode to the one the
 * parent's composer runs in when the fork's differs, and starts its first turn with the message on
 * the parent's model. A start that fails after the fork removes the empty side chat it left
 * (`deleteThread` with `onlyIfUnused`, which the host checks under the thread's lock, so a side
 * chat that got its message stays). At most one starts at a time (`makeSideChatStarter`).
 */
import { MessageId, ThreadId } from '@consola/conversation';
import type { ModelSelection, RuntimeMode } from '@consola/conversation';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';

import { errorDisplayMessage } from '../errors/translatable.ts';
import { followThread } from '../state/thread.ts';
import { deleteThread, forkSideChat, setThreadRuntimeMode, startThreadTurn } from './commands.ts';
import type { MessageAttachment } from './commands.ts';

/** The title t3 gives a side chat as it forks one, stored on the host and shown to every viewer. */
export const SIDE_CHAT_TITLE = 'Side chat';

/** How long a start waits for the new side chat to reach this client. */
export const SIDE_CHAT_ARRIVAL_WAIT = Duration.seconds(15);

/** t3's words for each way a start can fail, where the host's own say nothing. */
export const SIDE_CHAT_WORDS = {
  fork: 'Could not start a side chat.',
  arrival: 'The side chat was created, but it did not reach this client.',
  mode: "Could not set the side chat's permission mode.",
  message: 'Could not send the side chat message.',
} as const;

/** The message a side chat starts with: the text after `/side` and what it carries. */
export interface SideChatMessage {
  readonly text: string;
  readonly attachments: readonly MessageAttachment[];
  /** The title the side chat's first message seeds, as a thread's first message does. */
  readonly titleSeed: string;
}

export interface StartSideChatInput {
  /** The thread the side chat forks: the session's own. */
  readonly sourceThreadId: ThreadId;
  /** The access mode the parent's composer runs in, which the side chat takes. */
  readonly runtimeMode: RuntimeMode;
  /** The model the parent's composer would send its next message on, if it names one. */
  readonly modelSelection?: ModelSelection | undefined;
  /** Its first message; without one, an empty side chat is started (t3's bare `/side`). */
  readonly message?: SideChatMessage | undefined;
}

/**
 * What became of a start: the side chat, or why not. `reason` is null where another start was
 * still under way (t3 started nothing then, and said nothing).
 */
export type SideChatStart =
  | { readonly started: true; readonly threadId: ThreadId }
  | { readonly started: false; readonly reason: string | null };

const notStarted = (reason: string | null): SideChatStart => ({ started: false, reason });
const startedOn = (threadId: ThreadId): SideChatStart => ({ started: true, threadId });

/** The words for a step's failure: the host's or the client's own, else t3's for the step. */
const failureWords = (exit: Exit.Exit<unknown, unknown>, fallback: string): string => {
  if (Exit.isSuccess(exit)) return fallback;
  const error = Option.getOrUndefined(Exit.findErrorOption(exit));
  return errorDisplayMessage(error) ?? fallback;
};

/**
 * Starts one side chat of `input.sourceThreadId` on the supervisor's session: the fork, the wait
 * for it, its access mode and its first message, as above. It never fails: a step that fails is
 * its `reason`, and the empty side chat it left is removed.
 */
export const startSideChat = Effect.fn('SideChat.start')(function* (input: StartSideChatInput) {
  const random = yield* SecureRandom.SecureRandom;
  const targetThreadId = ThreadId.make(yield* random.uuidV4());
  const fork = yield* forkSideChat({
    sourceThreadId: input.sourceThreadId,
    targetThreadId,
    title: SIDE_CHAT_TITLE,
  }).pipe(Effect.exit);
  if (Exit.isFailure(fork)) {
    return notStarted(failureWords(fork, SIDE_CHAT_WORDS.fork));
  }
  // Drops the empty side chat a failed start leaves behind; one that got its message stays.
  const discard = deleteThread({ threadId: targetThreadId, onlyIfUnused: true }).pipe(
    Effect.ignore,
  );
  const failed = (reason: string) => Effect.as(discard, notStarted(reason));

  // It reached this client once the host served it: followed until the host says it is caught
  // up, or refused it.
  const arrived = yield* Effect.scoped(
    Effect.gen(function* () {
      const thread = yield* followThread(targetThreadId);
      return yield* SubscriptionRef.changes(thread.state).pipe(
        Stream.filter((state) => state.status === 'live' || state.status === 'failed'),
        Stream.runHead,
        Effect.map((head) =>
          Option.isSome(head) && head.value.status === 'live' ? head.value.stream.projection : null,
        ),
      );
    }),
  ).pipe(
    Effect.timeoutOrElse({ duration: SIDE_CHAT_ARRIVAL_WAIT, orElse: () => Effect.succeed(null) }),
  );
  if (arrived === null) return yield* failed(SIDE_CHAT_WORDS.arrival);

  if (input.runtimeMode !== arrived.thread.runtimeMode) {
    const mode = yield* setThreadRuntimeMode({
      threadId: targetThreadId,
      runtimeMode: input.runtimeMode,
    }).pipe(Effect.exit);
    if (Exit.isFailure(mode)) return yield* failed(failureWords(mode, SIDE_CHAT_WORDS.mode));
  }

  if (input.message !== undefined) {
    const { titleSeed, text, attachments } = input.message;
    const turn = yield* startThreadTurn({
      threadId: targetThreadId,
      message: {
        messageId: MessageId.make(yield* random.uuidV4()),
        role: 'user',
        text,
        attachments,
      },
      ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
      titleSeed,
    }).pipe(Effect.exit);
    if (Exit.isFailure(turn)) return yield* failed(failureWords(turn, SIDE_CHAT_WORDS.message));
  }
  return startedOn(targetThreadId);
});

/**
 * Starts side chats one at a time, as t3's chat did: a start asked for while another is under way
 * starts nothing and answers `{ started: false, reason: null }`.
 */
export const makeSideChatStarter = () => {
  let starting = false;
  const start = (input: StartSideChatInput) =>
    Effect.suspend(() => {
      if (starting) return Effect.succeed(notStarted(null));
      starting = true;
      return startSideChat(input).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            starting = false;
          }),
        ),
      );
    });
  return { start };
};
