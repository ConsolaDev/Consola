import * as Schema from 'effect/Schema';
import { ProviderInstanceId, ThreadId } from '@consola/conversation';

export const BackgroundScope = Schema.Union([
  Schema.Struct({ type: Schema.Literal('server-config') }),
  Schema.Struct({
    type: Schema.Literal('provider-status'),
    instanceId: Schema.optionalKey(ProviderInstanceId),
  }),
  Schema.Struct({ type: Schema.Literal('vcs-status'), cwd: Schema.String }),
  Schema.Struct({ type: Schema.Literal('git-refs'), cwd: Schema.String }),
  Schema.Struct({ type: Schema.Literal('diagnostics') }),
  Schema.Struct({ type: Schema.Literal('thread'), threadId: ThreadId }),
]);
export type BackgroundScope = typeof BackgroundScope.Type;
