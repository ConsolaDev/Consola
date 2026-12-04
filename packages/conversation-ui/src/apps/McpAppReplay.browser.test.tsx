/**
 * An MCP app from a real host, end to end (42.42, CON-210): the global setup's third replay host
 * (`testing/hostSession.ts`) replays t3's `claude_mcp_tool_presentation` fixture with a stand-in
 * MCP server whose scrape names a `ui://` document (`testing/replayApp.ts`' `REPLAY_APP`). Claude's
 * adapter captures the document through the CLI's MCP connection, the orchestration saves it with
 * its policy, the tests' server of app documents serves the saved copy on an origin of its own, and
 * the page follows the thread with `conversation-client`, as an app's services do, running the
 * frame's commands with `mcpAppCommand` through the conversation. The app's read-only call goes
 * through the host to its own server and back; a tool hidden from it is refused. The fixture's
 * message is sent as the test starts (`testing/appMessage.ts`): the call needs Claude's session,
 * which the host lets go two minutes after the turn ends.
 */
import { EnvironmentId, ThreadId } from '@consola/conversation';
import {
  Connectivity,
  EnvironmentSupervisor,
  HostConnection,
  HostConnectionTarget,
  Wakeups,
} from '@consola/conversation-client/connection';
import { openLiveConversation } from '@consola/conversation-client/state/conversation';
import type { ConversationState } from '@consola/conversation-client/state/conversation';
import { mcpAppCommand } from '@consola/conversation-client/state/mcp-apps';
import type { McpAppCommand } from '@consola/conversation-client/state/mcp-apps';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Socket from 'effect/socket/Socket';
import { useEffect, useState } from 'react';
import { describe, expect, inject, it } from 'vite-plus/test';
import { page, server } from 'vite-plus/test/browser';

import { APP_HOST_KEY } from '../testing/hostSessionKey.ts';
import type { ProvidedAppHost } from '../testing/hostSessionKey.ts';
import { render } from '../testing/render.tsx';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import type { ConversationAppHost, McpAppCommandRunner } from './appHost.ts';

const provided = inject as unknown as <A>(key: string) => A;
const host = provided<ProvidedAppHost>(APP_HOST_KEY);

type AppMessageCommands = { sendAppMessage(): Promise<void> };
const appMessageCommands = server.commands as unknown as AppMessageCommands;

const clientLayer = EnvironmentSupervisor.layer(
  new HostConnectionTarget({
    environmentId: EnvironmentId.make(host.sessionId),
    label: "Sprocket's host",
  }),
).pipe(
  Layer.provide(
    HostConnection.layerWebSocket({
      httpBaseUrl: host.httpBaseUrl,
      pass: Effect.succeed(host.pass),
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

/** What the app said, as `key: value` lines (`testing/apps.ts`' `report`), in its context. */
const said: string[] = [];
const recordReport = (command: McpAppCommand) => {
  if (command.type !== 'update-model-context') return;
  for (const block of command.input.content ?? []) {
    if (typeof block === 'object' && block !== null && 'text' in block) {
      if (typeof block.text === 'string') said.push(block.text);
    }
  }
};

/** What an app's services do: follow the conversation, and run its apps' commands through it. */
function ConversationWithApps() {
  const threadId = ThreadId.make(host.sessionId);
  const [state, setState] = useState<ConversationState | null>(null);
  const [appHost, setAppHost] = useState<ConversationAppHost | undefined>(undefined);
  useEffect(() => {
    const runtime = ManagedRuntime.make(Layer.merge(clientLayer, SecureRandom.layerWebCrypto));
    const open = Effect.gen(function* () {
      const conversation = yield* openLiveConversation(threadId, {
        source: { read: Effect.never },
      });
      const run = ((command: McpAppCommand) => {
        recordReport(command);
        return runtime.runPromise(conversation.command(mcpAppCommand(command)));
      }) as McpAppCommandRunner;
      setAppHost({
        documentUrl: (app) => `${host.appDocumentsOrigin}/saved/${app.attachmentId}`,
        run,
        pageOrigin: window.location.origin,
      });
      yield* SubscriptionRef.changes(conversation.state).pipe(
        Stream.runForEach((next) => Effect.sync(() => setState(next))),
      );
    }).pipe(Effect.scoped);
    runtime.runFork(open);
    return () => {
      void runtime.dispose();
    };
  }, [threadId]);
  return (
    <ConversationTimeline
      projection={state?.stream.projection ?? null}
      error={null}
      appHost={appHost}
    />
  );
}

describe("a Claude tool's ui:// document, replayed", () => {
  it('is captured, saved, drawn, and its call goes through its own server and back', async () => {
    await appMessageCommands.sendAppMessage();
    const { container } = await render(<ConversationWithApps />, { height: 1600 });
    const drawn = page.getByTitle('The claude.ai Firecrawl app');
    await expect.element(drawn, { timeout: 60_000 }).toBeInTheDocument();
    expect(
      container.querySelector('[data-mcp-app="claude.ai Firecrawl.firecrawl_scrape"]'),
    ).not.toBeNull();
    // The map names no document, so it is a plain row.
    expect(container.textContent).toContain('firecrawl_map');
    // The app's context goes to the real host too, which keeps it as the app's.
    const heard = () => [...said];
    for (const line of [
      'host: consola',
      'tool result: received',
      'map: mcp__claude_ai_Firecrawl__firecrawl_map',
      'hidden refused: This app cannot call that tool.',
    ]) {
      await expect.poll(heard, { timeout: 30_000 }).toContain(line);
    }
  });
});
