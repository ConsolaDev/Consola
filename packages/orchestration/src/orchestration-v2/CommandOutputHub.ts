import {
  isOrchestrationV2WorkActive,
  OrchestrationV2CommandOutputError,
} from '@consola/conversation';
import type {
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2SubscribeCommandOutputInput,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import {
  appendTerminalOutput,
  EMPTY_TERMINAL_OUTPUT,
  normalizeTerminalOutput,
  TERMINAL_OUTPUT_TAIL_CHARS,
  terminalOutputResumeText,
} from '../shared/terminalOutput.ts';
import type { TerminalOutputState } from '../shared/terminalOutput.ts';
import { commandItemOutput } from '../shared/commandOutput.ts';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Queue from 'effect/Queue';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';

import * as EventSink from './EventSink.ts';
import * as ProjectionStore from './ProjectionStore.ts';

/** Output bypasses orchestration events; expanded rows receive tails, coalesced appends, then persisted output. */

/** Fastest a subscriber receives frames while output flows. */
const COMMAND_OUTPUT_FRAME_INTERVAL_MS = 100;
/** After a subscriber falls behind and is sent the whole tail, it waits this long. */
const COMMAND_OUTPUT_REPLACE_INTERVAL_MS = 500;
/** Raw text a subscriber may accumulate before it is sent the tail instead. */
const COMMAND_OUTPUT_MAX_APPEND_CHARS = 16 * 1024;
/** Evict the least recently written command beyond this limit. */
const MAX_LIVE_COMMANDS = 64;
/** Retain finished tails for settlements that omit output. */
const MAX_FINISHED_COMMANDS = 16;
/** More background commands than run at once; past it the oldest reads as its settled item. */
const MAX_BACKGROUND_COMMANDS = 256;
const MAX_FINAL_SOURCE_CHARS = TERMINAL_OUTPUT_TAIL_CHARS * 4;

interface Subscriber {
  /** It follows the command past its settled item. */
  readonly past: boolean;
  pendingAppend: string;
  needsReplace: boolean;
  /** `needsReplace` was caused by the subscriber falling behind. */
  overflowed: boolean;
  readonly wake: Queue.Queue<void>;
}

export type CommandOutputTarget = Pick<
  OrchestrationV2SubscribeCommandOutputInput,
  'threadId' | 'itemId'
>;

/** A command that goes on past its settled item. */
interface Background {
  /** What it prints, read from its last part on only while it runs. */
  readonly output: Stream.Stream<string>;
  /** That, read now, since somebody follows it. */
  reading: Fiber.Fiber<void> | null;
}

/** How long the end of a command waits for the last of what it printed. */
const LAST_READ_TIMEOUT = '1 second';

export interface CommandOutputHubShape {
  readonly append: (input: CommandOutputTarget & { readonly chunk: string }) => Effect.Effect<void>;
  /** Retains the tail briefly for settlements without output; otherwise rows use persisted output. */
  readonly finish: (input: CommandOutputTarget) => Effect.Effect<void>;
  /**
   * The command goes on after its item settles, until it ends (`live` false). Claude's background
   * commands settle as they start, with a line that says only where they print. Only a subscriber
   * that asks for it (`background`) follows it there, and `output` is read only while one does.
   */
  readonly background: (
    input: CommandOutputTarget &
      ({ readonly live: true; readonly output: Stream.Stream<string> } | { readonly live: false }),
  ) => Effect.Effect<void>;
  readonly subscribe: (
    input: OrchestrationV2SubscribeCommandOutputInput,
  ) => Stream.Stream<OrchestrationV2CommandOutputFrame, OrchestrationV2CommandOutputError>;
}

export class CommandOutputHub extends Context.Service<CommandOutputHub, CommandOutputHubShape>()(
  '@consola/orchestration/orchestration-v2/CommandOutputHub',
) {}

const isCommandOutputError = Schema.is(OrchestrationV2CommandOutputError);

function commandKey(target: CommandOutputTarget): string {
  return `${target.threadId}\u0000${target.itemId}`;
}

function persistedCommandOutput(output: string | undefined): {
  readonly text: string;
  readonly truncated: boolean;
} {
  if (output === undefined) return { text: '', truncated: false };
  let source = output;
  if (output.length > MAX_FINAL_SOURCE_CHARS) {
    // Cut at a newline to avoid splitting escape sequences.
    source = output.slice(output.length - MAX_FINAL_SOURCE_CHARS);
    const newline = source.indexOf('\n');
    if (newline !== -1 && newline + 1 < source.length) source = source.slice(newline + 1);
  }
  const normalized = normalizeTerminalOutput(source);
  return {
    text: normalized.text,
    truncated: normalized.truncated || source.length !== output.length,
  };
}

function setBounded<V>(
  map: Map<string, V>,
  key: string,
  value: V,
  max: number,
  onEvict?: (key: string) => void,
): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= max) return;
  const oldest = map.keys().next().value!;
  map.delete(oldest);
  onEvict?.(oldest);
}

