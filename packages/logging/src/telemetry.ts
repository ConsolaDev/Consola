/**
 * Where the instrument entry leaves its SDK's shutdown. `node --import` loads that entry apart from
 * the service, perhaps as another copy of this package, so it is handed over through the process,
 * never a module's variable.
 */
export const TELEMETRY_SHUTDOWN: unique symbol = Symbol.for('@consola/logging/telemetry-shutdown');

/** The process as every copy of this package sees it: the entry writes the shutdown here. */
export const processTelemetry = globalThis as { [TELEMETRY_SHUTDOWN]?: () => Promise<void> };

/** The longest a flush holds a stop, whatever the collector does. */
const FLUSH_BOUND_MS = 1500;

/**
 * Sends the spans still batched and ends tracing. A service calls it before `process.exit`, which
 * emits no `beforeExit`, so the last batch would otherwise be dropped. It resolves at once when
 * tracing is off, and within `FLUSH_BOUND_MS` when it is on.
 */
export async function flushTelemetry(): Promise<void> {
  const shutdown = processTelemetry[TELEMETRY_SHUTDOWN];
  if (shutdown === undefined) return;
  let bound: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve()
        .then(shutdown)
        .catch(() => undefined),
      new Promise<void>((resolve) => {
        bound = setTimeout(resolve, FLUSH_BOUND_MS);
      }),
    ]);
  } finally {
    clearTimeout(bound);
  }
}
