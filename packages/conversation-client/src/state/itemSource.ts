/**
 * What a row reads once the person opens it: the parts of an item the thread's projection leaves
 * out. Nothing is read before that.
 *
 * - `readTurnItem`: the item whole (t3's `orchestration.getTurnItem`).
 * - `followCommandOutput`: a command's output as it runs, then its final output (t3's
 *   `orchestration.subscribeCommandOutput`).
 * - `readTurnItemImage`: one image of an item, whole (`turnItems.readImage`,
 *   `@consola/conversation/turnItemImage`).
 *
 * `makeItemSource` puts the three together as promises, for a view that runs no effects
 * (`@consola/conversation-ui`'s `ConversationItemSource`, whose shape it answers). The host serves
 * the session's own thread, its side chats and its subagents' threads alone, and takes a file's
 * path from the item's own record, so a row names an item and never a path.
 */
import { ORCHESTRATION_V2_WS_METHODS } from '@consola/conversation';
import type {
  OrchestrationV2SubscribeCommandOutputInput,
  OrchestrationV2TurnItem,
  ThreadId,
  TurnItemId,
} from '@consola/conversation';
import { TURN_ITEM_IMAGE_WS_METHODS } from '@consola/conversation/turnItemImage';
import type { TurnItemImage, TurnItemImageChunk } from '@consola/conversation/turnItemImage';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';

import type * as EnvironmentSupervisor from '../connection/supervisor.ts';
import { errorDisplayMessage, MarkedText, translatableMessage } from '../errors/translatable.ts';
import { msg } from '../i18n.ts';
import { resendAfterSocketLoss } from '../operations/commands.ts';
import { request, subscribe } from '../rpc/client.ts';
import { applyCommandOutputFrame, EMPTY_COMMAND_OUTPUT } from './commandOutput.ts';
import type { CommandOutputView } from './commandOutput.ts';
import type { Conversation } from './conversation.ts';

export type { TurnItemImage } from '@consola/conversation/turnItemImage';

/** An item, by the thread it came from and its id there. */
export interface TurnItemRef {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
}

/** How a command is followed past the call that left it running: alone, or after its result. */
export type BackgroundOutput = NonNullable<
  OrchestrationV2SubscribeCommandOutputInput['background']
>;

/** Why something of an item could not be read, in words for the person. */
export class ItemReadError extends Schema.TaggedError<ItemReadError>()('ItemReadError', {
  message: Schema.String,
  i18nMessage: Schema.optionalKey(MarkedText),
}) {}

const readError = (words: Parameters<typeof msg>[0]) =>
  new ItemReadError(translatableMessage(msg(words)));

// A chunk is small, so half a minute without an answer is a host that is stuck.
const IMAGE_CHUNK_TIMEOUT = '30 seconds';

/** A host that does not serve a method: one that refuses it, or one too old to know it. */
const isNotOffered = (defect: unknown): boolean =>
  typeof defect === 'string'
    ? defect.startsWith('Unknown request tag')
    : typeof defect === 'object' &&
      defect !== null &&
      '_tag' in defect &&
      defect._tag === 'NotOfferedByHost';

/** The item whole, or null when the thread has it no more. */
export const readTurnItem = Effect.fn('ItemSource.readTurnItem')(function* (ref: TurnItemRef) {
  const { item } = yield* request(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
    threadId: ref.threadId,
    itemId: ref.itemId,
  });
  return item;
});

/**
 * A command's output as a row shows it: each view replaces the one before, and the last one is the
 * command's final output (`running` false), which ends the stream. With `background` it goes on past
 * a call that left its command running, until that ends. It follows the connection: on a
 * new one the host sends what it holds again. It stops with the fiber that runs it.
 */
export const followCommandOutput = (ref: TurnItemRef, background?: BackgroundOutput) =>
  subscribe(ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput, {
    threadId: ref.threadId,
    itemId: ref.itemId,
    ...(background === undefined ? {} : { background }),
  }).pipe(
    Stream.mapAccum(
      () => EMPTY_COMMAND_OUTPUT,
      (view, frame): readonly [CommandOutputView, readonly CommandOutputView[]] => {
        const next = applyCommandOutputFrame(view, frame);
        return [next, [next]];
      },
    ),
    Stream.takeUntil((view) => !view.running),
    Stream.catchDefect((defect) =>
      isNotOffered(defect)
        ? Stream.fail(readError('This conversation does not show output as it runs.'))
        : Stream.die(defect),
    ),
  );

const imageChunk = (ref: TurnItemRef, image: TurnItemImage, offset: number) =>
  resendAfterSocketLoss(
    request(TURN_ITEM_IMAGE_WS_METHODS.read, {
      threadId: ref.threadId,
      itemId: ref.itemId,
      image,
      offset,
    }).pipe(
      Effect.timeoutOrElse({
        duration: IMAGE_CHUNK_TIMEOUT,
        orElse: () => Effect.fail(readError('The image did not arrive in time.')),
      }),
    ),
  );

/** An image's bytes, whole, and what they are. */
export interface ItemImage {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly mimeType: TurnItemImageChunk['mimeType'];
}

