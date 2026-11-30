import type { EnvironmentId } from '@consola/conversation';
import * as Context from 'effect/Context';
import type * as Effect from 'effect/Effect';

/**
 * Which environment (one server's install) a harness runs in, as a port. Codex's ChatGPT sign-in
 * names it to OpenAI and its token listener names its socket after it. The server fills it with
 * the id it keeps on disk (`environment/ServerEnvironment.ts` `layerIdentity`).
 */
export class ServerEnvironmentIdentity extends Context.Service<
  ServerEnvironmentIdentity,
  {
    readonly getEnvironmentId: Effect.Effect<EnvironmentId>;
  }
>()('@consola/harness-core/server/ServerEnvironment/ServerEnvironmentIdentity') {}
