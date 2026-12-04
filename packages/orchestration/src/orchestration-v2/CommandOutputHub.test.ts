import { assert, describe, it } from '@effect/vitest';
import { ThreadId, TurnItemId } from '@consola/conversation';
import type {
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2StoredEvent,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import type * as Cause from 'effect/Cause';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Queue from 'effect/Queue';
import * as Stream from 'effect/Stream';

import * as CommandOutputHub from './CommandOutputHub.ts';
import * as EventSink from './EventSink.ts';
import * as ProjectionStore from './ProjectionStore.ts';

const TARGET = { threadId: ThreadId.make('thread-hub'), itemId: TurnItemId.make('item-hub') };
const AT = DateTime.makeUnsafe('2026-12-03T10:00:00Z');

const itemOf = (over: Record<string, unknown>) =>
  ({
    id: TARGET.itemId,
    threadId: TARGET.threadId,
    type: 'command_execution',
    status: 'running',
    input: 'pnpm dev',
    nativeItemRef: null,
    startedAt: AT,
    updatedAt: AT,
    ...over,
  }) as unknown as OrchestrationV2TurnItem;

const LEFT_RUNNING = itemOf({
  status: 'completed',
  output: 'Command running in background with ID: bash-1.',
});

/** The hub over a thread whose one item is `item`, and what stores the item's next state. */
const withHub = <A, E>(
  item: OrchestrationV2TurnItem,
  body: (
    hub: CommandOutputHub.CommandOutputHubShape,
    store: (next: OrchestrationV2TurnItem) => Effect.Effect<void>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const stored = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const layerHub = CommandOutputHub.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(EventSink.EventSinkV2)({
            latestSequence: () => Effect.succeed(0),
            stream: () => Stream.fromQueue(stored),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getTurnItem: () => Effect.succeed(item),
          }),
        ),
      ),
    );
    const store = (next: OrchestrationV2TurnItem) =>
      Queue.offer(stored, {
        sequence: 1,
        event: { type: 'turn-item.updated', payload: next },
      } as unknown as OrchestrationV2StoredEvent).pipe(Effect.asVoid);
    return yield* Effect.flatMap(CommandOutputHub.CommandOutputHub, (hub) => body(hub, store)).pipe(
      Effect.provide(layerHub),
    );
  });

/** A command that goes on, whose output a test prints, and how often it was read. */
const printing = Effect.gen(function* () {
  const lines = yield* Queue.unbounded<string, Cause.Done>();
  const read = { now: 0, times: 0 };
  return {
    read,
    print: (line: string) => Queue.offer(lines, line).pipe(Effect.asVoid),
    end: Queue.end(lines),
    output: Stream.suspend(() => {
      read.now += 1;
      read.times += 1;
      return Stream.fromQueue(lines);
    }).pipe(
      Stream.ensuring(
        Effect.sync(() => {
          read.now -= 1;
        }),
      ),
    ),
  };
});

/** Follows the command until it ends, into `seen`. */
const following = (
  hub: CommandOutputHub.CommandOutputHubShape,
  background?: 'alone' | 'after-result',
) =>
  Effect.gen(function* () {
    const seen: OrchestrationV2CommandOutputFrame[] = [];
    const fiber = yield* hub
      .subscribe({ ...TARGET, ...(background === undefined ? {} : { background }) })
      .pipe(
        Stream.runForEach((frame) =>
          Effect.sync(() => {
            seen.push(frame);
          }),
        ),
        Effect.forkChild,
      );
    return { seen, fiber };
  });

const until = (holds: () => boolean): Effect.Effect<void> =>
  Effect.suspend(() =>
    holds() ? Effect.void : Effect.sleep('10 millis').pipe(Effect.andThen(until(holds))),
  );

const shown = (frames: readonly OrchestrationV2CommandOutputFrame[]) =>
  frames.map((frame) => `${frame.kind} ${frame.running ? 'running' : 'ended'}: ${frame.text}`);

const RESULT = 'Command running in background with ID: bash-1.';

