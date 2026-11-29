import * as Context from 'effect/Context';
import type * as Digest from 'effect/crypto/Digest';
import * as Effect from 'effect/Effect';
import type * as HttpClient from 'effect/http/HttpClient';
import * as Layer from 'effect/Layer';

import type { CursorCredentialSource } from './accountCache.ts';
import { makeCursorAccountUsageReader } from './accountUsage.ts';
import type { CursorAccountUsageReadResult } from './accountUsage.ts';

export class CursorAccountReader extends Context.Service<
  CursorAccountReader,
  {
    readonly read: (
      credentialSource: CursorCredentialSource,
      sinceMs: number,
      untilMs: number,
    ) => Effect.Effect<CursorAccountUsageReadResult>;
  }
>()('@consola/harness-cursor/server/CursorAccountReader') {}

export const layer = Layer.effect(
  CursorAccountReader,
  Effect.gen(function* () {
    const context = yield* Effect.context<Digest.Digest | HttpClient.HttpClient>();
    const read = yield* makeCursorAccountUsageReader;
    return CursorAccountReader.of({
      read: Effect.fn('CursorAccountReader.read')(function (credentialSource, sinceMs, untilMs) {
        return read(credentialSource, sinceMs, untilMs).pipe(Effect.provideContext(context));
      }),
    });
  }),
);
