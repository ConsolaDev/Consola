/**
 * A replayed fixture's conversation, drawn from a real host: the global setup starts
 * `@consola/host`'s replay session and sends the `simple` fixture's message
 * (`testing/hostSession.ts`); here the page follows the thread as an app does, with
 * `conversation-client` over the page's own `WebSocket` and `fetch`, and hands each state to
 * the timeline, which draws the person's message and the agent's answer. The test opens the
 * connection, as the app's services would; the timeline holds none.
 */
import { EnvironmentId, ThreadId } from '@consola/conversation';
import {
  Connectivity,
  EnvironmentSupervisor,
  HostConnection,
  HostConnectionTarget,
  Wakeups,
} from '@consola/conversation-client/connection';
import {
  followThread,
  initialConversationThreadState,
} from '@consola/conversation-client/state/thread';
import type { ConversationThreadState } from '@consola/conversation-client/state/thread';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Socket from 'effect/socket/Socket';
import { useEffect, useState } from 'react';
import { expect, inject, it } from 'vite-plus/test';

import { HOST_SESSION_KEY } from './testing/hostSessionKey.ts';
import type { ProvidedHost } from './testing/hostSessionKey.ts';
import { render } from './testing/render.tsx';
import { ConversationTimeline } from './timeline/ConversationTimeline.tsx';

/** What the `simple` fixture's Claude answers (`claude_transcript.ndjson`). */
const ASSISTANT_TEXT = 'fixture simple ok';

const host = (inject as unknown as (key: string) => ProvidedHost)(HOST_SESSION_KEY);

const clientLayer = (provided: ProvidedHost) =>
  EnvironmentSupervisor.layer(
    new HostConnectionTarget({
      environmentId: EnvironmentId.make(provided.sessionId),
      label: "Sprocket's host",
    }),
  ).pipe(
    Layer.provide(
      HostConnection.layerWebSocket({
        httpBaseUrl: provided.httpBaseUrl,
        pass: Effect.succeed(provided.pass),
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
function FollowedConversation({ provided }: { readonly provided: ProvidedHost }) {
  const threadId = ThreadId.make(provided.sessionId);
  const [state, setState] = useState<ConversationThreadState>(() =>
    initialConversationThreadState(threadId),
  );
  useEffect(() => {
    const follow = Effect.gen(function* () {
      const thread = yield* followThread(threadId);
      yield* SubscriptionRef.changes(thread.state).pipe(
        Stream.runForEach((next) => Effect.sync(() => setState(next))),
      );
    }).pipe(Effect.scoped, Effect.provide(clientLayer(provided)));
    const fiber = Effect.runFork(follow);
    return () => {
      Effect.runFork(Fiber.interrupt(fiber));
    };
  }, [provided, threadId]);
  return (
    <ConversationTimeline
      error={state.error}
      projection={state.stream.projection}
      status={state.status}
    />
  );
}

it("draws a replayed fixture's conversation, followed from its host", async () => {
  const { container } = await render(<FollowedConversation provided={host} />);
  await expect
    .poll(
      () => container.querySelector('[data-item-kind="assistant_message"]')?.textContent ?? '',
      {
        timeout: 30_000,
      },
    )
    .toContain(ASSISTANT_TEXT);
  expect(container.querySelector('[data-item-kind="user_message"]')).not.toBeNull();
  // Live: no status line once the thread has caught up.
  await expect.poll(() => container.querySelector('[role="status"]')).toBeNull();
  expect(container.querySelector('[data-unknown-item]')).toBeNull();
});
