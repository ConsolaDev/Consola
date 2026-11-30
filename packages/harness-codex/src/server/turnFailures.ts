// What Codex's failures tell a turn's start. t3's server named them in its turn start
// (`orchestration-v2/ProviderTurnStartService.ts`); the orchestration names no harness (42.14),
// so the host hands these in as part of its `ProviderTurnFailures`.
import * as Predicate from 'effect/Predicate';

import { classifyCodexManagedError } from './CodexManagedErrors.ts';

/**
 * Whether `error` (one error, not its causes) is Codex's app server never answering a request it
 * may have acted on, so a retry could repeat it.
 */
export const codexOutcomeUnknown = (error: unknown): boolean =>
  Predicate.isTagged(error, 'CodexAppServerUnresponsiveError');

/** Codex's own code for a failure message it recognises (`invalid_encrypted_content`), if any. */
export const codexFailureCode = (message: string): string | undefined =>
  classifyCodexManagedError(message)?.code ?? undefined;