export const make = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const tails = new Map<string, TerminalOutputState>();
  const finished = new Map<string, TerminalOutputState>();
  const backgrounds = new Map<string, Background>();
  const hubScope = yield* Effect.scope;
  const subscribers = new Map<string, Set<Subscriber>>();

  const wakeAll = (key: string, chunk: string) =>
    Effect.forEach(
      subscribers.get(key) ?? [],
      (subscriber) => {
        if (!subscriber.needsReplace) {
          subscriber.pendingAppend += chunk;
          if (subscriber.pendingAppend.length > COMMAND_OUTPUT_MAX_APPEND_CHARS) {
            subscriber.needsReplace = true;
            subscriber.overflowed = true;
            subscriber.pendingAppend = '';
          }
        }
        return Queue.offer(subscriber.wake, undefined);
      },
      { discard: true },
    );

  const append: CommandOutputHubShape['append'] = ({ chunk, ...target }) =>
    Effect.suspend(() => {
      if (chunk.length === 0) return Effect.void;
      const key = commandKey(target);
      const tail = appendTerminalOutput(tails.get(key) ?? EMPTY_TERMINAL_OUTPUT, chunk);
      setBounded(tails, key, tail, MAX_LIVE_COMMANDS, (oldest) => {
        // Eviction invalidates viewers' state; resync on their next frame.
        for (const subscriber of subscribers.get(oldest) ?? []) {
          subscriber.needsReplace = true;
          subscriber.pendingAppend = '';
        }
      });
      return wakeAll(key, chunk);
    });

  const finish: CommandOutputHubShape['finish'] = (target) =>
    Effect.sync(() => {
      const key = commandKey(target);
      const tail = tails.get(key);
      if (tail === undefined || (backgrounds.get(key)?.reading ?? null) !== null) return;
      tails.delete(key);
      setBounded(finished, key, tail, MAX_FINISHED_COMMANDS);
    });

  const followers = (key: string) =>
    [...(subscribers.get(key) ?? [])].filter((subscriber) => subscriber.past);

  /** Reads a command that goes on, from the last part of what it printed, for whoever follows it. */
  const startReading = (target: CommandOutputTarget) =>
    Effect.suspend(() => {
      const key = commandKey(target);
      const entry = backgrounds.get(key);
      if (entry === undefined || entry.reading !== null || followers(key).length === 0) {
        return Effect.void;
      }
      finished.delete(key);
      setBounded(tails, key, EMPTY_TERMINAL_OUTPUT, MAX_LIVE_COMMANDS);
      for (const subscriber of subscribers.get(key) ?? []) {
        subscriber.needsReplace = true;
        subscriber.pendingAppend = '';
      }
      return entry.output.pipe(
        Stream.runForEach((chunk) => append({ ...target, chunk })),
        Effect.forkIn(hubScope),
        Effect.tap((fiber) =>
          Effect.sync(() => {
            entry.reading = fiber;
          }),
        ),
        Effect.asVoid,
      );
    });

  /** Nobody follows it any more, so nothing of it is read or kept. */
  const stopReading = (target: CommandOutputTarget) =>
    Effect.suspend(() => {
      const key = commandKey(target);
      const entry = backgrounds.get(key);
      if (entry?.reading == null || followers(key).length > 0) return Effect.void;
      const { reading } = entry;
      entry.reading = null;
      tails.delete(key);
      return Fiber.interrupt(reading);
    });

  const background: CommandOutputHubShape['background'] = (input) =>
    Effect.suspend(() => {
      const target = { threadId: input.threadId, itemId: input.itemId };
      const key = commandKey(target);
      if (input.live) {
        setBounded(
          backgrounds,
          key,
          { output: input.output, reading: null },
          MAX_BACKGROUND_COMMANDS,
        );
        return startReading(target).pipe(Effect.andThen(wakeAll(key, '')));
      }
      const entry = backgrounds.get(key);
      if (entry === undefined) return Effect.void;
      const last =
        entry.reading === null
          ? Effect.void
          : Fiber.await(entry.reading).pipe(
              Effect.timeoutOption(LAST_READ_TIMEOUT),
              Effect.andThen(Fiber.interrupt(entry.reading)),
            );
      return last.pipe(
        Effect.andThen(
          Effect.suspend(() => {
            backgrounds.delete(key);
            return finish(target);
          }),
        ),
        Effect.andThen(wakeAll(key, '')),
      );
    });

  const subscribe: CommandOutputHubShape['subscribe'] = (target) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const key = commandKey(target);
        const past = target.background !== undefined;
        const wake = yield* Queue.sliding<void>(1);
        const subscriber: Subscriber = {
          past,
          pendingAppend: '',
          needsReplace: true,
          overflowed: false,
          wake,
        };
        // Subscribe before reading to avoid losing intervening chunks.
        const keySubscribers = subscribers.get(key) ?? new Set<Subscriber>();
        keySubscribers.add(subscriber);
        subscribers.set(key, keySubscribers);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            keySubscribers.delete(subscriber);
            if (keySubscribers.size === 0 && subscribers.get(key) === keySubscribers) {
              subscribers.delete(key);
            }
          }).pipe(Effect.andThen(stopReading(target))),
        );

        // Persisted items provide settlement and final output; snapshot-only providers (ACP, Pi) also stream here.
        let snapshotOutput: string | undefined;
        let lost: Cause.Cause<unknown> | undefined;
        let settled: OrchestrationV2TurnItem | undefined;
        // Followed past its settled item, so it ends on what it printed, not on that item's output.
        let followedInBackground = false;
        const inBackground = () => {
          const now = past && backgrounds.has(key);
          followedInBackground ||= now;
          return now;
        };
        // A monitor's item is a tool's, so it has output only while it runs in the background.
        const isCommand = (item: OrchestrationV2TurnItem) =>
          item.type === 'command_execution' ||
          (item.type === 'dynamic_tool' && (inBackground() || followedInBackground));
        const observe = (item: OrchestrationV2TurnItem | undefined) =>
          Effect.suspend(() => {
            if (item === undefined || !isCommand(item)) return Effect.void;
            if (!isOrchestrationV2WorkActive(item.status)) {
              settled = item;
            } else if (item.type !== 'command_execution') {
              return Effect.void;
            } else if (item.output !== undefined && item.output !== snapshotOutput) {
              snapshotOutput = item.output;
            } else {
              return Effect.void;
            }
            subscriber.needsReplace = true;
            return Queue.offer(wake, undefined);
          });
        const fromSequence = yield* eventSink.latestSequence({ threadId: target.threadId });
        yield* eventSink
          .stream({
            threadId: target.threadId,
            afterSequence: fromSequence,
            eventType: 'turn-item.updated',
          })
          .pipe(
            Stream.runForEach((stored) =>
              stored.event.type === 'turn-item.updated' && stored.event.payload.id === target.itemId
                ? observe(stored.event.payload)
                : Effect.void,
            ),
            // A lost event stream cannot settle the row; end with an error.
            Effect.catchCause((cause) =>
              Effect.sync(() => {
                lost = cause;
              }).pipe(Effect.andThen(Queue.offer(wake, undefined))),
            ),
            Effect.forkScoped,
          );
        const item = yield* projections.getTurnItem(target);
        // Non-command rows would hold output subscriptions open forever.
        if (item === null || !isCommand(item)) {
          return yield* new OrchestrationV2CommandOutputError({
            threadId: target.threadId,
            message: 'No such command.',
          });
        }
        yield* observe(item);
        yield* startReading(target);
        yield* Queue.offer(wake, undefined);

        /** What comes before the output: the result of the call that left the command running. */
        const resultBefore = () => {
          if (target.background !== 'after-result' || settled?.type !== 'command_execution') {
            return { text: '', truncated: false };
          }
          const result = persistedCommandOutput(commandItemOutput(settled));
          return result.text === '' || result.text.endsWith('\n')
            ? result
            : { ...result, text: `${result.text}\n` };
        };

        let lastFrameAt: number | undefined;
        let throttle = COMMAND_OUTPUT_FRAME_INTERVAL_MS;
        const nextFrame = Effect.gen(function* (): Effect.fn.Return<
          OrchestrationV2CommandOutputFrame,
          OrchestrationV2CommandOutputError
        > {
          yield* Queue.take(wake);
          if (lost !== undefined) {
            return yield* new OrchestrationV2CommandOutputError({
              threadId: target.threadId,
              message: "Lost the thread's event stream.",
              cause: Cause.squash(lost),
            });
          }
          const now = yield* Clock.currentTimeMillis;
          if (lastFrameAt !== undefined && now - lastFrameAt < throttle) {
            yield* Effect.sleep(throttle - (now - lastFrameAt));
          }
          lastFrameAt = yield* Clock.currentTimeMillis;
          throttle = COMMAND_OUTPUT_FRAME_INTERVAL_MS;
          const tail = tails.get(key) ?? finished.get(key);
          if (settled !== undefined && !inBackground()) {
            const output =
              settled.type === 'command_execution' ? commandItemOutput(settled) : undefined;
            if (tail !== undefined && (followedInBackground || output === undefined)) {
              const before = followedInBackground ? resultBefore() : { text: '', truncated: false };
              return {
                kind: 'replace',
                text: before.text + tail.text,
                truncated: before.truncated || tail.truncated,
                running: false,
              };
            }
            return { kind: 'replace', ...persistedCommandOutput(output), running: false };
          }
          if (subscriber.needsReplace || tail === undefined) {
            if (subscriber.overflowed) throttle = COMMAND_OUTPUT_REPLACE_INTERVAL_MS;
            subscriber.needsReplace = false;
            subscriber.overflowed = false;
            subscriber.pendingAppend = '';
            const before = inBackground() ? resultBefore() : { text: '', truncated: false };
            if (tail === undefined) {
              const shown = persistedCommandOutput(snapshotOutput);
              return {
                kind: 'replace',
                text: before.text + shown.text,
                truncated: before.truncated || shown.truncated,
                running: true,
              };
            }
            // Include terminal state so clients interpret later appends identically.
            return {
              kind: 'replace',
              text: before.text + terminalOutputResumeText(tail),
              truncated: before.truncated || tail.truncated,
              running: true,
            };
          }
          const text = subscriber.pendingAppend;
          subscriber.pendingAppend = '';
          return { kind: 'append', text, truncated: tail.truncated, running: true };
        });
        return Stream.fromEffectRepeat(nextFrame).pipe(
          Stream.filter((frame) => frame.kind !== 'append' || frame.text.length > 0),
          Stream.takeUntil((frame) => !frame.running),
        );
      }).pipe(
        Effect.mapError((cause) =>
          isCommandOutputError(cause)
            ? cause
            : new OrchestrationV2CommandOutputError({
                threadId: target.threadId,
                message: 'Failed to read command output.',
                cause,
              }),
        ),
      ),
    );

  return CommandOutputHub.of({ append, finish, background, subscribe });
});

export const layer: Layer.Layer<
  CommandOutputHub,
  never,
  EventSink.EventSinkV2 | ProjectionStore.ProjectionStoreV2
> = Layer.effect(CommandOutputHub, make);
