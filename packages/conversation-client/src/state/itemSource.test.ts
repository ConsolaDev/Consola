/**
 * What a row reads once it is opened, over a session that answers what each test says: an item,
 * a command's output and an image, then the three as an app holds them (`makeItemSource`), which
 * stop when the view, the app or the session does.
 */
import {
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  TurnItemId,
} from '@consola/conversation';
import type { OrchestrationV2CommandOutputFrame } from '@consola/conversation';
import {
  TURN_ITEM_IMAGE_WS_METHODS,
  TurnItemImageError,
} from '@consola/conversation/turnItemImage';
import type { TurnItemImageInput } from '@consola/conversation/turnItemImage';
import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Option from 'effect/Option';
import * as Queue from 'effect/Queue';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import { vi } from 'vite-plus/test';

import { AVAILABLE_CONNECTION_STATE, HostConnectionTarget } from '../connection/model.ts';
import type { PreparedConnection, SupervisorConnectionState } from '../connection/model.ts';
import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import type { RpcSession } from '../rpc/session.ts';
import { openLiveConversation } from './conversation.ts';
import type { Conversation } from './conversation.ts';
import {
  followCommandOutput,
  makeItemSource,
  readTurnItem,
  readTurnItemImage,
} from './itemSource.ts';
import type { CommandOutputUpdate } from './itemSource.ts';

const threadId = ThreadId.make('session-sprocket');
const ref = { threadId, itemId: TurnItemId.make('item-sprocket-command') };
const NOT_OFFERED = { _tag: 'NotOfferedByHost', message: 'This host does not offer it.' };

type Client = Record<string, (input: never) => unknown>;

/** A supervisor whose session answers with `client`. */
const layerSession = (client: Client) =>
  Layer.effect(
    EnvironmentSupervisor.EnvironmentSupervisor,
    Effect.gen(function* () {
      return EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: new HostConnectionTarget({
          environmentId: EnvironmentId.make('session-sprocket'),
          label: "Sprocket's host",
        }),
        state: yield* SubscriptionRef.make<SupervisorConnectionState>({
          ...AVAILABLE_CONNECTION_STATE,
          desired: true,
          phase: 'connected',
        }),
        session: yield* SubscriptionRef.make(Option.some({ client } as unknown as RpcSession)),
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      });
    }),
  );

const frame = (
  kind: OrchestrationV2CommandOutputFrame['kind'],
  text: string,
  running = true,
): OrchestrationV2CommandOutputFrame => ({ kind, text, truncated: false, running });

describe('readTurnItem', () => {
  it.effect('reads one item whole, by its thread and id alone', () =>
    Effect.gen(function* () {
      const asked: unknown[] = [];
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: (input: unknown) =>
          Effect.sync(() => {
            asked.push(input);
            return { item: null };
          }),
      };
      // Whatever else a view's row carries stays with the view.
      const row = { ...ref, path: '/srv/catalog-portal/a.png' };
      expect(yield* readTurnItem(row).pipe(Effect.provide(layerSession(client)))).toBeNull();
      expect(asked).toEqual([ref]);
    }),
  );
});

describe('followCommandOutput', () => {
  it.effect('answers the output as it grows, and ends with its final output', () =>
    Effect.gen(function* () {
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: () =>
          Stream.make(
            frame('replace', 'one\n'),
            frame('append', 'two\n'),
            frame('replace', 'one\ntwo\nthree\n', false),
            frame('append', 'never seen'),
          ),
      };
      const views = yield* followCommandOutput(ref).pipe(
        Stream.runCollect,
        Effect.provide(layerSession(client)),
      );
      expect(views.map((view) => [view.output.text, view.running])).toEqual([
        ['one\n', true],
        ['one\ntwo\n', true],
        ['one\ntwo\nthree\n', false],
      ]);
    }),
  );

  it.effect('says so when the host streams no output', () =>
    Effect.gen(function* () {
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: () => Stream.die(NOT_OFFERED),
      };
      const error = yield* followCommandOutput(ref).pipe(
        Stream.runDrain,
        Effect.flip,
        Effect.provide(layerSession(client)),
      );
      expect(error.message).toBe('This conversation does not show output as it runs.');
    }),
  );
});

