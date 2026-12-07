/**
 * A replayed fixture's conversation, drawn from a real host and sent to one. The global setup
 * starts `@consola/host`'s replay sessions (`testing/hostSession.ts`); here the page follows a
 * thread as an app does, with `conversation-client` over the page's own `WebSocket` and `fetch`,
 * and hands each state to the views. The test opens the connection, as the app's services would;
 * the timeline and the composer hold none.
 *
 * - The timeline's host already holds the fixture's message: the timeline draws it and the
 *   agent's answer.
 * - The composer's host holds no message yet: the person types the fixture's message into the
 *   composer and presses Enter, the composer's command runs through the conversation
 *   (`openLiveConversation`'s `command`, with `composerCommand`), and the turn is seen through to
 *   the agent's answer.
 */
import { EnvironmentId, ProviderInstanceId, ThreadId } from '@consola/conversation';
import {
  Connectivity,
  EnvironmentSupervisor,
  HostConnection,
  HostConnectionTarget,
  Wakeups,
} from '@consola/conversation-client/connection';
import { composerCommand } from '@consola/conversation-client/operations';
import { openLiveConversation } from '@consola/conversation-client/state/conversation';
import type { ConversationState } from '@consola/conversation-client/state/conversation';
import {
  followThread,
  initialConversationThreadState,
} from '@consola/conversation-client/state/thread';
import type { ConversationThreadState } from '@consola/conversation-client/state/thread';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Socket from 'effect/socket/Socket';
import { useEffect, useState } from 'react';
import { describe, expect, inject, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';

import { ConversationComposer } from './composer/ConversationComposer.tsx';
import type { ComposerCommandRunner } from './composer/runner.ts';
import { COMPOSER_HOST_KEY, HOST_SESSION_KEY } from './testing/hostSessionKey.ts';
import type { ProvidedComposerHost, ProvidedHost } from './testing/hostSessionKey.ts';
import { render } from './testing/render.tsx';
import { ConversationTimeline } from './timeline/ConversationTimeline.tsx';

/** What the `simple` fixture's Claude answers (`claude_transcript.ndjson`). */
const ASSISTANT_TEXT = 'fixture simple ok';

const provided = inject as unknown as <A>(key: string) => A;
const host = provided<ProvidedHost>(HOST_SESSION_KEY);
const composerHost = provided<ProvidedComposerHost>(COMPOSER_HOST_KEY);

const clientLayer = (target: ProvidedHost) =>
  EnvironmentSupervisor.layer(
    new HostConnectionTarget({
      environmentId: EnvironmentId.make(target.sessionId),
      label: "Sprocket's host",
    }),
  ).pipe(
    Layer.provide(
      HostConnection.layerWebSocket({
        httpBaseUrl: target.httpBaseUrl,
        pass: Effect.succeed(target.pass),
      }),
    ),
    Layer.provide(
      Layer.mergeAll(
        Connectivity.layerUnknown,
        Wakeups.layerNone,
        Socket.layerWebSocketConstructorGlobal,
        FetchHttpClient.layer,
      ),
    ),
  );

/** What an app's services do: follow the thread, and hand each state to the view. */
function FollowedConversation({ target }: { readonly target: ProvidedHost }) {
  const threadId = ThreadId.make(target.sessionId);
  const [state, setState] = useState<ConversationThreadState>(() =>
    initialConversationThreadState(threadId),
  );
  useEffect(() => {
    const follow = Effect.gen(function* () {
      const thread = yield* followThread(threadId);
      yield* SubscriptionRef.changes(thread.state).pipe(
        Stream.runForEach((next) => Effect.sync(() => setState(next))),
      );
    }).pipe(Effect.scoped, Effect.provide(clientLayer(target)));
    const fiber = Effect.runFork(follow);
    return () => {
      Effect.runFork(Fiber.interrupt(fiber));
    };
  }, [target, threadId]);
  return (
    <ConversationTimeline
      error={state.error}
      projection={state.stream.projection}
      status={state.status}
    />
  );
}

/**
 * What an app's services do for a live session it can write to: open the conversation, hand its
 * state to both views, and run the composer's commands through it.
 */
function WrittenConversation({ target }: { readonly target: ProvidedComposerHost }) {
  const threadId = ThreadId.make(target.sessionId);
  const [state, setState] = useState<ConversationState | null>(null);
  const [runCommand, setRunCommand] = useState<ComposerCommandRunner | null>(null);
  useEffect(() => {
    const runtime = ManagedRuntime.make(
      Layer.merge(clientLayer(target), SecureRandom.layerWebCrypto),
    );
    const open = Effect.gen(function* () {
      // The session runs through the test: its record is never read.
      const conversation = yield* openLiveConversation(threadId, {
        source: { read: Effect.never },
      });
      const run: ComposerCommandRunner = (command) =>
        runtime.runPromise(conversation.command(composerCommand(command)));
      setRunCommand(() => run);
      yield* SubscriptionRef.changes(conversation.state).pipe(
        Stream.runForEach((next) => Effect.sync(() => setState(next))),
      );
    }).pipe(Effect.scoped);
    runtime.runFork(open);
    return () => {
      void runtime.dispose();
    };
  }, [target, threadId]);
  const projection = state?.stream.projection ?? null;
  return (
    <>
      <ConversationTimeline
        error={null}
        projection={projection}
        status={state?.thread ?? undefined}
      />
      {runCommand === null ? null : (
        <ConversationComposer
          modelSelection={{
            instanceId: ProviderInstanceId.make(target.modelSelection.instanceId),
            model: target.modelSelection.model,
          }}
          phase={state?.phase}
          projection={projection}
          runCommand={runCommand}
          status={state?.thread}
          threadId={threadId}
        />
      )}
    </>
  );
}

const kindText = (container: HTMLElement, kind: string) =>
  container.querySelector(`[data-item-kind="${kind}"]`)?.textContent ?? '';

describe('a replay host', () => {
  it("draws a replayed fixture's conversation, followed from its host", async () => {
    const { container } = await render(<FollowedConversation target={host} />);
    await expect
      .poll(() => kindText(container, 'assistant_message'), { timeout: 30_000 })
      .toContain(ASSISTANT_TEXT);
    expect(container.querySelector('[data-item-kind="user_message"]')).not.toBeNull();
    // Live: no status line once the thread has caught up.
    await expect.poll(() => container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('[data-unknown-item]')).toBeNull();
  });

  it("sends the fixture's message from the composer, and sees the turn through", async () => {
    const { container } = await render(<WrittenConversation target={composerHost} />, {
      height: 800,
    });
    await expect
      .poll(() => container.querySelector('textarea'), { timeout: 30_000 })
      .not.toBeNull();
    const box = container.querySelector('textarea') as HTMLTextAreaElement;
    const send = () =>
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Send');
    await userEvent.fill(box, composerHost.text);
    // Sending waits for the thread's first projection.
    await expect
      .poll(() => send()?.getAttribute('aria-disabled'), { timeout: 30_000 })
      .toBe('false');
    await userEvent.keyboard('{Enter}');

    await expect
      .poll(() => kindText(container, 'assistant_message'), { timeout: 30_000 })
      .toContain(ASSISTANT_TEXT);
    expect(kindText(container, 'user_message')).toContain(composerHost.text);
    expect(box.value).toBe('');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    // The turn ends: nothing to stop, and the next message would start a turn of its own.
    await expect
      .poll(
        () =>
          [...container.querySelectorAll('button')]
            .map((button) => button.textContent)
            .filter((name) => name !== 'Copy message'),
        { timeout: 30_000 },
      )
      .toEqual(['Send']);
  });
});
