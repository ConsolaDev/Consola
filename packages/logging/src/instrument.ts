import { processTelemetry, TELEMETRY_SHUTDOWN } from './telemetry.ts';

const env = process.env;
const endpoint = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT;
const disabled = env.OTEL_SDK_DISABLED?.trim().toLowerCase() === 'true';

if (endpoint && !disabled) {
  // In-thread hooks (`module.registerHooks`), so that `import { request } from 'node:http'` is
  // patched too: Node 26 deprecates the off-thread `module.register`.
  const { register } = await import('import-in-the-middle/register-hooks.mjs');
  register({ include: ['http', 'https'] });
  const [{ startTracing }, { BatchSpanProcessor }, { OTLPTraceExporter }] = await Promise.all([
    import('./tracing.ts'),
    import('@opentelemetry/sdk-trace'),
    import('@opentelemetry/exporter-trace-otlp-http'),
  ]);
  const sdk = startTracing(
    new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }),
    env.OTEL_SERVICE_NAME || env.npm_package_name?.replace(/^@consola\//, ''),
  );
  let stopped: Promise<void> | undefined;
  const shutdown = (): Promise<void> => {
    stopped ??= sdk.shutdown();
    return stopped;
  };
  // `flushTelemetry` finds it here before a `process.exit`; a process that ends by itself hears
  // `beforeExit`.
  processTelemetry[TELEMETRY_SHUTDOWN] = shutdown;
  process.once('beforeExit', () => void shutdown());
}