describe('readTurnItemImage', () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const reading = (answer: (input: TurnItemImageInput) => unknown) =>
    readTurnItemImage(ref, { kind: 'output', index: 1 }).pipe(
      Effect.provide(layerSession({ [TURN_ITEM_IMAGE_WS_METHODS.read]: answer })),
    );

  it.effect('puts an image together from its chunks', () =>
    Effect.gen(function* () {
      const asked: TurnItemImageInput[] = [];
      const read = yield* reading((input) =>
        Effect.sync(() => {
          asked.push(input);
          const data = png.subarray(input.offset, input.offset + 3);
          return { data, mimeType: 'image/png', sizeBytes: png.length };
        }),
      );
      expect(read).toEqual({ bytes: png, mimeType: 'image/png' });
      expect(asked).toEqual(
        [0, 3, 6].map((offset) => ({ ...ref, image: { kind: 'output', index: 1 }, offset })),
      );
    }),
  );

  it.effect('answers none for no such image, and for a host that hands out none', () =>
    Effect.gen(function* () {
      const none = new TurnItemImageError({ reason: 'not-found', message: 'No such image.' });
      expect(yield* reading(() => Effect.fail(none))).toBeUndefined();
      expect(yield* reading(() => Effect.die(NOT_OFFERED))).toBeUndefined();
      expect(
        yield* reading(() => Effect.die('Unknown request tag: turnItems.readImage')),
      ).toBeUndefined();
    }),
  );

  it.effect("fails for the host's own failure, and for a file that changed meanwhile", () =>
    Effect.gen(function* () {
      const failed = new TurnItemImageError({ reason: 'failed', message: 'It could not.' });
      const refusal = yield* reading(() => Effect.fail(failed)).pipe(Effect.flip);
      expect(refusal.message).toBe('It could not.');
      for (const second of [
        { data: png.subarray(3), mimeType: 'image/png', sizeBytes: 9 },
        { data: png.subarray(3), mimeType: 'image/gif', sizeBytes: 7 },
        { data: png, mimeType: 'image/png', sizeBytes: 7 },
      ]) {
        const changed = yield* reading(({ offset }) =>
          Effect.succeed(
            offset === 0
              ? { data: png.subarray(0, 3), mimeType: 'image/png', sizeBytes: 7 }
              : second,
          ),
        ).pipe(Effect.flip);
        expect(changed.message).toBe('The image changed while it was read.');
      }
    }),
  );
});