/**
 * One image of an item, whole, or undefined when there is none to show: no such image, a file that
 * is gone or is no image, or a host too old to hand images out.
 */
export const readTurnItemImage = Effect.fn('ItemSource.readTurnItemImage')(
  function* (ref: TurnItemRef, image: TurnItemImage) {
    const first = yield* imageChunk(ref, image, 0);
    const bytes = new Uint8Array(first.sizeBytes);
    let read = 0;
    let chunk: TurnItemImageChunk = first;
    while (true) {
      // Each chunk is read from the file as it is then, so one that changed shows here.
      if (
        chunk.sizeBytes !== bytes.length ||
        chunk.mimeType !== first.mimeType ||
        read + chunk.data.length > bytes.length
      ) {
        return yield* readError('The image changed while it was read.');
      }
      bytes.set(chunk.data, read);
      read += chunk.data.length;
      if (read === bytes.length) break;
      chunk = yield* imageChunk(ref, image, read);
    }
    const whole: ItemImage = { bytes, mimeType: first.mimeType };
    return whole;
  },
  Effect.catchTag('TurnItemImageError', (error) =>
    error.reason === 'not-found' ? Effect.undefined : Effect.fail(error),
  ),
  Effect.catchDefect((defect) => (isNotOffered(defect) ? Effect.undefined : Effect.die(defect))),
);

/** The signal an app's runtime takes to stop what it runs. */
type StopSignal = AbortController['signal'];

/** What the app hands in: its conversation, and the runtime its effects run in. */
export interface ItemSourceApp {
  /** The conversation, once it is open. */
  readonly conversation: Promise<Conversation>;
  /**
   * Runs an effect in the app's runtime until it ends or `signal` aborts. An app whose runtime
   * ends what it runs as it closes (`ManagedRuntime`) ends every read and follow with it.
   */
  readonly run: <A, E>(
    effect: Effect.Effect<A, E>,
    options?: { readonly signal?: StopSignal },
  ) => Promise<A>;
}

export interface ItemSourceOptions {
  /** The host streams a command's output (`HostEnvironmentCapabilities.commandOutputStreaming`). */
  readonly commandOutput: boolean;
  /** Follows a command past the call that left it running; absent, the call's result ends it. */
  readonly background?: BackgroundOutput;
}

/** A command's output as it is followed: what it is now, or why it cannot be read. */
export type CommandOutputUpdate = { readonly view: CommandOutputView } | { readonly error: string };

/** What a view reads of an opened row (`@consola/conversation-ui`'s `ConversationItemSource`). */
export interface ItemSource {
  /** The item whole, or null when the thread has it no more. Rejects with the host's refusal. */
  readonly item: (ref: TurnItemRef) => Promise<OrchestrationV2TurnItem | null>;
  /**
   * Follows a command's output, and answers the way to stop, after which nothing is told. Not
   * there for a host that streams none, whose rows read the item once it has finished.
   */
  readonly commandOutput?: (
    ref: TurnItemRef,
    onChange: (update: CommandOutputUpdate) => void,
  ) => () => void;
  /** One of an item's images, or undefined for none. */
  readonly image: (ref: TurnItemRef, image: TurnItemImage) => Promise<Blob | undefined>;
}

/** Fails, in the conversation's own words, once its session has ended. */
const untilEnded = (conversation: Conversation) =>
  SubscriptionRef.changes(conversation.state).pipe(
    Stream.filter((state) => state.phase !== 'live'),
    Stream.take(1),
    Stream.runDrain,
    Effect.andThen(conversation.command(Effect.never)),
  );

/**
 * The three reads over an app's conversation, each run through its `command`: refused once the
 * session has ended, and a follow under way then stops in the same words.
 */
export function makeItemSource(app: ItemSourceApp, options: ItemSourceOptions): ItemSource {
  const run = <A, E>(
    effect: Effect.Effect<A, E, EnvironmentSupervisor.EnvironmentSupervisor>,
    signal?: StopSignal,
  ) =>
    app.conversation.then((conversation) =>
      app.run(
        Effect.raceFirst(conversation.command(effect), untilEnded(conversation)),
        signal === undefined ? {} : { signal },
      ),
    );
  return {
    item: (ref) => run(readTurnItem(ref)),
    image: (ref, image) =>
      run(readTurnItemImage(ref, image)).then((read) =>
        read === undefined ? undefined : new Blob([read.bytes], { type: read.mimeType }),
      ),
    ...(options.commandOutput
      ? {
          commandOutput: (ref, onChange) => {
            const stopping = new AbortController();
            const tell = (update: CommandOutputUpdate) => {
              if (!stopping.signal.aborted) onChange(update);
            };
            run(
              followCommandOutput(ref, options.background).pipe(
                Stream.runForEach((view) => Effect.sync(() => tell({ view }))),
              ),
              stopping.signal,
            ).catch((error: unknown) => {
              tell({
                error:
                  errorDisplayMessage(error) ??
                  msg('The output of this command could not be read.'),
              });
            });
            return () => stopping.abort();
          },
        }
      : {}),
  };
}
