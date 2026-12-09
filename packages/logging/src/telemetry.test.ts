import { afterEach, describe, expect, it } from 'vitest';
import { flushTelemetry, processTelemetry, TELEMETRY_SHUTDOWN } from './telemetry.ts';

afterEach(() => {
  delete processTelemetry[TELEMETRY_SHUTDOWN];
});

describe('flushTelemetry', () => {
  it('resolves at once when tracing is off', async () => {
    const started = performance.now();
    await flushTelemetry();
    expect(performance.now() - started).toBeLessThan(50);
  });

  it('shuts the SDK down, and resolves once it has', async () => {
    let shutdowns = 0;
    processTelemetry[TELEMETRY_SHUTDOWN] = async () => {
      shutdowns += 1;
    };
    await flushTelemetry();
    expect(shutdowns).toBe(1);
  });

  it('holds a stop two seconds at most when the collector never answers, or fails', async () => {
    processTelemetry[TELEMETRY_SHUTDOWN] = () => new Promise<void>(() => {});
    const started = performance.now();
    await flushTelemetry();
    expect(performance.now() - started).toBeLessThan(2000);

    processTelemetry[TELEMETRY_SHUTDOWN] = () => Promise.reject(new Error('export failed'));
    await expect(flushTelemetry()).resolves.toBeUndefined();
  });
});