describe('makeItemSource', () => {
  /** An app's conversation on a session whose commands print what `print` is given. */
  const openApp = async (client: Client = {}) => {
    let following = 0;
    const frames = Effect.runSync(Queue.unbounded<OrchestrationV2CommandOutputFrame>());
    const runtime = ManagedRuntime.make(
      layerSession({
        [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: () => Stream.never,
        [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: () =>
          Stream.unwrap(
            Effect.gen(function* () {
              following += 1;
              yield* Effect.addFinalizer(() => Effect.sync(() => (following -= 1)));
              return Stream.fromQueue(frames);
            }),
          ),
        ...client,
      }),
    );
    let opened: (conversation: Conversation) => void = () => {};
    const conversation = new Promise<Conversation>((resolve) => {
      opened = resolve;
    });
    runtime.runFork(
      Effect.gen(function* () {
        const live = yield* openLiveConversation(threadId, {
          source: { read: Effect.succeed({ state: 'none' }) },
        });
        opened(live);
        return yield* Effect.never;
      }).pipe(Effect.scoped),
    );
    const updates: CommandOutputUpdate[] = [];
    return {
      runtime,
      conversation: await conversation,
      source: makeItemSource(
        { conversation, run: (effect, options) => runtime.runPromise(effect, options) },
        { commandOutput: true },
      ),
      following: () => following,
      print: (text: string) => Effect.runSync(Queue.offer(frames, frame('append', text))),
      updates,
      texts: () => updates.flatMap((update) => ('view' in update ? [update.view.output.text] : [])),
      errors: () => updates.flatMap((update) => ('error' in update ? [update.error] : [])),
      onChange: (update: CommandOutputUpdate) => updates.push(update),
    };
  };

  it('follows a command until the view stops it, and then tells nothing more', async () => {
    const app = await openApp();
    const stop = app.source.commandOutput?.(ref, app.onChange);
    app.print('one\n');
    await vi.waitFor(() => expect(app.texts()).toEqual(['one\n']));
    expect(app.following()).toBe(1);
    stop?.();
    app.print('two\n');
    await vi.waitFor(() => expect(app.following()).toBe(0));
    expect(app.updates).toHaveLength(1);
    await app.runtime.dispose();
  });

  it('stops a command no one had begun to follow yet', async () => {
    const app = await openApp();
    const told: CommandOutputUpdate[] = [];
    app.source.commandOutput?.(ref, (update) => told.push(update))();
    // One that came after it is followed, so the first would be by then.
    app.source.commandOutput?.(ref, app.onChange);
    await vi.waitFor(() => expect(app.following()).toBeGreaterThan(0));
    app.print('one\n');
    await vi.waitFor(() => expect(app.texts()).toEqual(['one\n']));
    expect(app.following()).toBe(1);
    expect(told).toEqual([]);
    await app.runtime.dispose();
  });

  it('stops with the app, which closes its runtime', async () => {
    const app = await openApp();
    app.source.commandOutput?.(ref, app.onChange);
    await vi.waitFor(() => expect(app.following()).toBe(1));
    await app.runtime.dispose();
    expect(app.following()).toBe(0);
  });

  it("stops once the session has ended, in the conversation's words, and reads nothing after", async () => {
    const app = await openApp({
      [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: () => Effect.succeed({ item: null }),
    });
    expect(await app.source.item(ref)).toBeNull();
    app.source.commandOutput?.(ref, app.onChange);
    await vi.waitFor(() => expect(app.following()).toBe(1));
    await app.runtime.runPromise(app.conversation.ended);
    await vi.waitFor(() => expect(app.errors()).toEqual([expect.stringContaining('has ended')]));
    expect(app.following()).toBe(0);
    await expect(app.source.item(ref)).rejects.toThrow('has ended');
    await expect(app.source.image(ref, { kind: 'viewed' })).rejects.toThrow('has ended');
    await app.runtime.dispose();
  });

  it('answers an image as a blob of its type, and none as undefined', async () => {
    const app = await openApp({
      [TURN_ITEM_IMAGE_WS_METHODS.read]: ({ image }: TurnItemImageInput) =>
        image.kind === 'viewed'
          ? Effect.succeed({ data: Uint8Array.of(1, 2), mimeType: 'image/webp', sizeBytes: 2 })
          : Effect.fail(new TurnItemImageError({ reason: 'not-found', message: 'None.' })),
    });
    const blob = await app.source.image(ref, { kind: 'viewed' });
    expect([blob?.type, blob?.size]).toEqual(['image/webp', 2]);
    expect(await app.source.image(ref, { kind: 'output', index: 0 })).toBeUndefined();
    await app.runtime.dispose();
  });

  it('follows no output for a host that streams none', async () => {
    const app = await openApp();
    const source = makeItemSource(
      { conversation: Promise.resolve(app.conversation), run: app.runtime.runPromise },
      { commandOutput: false },
    );
    expect(source.commandOutput).toBeUndefined();
    await app.runtime.dispose();
  });
});
