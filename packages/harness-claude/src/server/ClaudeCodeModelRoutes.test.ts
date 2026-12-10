import { assert, describe, it } from '@effect/vitest';
import { ProviderInstanceId } from '@consola/conversation';
import type { ModelSelection } from '@consola/conversation';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Option from 'effect/Option';
import * as TestClock from 'effect/testing/TestClock';

import {
  hasCustomClaudeModelRoutingEnv,
  makeClaudeCodeModelRoutes,
} from './ClaudeCodeModelRoutes.ts';
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  resolveClaudeCatalogApiModelId,
} from './ClaudeModelCatalog.ts';

describe('Claude Code model routes', () => {
  it.effect(
    'a turn that starts before the first probe settles waits and then gets its routes',
    () =>
      Effect.gen(function* () {
        const haiku = {
          instanceId: ProviderInstanceId.make('claudeAgent'),
          model: 'claude-haiku-4-5',
        } satisfies ModelSelection;
        const routes = yield* makeClaudeCodeModelRoutes(
          () => Effect.succeed('same settings'),
          '/state',
        );
        const early = yield* routes
          .route(BUNDLED_CLAUDE_MODEL_CATALOG, '/project')
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* routes.record([
          { value: 'haiku', resolvedModel: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' },
        ]);
        yield* routes.settle;
        assert.strictEqual(
          resolveClaudeCatalogApiModelId(yield* Fiber.join(early), haiku),
          'haiku',
        );

        // A first check that never reaches the probe still releases waiting turns.
        const unprobed = yield* makeClaudeCodeModelRoutes(
          () => Effect.succeed('same settings'),
          '/state',
        );
        const waiting = yield* unprobed
          .route(BUNDLED_CLAUDE_MODEL_CATALOG, '/project')
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* unprobed.settle;
        assert.strictEqual(yield* Fiber.join(waiting), BUNDLED_CLAUDE_MODEL_CATALOG);

        const stuck = yield* makeClaudeCodeModelRoutes(
          () => Effect.succeed('same settings'),
          '/state',
        );
        const fallback = yield* stuck
          .route(BUNDLED_CLAUDE_MODEL_CATALOG, '/project')
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* TestClock.adjust('2 minutes');
        assert.strictEqual(yield* Fiber.join(fallback), BUNDLED_CLAUDE_MODEL_CATALOG);
        // Later turns, steers and effort changes do not wait for the stuck probe again.
        const later = yield* stuck
          .route(BUNDLED_CLAUDE_MODEL_CATALOG, '/project')
          .pipe(Effect.timeoutOption('1 second'), Effect.forkChild({ startImmediately: true }));
        yield* TestClock.adjust('1 second');
        assert.deepStrictEqual(yield* Fiber.join(later), Option.some(BUNDLED_CLAUDE_MODEL_CATALOG));
      }),
  );

  it.effect(
    'fast-paths direct first-party usage without blocking on an unsettled probe, then adopts routes once settled',
    () =>
      Effect.gen(function* () {
        const haiku = {
          instanceId: ProviderInstanceId.make('claudeAgent'),
          model: 'claude-haiku-4-5',
        } satisfies ModelSelection;
        const routes = yield* makeClaudeCodeModelRoutes(
          () => Effect.succeed('same settings'),
          '/state',
          { shouldWaitForFirstProbe: Effect.succeed(false) },
        );
        // Returns immediately even though the first probe has not settled.
        const fastPath = yield* routes.route(BUNDLED_CLAUDE_MODEL_CATALOG, '/project');
        assert.strictEqual(fastPath, BUNDLED_CLAUDE_MODEL_CATALOG);

        // Once the background probe finishes, subsequent turns still receive the recorded routes.
        yield* routes.record([
          { value: 'haiku', resolvedModel: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' },
        ]);
        yield* routes.settle;
        const routed = yield* routes.route(BUNDLED_CLAUDE_MODEL_CATALOG, '/project');
        assert.strictEqual(resolveClaudeCatalogApiModelId(routed, haiku), 'haiku');
      }),
  );

  it.effect(
    'fast-paths without waiting on the probe when launchSettings already override model settings',
    () =>
      Effect.gen(function* () {
        const routes = yield* makeClaudeCodeModelRoutes(
          () => Effect.succeed('same settings'),
          '/state',
          { shouldWaitForFirstProbe: Effect.succeed(true) },
        );
        const fastPath = yield* routes.route(BUNDLED_CLAUDE_MODEL_CATALOG, '/project', {
          env: { ANTHROPIC_MODEL: 'custom-model' },
        });
        assert.strictEqual(fastPath, BUNDLED_CLAUDE_MODEL_CATALOG);
      }),
  );

  it('detects custom model-routing environment variables', () => {
    assert.isFalse(hasCustomClaudeModelRoutingEnv({}));
    assert.isFalse(
      hasCustomClaudeModelRoutingEnv({
        ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
        CLAUDE_CODE_USE_BEDROCK: '0',
      }),
    );
    assert.isTrue(hasCustomClaudeModelRoutingEnv({ CLAUDE_CODE_USE_BEDROCK: '1' }));
    assert.isTrue(hasCustomClaudeModelRoutingEnv({ CLAUDE_CODE_USE_VERTEX: 'true' }));
    assert.isTrue(hasCustomClaudeModelRoutingEnv({ CLAUDE_CODE_USE_FOUNDRY: '1' }));
    assert.isTrue(
      hasCustomClaudeModelRoutingEnv({ ANTHROPIC_BASE_URL: 'https://gateway.example' }),
    );
    assert.isTrue(
      hasCustomClaudeModelRoutingEnv({
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'us.anthropic.claude-sonnet-4-6-v1:0',
      }),
    );
  });
});
