/**
 * The secrets the runner scrubs from everything it logs, reports or records: its own
 * (`CONSOLA_RUNNER_SECRET`, `E2B_API_KEY`) for as long as it runs, and each held session's model
 * key and git tokens from the claim that brought them, and its sandbox's port headers from when
 * the runner has them, until the session is released. A token a renewal rotated in is added the
 * same way, so the old one stays scrubbed too. The runner's log reads it for every line. Pure: no
 * I/O.
 *
 * A session's values are forgotten only after its last stderr line is read and its record's seal
 * is answered (the release, which waits for both: `SandboxSessions.settled` and the copy's
 * state), even when its end was said while its command still ran: `StderrTail` and the record
 * copy scrub with the forms current when they flush, so forgetting earlier would let a late line
 * through.
 *
 * Scrubbers read `values()` and recompute their forms only when `version()` moves.
 */

/** What a scrubber reads: the values to take out, and a number that moves when they change. */
export type SecretSource = {
  values(): readonly string[];
  /** Moves each time the set changes, so scrubbers recompute their forms only then. */
  version(): number;
};

/** The secrets the runner scrubs: its own, and each held session's key and tokens until released. */
export type SessionSecrets = SecretSource & {
  /** Holds `values` for `sessionId` (added to what it holds): empty ones are ignored. */
  add(sessionId: string, values: readonly string[]): void;
  /** Forgets everything `sessionId` added. The runner's own are never forgotten. */
  forget(sessionId: string): void;
};

/** A source that never changes: `values`, as they are. */
export function fixedSecrets(values: readonly string[]): SecretSource {
  return { values: () => values, version: () => 0 };
}

/** The set, holding `own` (the runner's own secrets) for good. */
export function makeSessionSecrets(own: readonly string[]): SessionSecrets {
  const ownValues = own.filter((value) => value !== '');
  const bySession = new Map<string, Set<string>>();
  let version = 0;
  let cached: readonly string[] = [...new Set(ownValues)];
  const recompute = () => {
    const all = new Set(ownValues);
    for (const values of bySession.values()) for (const value of values) all.add(value);
    cached = [...all];
    version += 1;
  };
  return {
    add(sessionId, values) {
      const held = bySession.get(sessionId) ?? new Set<string>();
      let changed = false;
      for (const value of values) {
        if (value !== '' && !held.has(value)) {
          held.add(value);
          changed = true;
        }
      }
      if (!changed) return;
      bySession.set(sessionId, held);
      recompute();
    },
    forget(sessionId) {
      if (bySession.delete(sessionId)) recompute();
    },
    values: () => cached,
    version: () => version,
  };
}
