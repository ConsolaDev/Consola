import type { Log, LogOptions } from './log.ts';
import { createLog } from './log.ts';

export type MemoryLog = {
  log: Log;
  /** Every line written, parsed. */
  lines(): Array<Record<string, unknown>>;
  /** Every line's `msg`. */
  messages(): string[];
  /** Everything written, as written. */
  text(): string;
};

/**
 * A logger that writes into memory through the same redaction and scrubbing as production, at
 * level 'debug' unless told otherwise.
 */
export function memoryLog(
  options: Omit<LogOptions, 'destination'> = { service: 'test' },
): MemoryLog {
  const written: string[] = [];
  const log = createLog({
    level: 'debug',
    ...options,
    destination: { write: (line) => void written.push(line) },
  });
  const lines = () => written.map((line) => JSON.parse(line) as Record<string, unknown>);
  return {
    log,
    lines,
    messages: () => lines().map((line) => String(line.msg)),
    text: () => written.join(''),
  };
}
