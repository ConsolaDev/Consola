import * as Context from 'effect/Context';
import type * as Effect from 'effect/Effect';

/**
 * The product events a harness records, as a port: Codex's managed ChatGPT sign-in records when
 * one starts and how it ended (t3's server recorded them through its `AnalyticsService`, whose
 * `record` this is). A harness reads it optionally (`Effect.serviceOption`), so a host that fills
 * none records nothing; the Consola host fills none.
 */
export class ProviderAnalytics extends Context.Service<
  ProviderAnalytics,
  {
    /** Whether the event was queued to send; false when telemetry is off. */
    readonly record: (
      event: string,
      properties?: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<boolean>;
  }
>()('@consola/harness-core/server/ProviderAnalytics') {}