describe('a command that goes on after its item settled', () => {
  it.live('is read only while somebody follows it, and ends on what it printed', () =>
    withHub(LEFT_RUNNING, (hub) =>
      Effect.gen(function* () {
        const command = yield* printing;
        yield* hub.background({ ...TARGET, live: true, output: command.output });
        yield* Effect.sleep('30 millis');
        assert.equal(command.read.times, 0);

        yield* command.print('starting\n');
        const { seen, fiber } = yield* following(hub, 'alone');
        yield* until(() => shown(seen).join('').includes('starting'));
        yield* command.print('ready\n');
        yield* until(() => shown(seen).join('').includes('ready'));
        // A second one follows the same reading.
        const second = yield* following(hub, 'alone');
        yield* until(() => second.seen.length > 0);
        assert.equal(shown(second.seen)[0], 'replace running: starting\nready\n');
        assert.equal(command.read.times, 1);

        yield* command.print('bye\n');
        yield* command.end;
        yield* hub.background({ ...TARGET, live: false });
        yield* Fiber.join(fiber);
        assert.equal(shown(seen).at(-1), 'replace ended: starting\nready\nbye\n');
        assert.equal(command.read.now, 0);
      }),
    ),
  );

  it.live('is let go with the last who follows it, and read again by the next', () =>
    withHub(LEFT_RUNNING, (hub) =>
      Effect.gen(function* () {
        const command = yield* printing;
        yield* hub.background({ ...TARGET, live: true, output: command.output });
        const first = yield* following(hub, 'alone');
        yield* command.print('one\n');
        yield* until(() => shown(first.seen).join('').includes('one'));
        yield* Fiber.interrupt(first.fiber);
        yield* until(() => command.read.now === 0);
        // Nothing of the first reading is kept: the next starts from what it reads itself.
        yield* command.print('two\n');
        const second = yield* following(hub, 'alone');
        yield* until(() => shown(second.seen).join('').includes('two'));
        assert.notInclude(shown(second.seen).join(''), 'one');
        assert.equal(command.read.times, 2);
        yield* Fiber.interrupt(second.fiber);
      }),
    ),
  );

  it.live('is over at its settled item for whoever does not ask for more', () =>
    withHub(LEFT_RUNNING, (hub) =>
      Effect.gen(function* () {
        const command = yield* printing;
        yield* hub.background({ ...TARGET, live: true, output: command.output });
        const { seen, fiber } = yield* following(hub);
        yield* Fiber.join(fiber);
        assert.deepEqual(shown(seen), [`replace ended: ${RESULT}`]);
        assert.equal(command.read.times, 0);
      }),
    ),
  );

  it.live("shows its call's result at once, then what it prints under it", () =>
    withHub(LEFT_RUNNING, (hub) =>
      Effect.gen(function* () {
        const command = yield* printing;
        yield* hub.background({ ...TARGET, live: true, output: command.output });
        const { seen, fiber } = yield* following(hub, 'after-result');
        // Quiet so far, and it says its result all the same.
        yield* until(() => seen.length > 0);
        assert.equal(shown(seen)[0], `replace running: ${RESULT}\n`);
        yield* command.print('ready\n');
        yield* until(() => shown(seen).join('').includes('ready'));
        yield* command.end;
        yield* hub.background({ ...TARGET, live: false });
        yield* Fiber.join(fiber);
        assert.equal(shown(seen).at(-1), `replace ended: ${RESULT}\nready\n`);
      }),
    ),
  );

  it.live('goes on for who followed it before it was left running', () =>
    withHub(itemOf({}), (hub, store) =>
      Effect.gen(function* () {
        const command = yield* printing;
        yield* hub.append({ ...TARGET, chunk: 'starting\n' });
        const { seen, fiber } = yield* following(hub, 'alone');
        yield* until(() => seen.length === 1);
        // Read anew, from the last part of what it printed.
        yield* command.print('starting\n');
        yield* hub.background({ ...TARGET, live: true, output: command.output });
        yield* store(LEFT_RUNNING);
        yield* hub.finish(TARGET);
        yield* command.print('ready\n');
        yield* until(() => shown(seen).join('').includes('ready'));
        yield* command.end;
        yield* hub.background({ ...TARGET, live: false });
        yield* Fiber.join(fiber);
        assert.equal(shown(seen).at(-1), 'replace ended: starting\nready\n');
        assert.isFalse(shown(seen).some((frame) => frame.includes(RESULT)));
      }),
    ),
  );

  it.live("shows its item's own output to whoever asks once it has ended", () =>
    withHub(LEFT_RUNNING, (hub) =>
      Effect.gen(function* () {
        const command = yield* printing;
        yield* hub.background({ ...TARGET, live: true, output: command.output });
        yield* hub.background({ ...TARGET, live: false });
        const { seen, fiber } = yield* following(hub, 'alone');
        yield* Fiber.join(fiber);
        assert.deepEqual(shown(seen), [`replace ended: ${RESULT}`]);
      }),
    ),
  );

  it.live("follows a monitor, whose item is a tool's, only while it runs", () =>
    withHub(itemOf({ type: 'dynamic_tool', toolName: 'Monitor' }), (hub, store) =>
      Effect.gen(function* () {
        const refused = yield* hub
          .subscribe({ ...TARGET, background: 'alone' })
          .pipe(Stream.runDrain, Effect.flip);
        assert.equal(refused.message, 'No such command.');
        const command = yield* printing;
        yield* hub.background({ ...TARGET, live: true, output: command.output });
        const { seen, fiber } = yield* following(hub, 'alone');
        yield* command.print('line\n');
        yield* until(() => shown(seen).join('').includes('line'));
        // It may end before its item settles, and is over all the same.
        yield* command.end;
        yield* hub.background({ ...TARGET, live: false });
        yield* store(itemOf({ type: 'dynamic_tool', toolName: 'Monitor', status: 'completed' }));
        yield* Fiber.join(fiber);
        assert.deepEqual(shown(seen).at(-1), 'replace ended: line\n');
      }),
    ),
  );
});
