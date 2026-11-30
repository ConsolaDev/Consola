import type { ProviderDriverKind } from '@consola/conversation';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';

/**
 * When a turn stopped on a usage limit from an endpoint that pools accounts (a usage hub), when
 * the pool recovers. t3's server filled it from its usage hubs (`UsageLimitSources`, CLIProxyAPI's
 * accounts), which the orchestration does not carry: no host composes them. By default no reset
 * is known, and the turn's own limit says when.
 */
export class UsageLimitResetFallback extends Context.Reference<{
  readonly resetAt: (
    driver: ProviderDriverKind,
    endpoint: string,
    model: string | null,
  ) => Effect.Effect<string | null>;
}>('@consola/orchestration/usage/UsageLimitResetFallback', {
  defaultValue: () => ({ resetAt: () => Effect.succeed(null) }),
}) {}
