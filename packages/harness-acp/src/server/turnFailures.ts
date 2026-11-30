// What an ACP agent's failures tell a turn's start. t3's server named the ACP request error in its
// turn start (`orchestration-v2/ProviderTurnStartService.ts`); the orchestration names no harness
// (42.14), so the host hands this in, from the ACP harnesses it registers, as part of its
// `ProviderTurnFailures`.
import * as EffectAcpErrors from '@consola/acp-protocol/errors';
import * as Schema from 'effect/Schema';

// An ACP agent that restarted under a loaded thread reloads its session when the turn starts,
// before any prompt.
const NATIVE_SESSION_LOAD_METHODS: ReadonlySet<unknown> = new Set([
  'session/load',
  'session/resume',
]);

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

/**
 * Whether `error` (one error, not its causes) is an ACP agent failing to reload its native
 * session: a failed resume that surfaced after the run began.
 */
export const acpNativeSessionLoadFailed = (error: unknown): boolean =>
  isAcpRequestError(error) && NATIVE_SESSION_LOAD_METHODS.has(error.method);
