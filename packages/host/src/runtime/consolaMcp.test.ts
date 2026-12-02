import { ProviderInstanceId, ThreadId } from '@consola/conversation';
import * as McpSessionRegistry from '@consola/orchestration/mcp/McpSessionRegistry.ts';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as TestClock from 'effect/testing/TestClock';
import { describe, expect, it } from 'vite-plus/test';
import {
  AGENT_RUN_CAPABILITIES,
  makeConsolaMcp,
  PORT_WAIT,
  SESSION_CAPABILITIES,
} from './consolaMcp.ts';

const request = {
  threadId: ThreadId.make('session-sprocket-catalog'),
  providerInstanceId: ProviderInstanceId.make('harness-claude'),
};

describe('Consola MCP credentials', () => {
  it('fail in words, never hang, when the host never serves /mcp', async () => {
    const exit = await Effect.gen(function* () {
      const mcp = yield* makeConsolaMcp(SESSION_CAPABILITIES);
      const registry = yield* McpSessionRegistry.McpSessionRegistry.pipe(Effect.provide(mcp.layer));
      const issuing = yield* registry.issue(request).pipe(Effect.forkChild);
      yield* TestClock.adjust(PORT_WAIT);
      return yield* Fiber.await(issuing);
    }).pipe(Effect.provide(TestClock.layer()), Effect.scoped, Effect.runPromise);
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.pretty(exit.cause)).toContain('the host never listened for /mcp');
    }
  });

  it('issue a credential for the port once the host listens', async () => {
    const config = await Effect.gen(function* () {
      const mcp = yield* makeConsolaMcp(SESSION_CAPABILITIES);
      const registry = yield* McpSessionRegistry.McpSessionRegistry.pipe(Effect.provide(mcp.layer));
      const issuing = yield* registry.issue(request).pipe(Effect.forkChild);
      yield* mcp.setPort(7420);
      return (yield* Fiber.join(issuing)).config;
    }).pipe(Effect.scoped, Effect.runPromise);
    expect(config.endpoint).toBe('http://127.0.0.1:7420/mcp');
    expect(config.authorizationHeader).toMatch(/^Bearer \S{43}$/);
  });

  it("carry each thread's other servers, and say its CLI loads no other, for a program that gives them", async () => {
    const tracker = {
      url: 'https://relay.sprocket.dev/mcp/tracker',
      headers: { Authorization: 'Bearer relay-run-token' },
    };
    const issued = await Effect.gen(function* () {
      const mcp = yield* makeConsolaMcp(AGENT_RUN_CAPABILITIES, {
        serversOf: (threadId) => (threadId === request.threadId ? { tracker } : {}),
      });
      const registry = yield* McpSessionRegistry.McpSessionRegistry.pipe(Effect.provide(mcp.layer));
      yield* mcp.setPort(7420);
      const mine = (yield* registry.issue(request)).config;
      const other = (yield* registry.issue({ ...request, threadId: ThreadId.make('another') }))
        .config;
      return { mine, other };
    }).pipe(Effect.scoped, Effect.runPromise);
    expect(issued.mine).toMatchObject({ servers: { tracker }, onlyTheseServers: true });
    expect(issued.other).toMatchObject({ servers: {}, onlyTheseServers: true });
  });

  it('carry no other server, and leave the CLI its own, for a program that gives none', async () => {
    const config = await Effect.gen(function* () {
      const mcp = yield* makeConsolaMcp(SESSION_CAPABILITIES);
      const registry = yield* McpSessionRegistry.McpSessionRegistry.pipe(Effect.provide(mcp.layer));
      yield* mcp.setPort(7420);
      return (yield* registry.issue(request)).config;
    }).pipe(Effect.scoped, Effect.runPromise);
    expect(config).not.toHaveProperty('servers');
    expect(config).not.toHaveProperty('onlyTheseServers');
  });
});
