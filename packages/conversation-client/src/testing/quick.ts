import { expect } from 'vite-plus/test';

/**
 * How long a test's text is to show a scan takes time in proportion to it: the regular
 * expressions the scans replaced (`shared/markdownLinks.ts`, harness-core's `shared/textScan.ts`)
 * took seconds on this many characters, where the scans take milliseconds.
 */
export const LONG = 100_000;

/** Runs `run` and expects it done within a second, which a scan in the square of `LONG` is not. */
export function expectQuick(run: () => void): void {
  const start = process.hrtime.bigint();
  run();
  expect(Number(process.hrtime.bigint() - start) / 1e6).toBeLessThan(1000);
}
