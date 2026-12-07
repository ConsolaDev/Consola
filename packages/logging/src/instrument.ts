import { register } from 'node:module';

const env = process.env;
const endpoint = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT;
const disabled = env.OTEL_SDK_DISABLED?.trim().toLowerCase() === 'true';

if (endpoint && !disabled) {
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url, {
    data: { include: ['http', 'https'] },
  });
  const [{ startTracing }, { BatchSpanProcessor }, { OTLPTraceExporter }] = await Promise.all([
    import('./tracing.ts'),
    import('@opentelemetry/sdk-trace'),
    import('@opentelemetry/exporter-trace-otlp-http'),
  ]);
  const sdk = startTracing(
    new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }),
    env.OTEL_SERVICE_NAME || env.npm_package_name?.replace(/^@consola\//, ''),
  );
  process.once('beforeExit', () => void sdk.shutdown());
}
