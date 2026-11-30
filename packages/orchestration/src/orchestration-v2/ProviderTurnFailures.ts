import * as Context from 'effect/Context';

/**
 * What only a harness knows about its own failures, which a turn's start reads to decide whether
 * a failed turn can be retried, or must be reported as one whose outcome is unknown. t3's server
 * named them itself (Claude's refusals, Codex's unresponsive app server and its failure codes, an
 * ACP agent's failed session reload); the orchestration names no harness, so the host fills this
 * from the harnesses it registers. By default no failure is known: a turn is never taken as
 * refused before its prompt, and nothing is taken as an unknown outcome.
 *
 * Each predicate reads one error. The turn start walks an error's `cause` chain itself.
 */
export interface ProviderTurnFailuresShape {
  /** The harness refused the turn before it read the prompt, so it never received it. */
  readonly refusedBeforePrompt: (error: unknown) => boolean;
  /** The harness may have acted on a request it never answered, so a retry could repeat it. */
  readonly outcomeUnknown: (error: unknown) => boolean;
  /** Reloading the harness's native session failed: a failed resume surfacing as the turn began. */
  readonly nativeSessionLoadFailed: (error: unknown) => boolean;
  /** The harness's own code for a failure message it recognises (`invalid_encrypted_content`). */
  readonly failureCode: (message: string) => string | undefined;
}

export const NO_HARNESS_FAILURES: ProviderTurnFailuresShape = {
  refusedBeforePrompt: () => false,
  outcomeUnknown: () => false,
  nativeSessionLoadFailed: () => false,
  failureCode: () => undefined,
};

/** Every harness's answer at once: a failure is known when any harness knows it. */
export const combineHarnessFailures = (
  harnesses: ReadonlyArray<Partial<ProviderTurnFailuresShape>>,
): ProviderTurnFailuresShape => ({
  refusedBeforePrompt: (error) =>
    harnesses.some((harness) => harness.refusedBeforePrompt?.(error) === true),
  outcomeUnknown: (error) => harnesses.some((harness) => harness.outcomeUnknown?.(error) === true),
  nativeSessionLoadFailed: (error) =>
    harnesses.some((harness) => harness.nativeSessionLoadFailed?.(error) === true),
  failureCode: (message) => {
    for (const harness of harnesses) {
      const code = harness.failureCode?.(message);
      if (code !== undefined) return code;
    }
    return undefined;
  },
});

export class ProviderTurnFailures extends Context.Reference<ProviderTurnFailuresShape>(
  '@consola/orchestration/orchestration-v2/ProviderTurnFailures',
  { defaultValue: () => NO_HARNESS_FAILURES },
) {}
