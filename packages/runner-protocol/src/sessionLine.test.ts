import { describe, expect, it } from 'vitest';
import { REDACTED, readSessionLine } from './sessionLine.js';

const line = (value: unknown): string => JSON.stringify(value);

describe('readSessionLine', () => {
  it("reads the host's lines", () => {
    expect(readSessionLine(line({ type: 'ready', port: 7420 }))).toEqual({
      kind: 'host',
      line: { type: 'ready', port: 7420 },
    });
    expect(readSessionLine(line({ type: 'exit', reason: 'idle' }))).toEqual({
      kind: 'host',
      line: { type: 'exit', reason: 'idle' },
    });
    const event = { sequence: 2, commandId: null, event: { type: 'thread.created' } };
    expect(readSessionLine(line({ type: 'record-event', event }))).toEqual({
      kind: 'host',
      line: { type: 'record-event', event },
    });
  });

  it("reads the start script's clone-failed line as its own, never as the host's", () => {
    const failed = {
      type: 'exit',
      reason: 'clone-failed',
      message: `Could not clone: ${REDACTED}`,
    };
    expect(readSessionLine(line(failed))).toEqual({
      kind: 'clone-failed',
      message: failed.message,
    });
  });

  it.each([
    ['a line that is not JSON', 'consola-host: warning'],
    ['an empty line', ''],
    ['JSON that is no line', line({ type: 'ready' })],
    ['a line with a field the protocol does not name', line({ type: 'ready', port: 1, x: 1 })],
    ['a number', '7420'],
  ])('reads %s as neither', (_case, text) => {
    expect(readSessionLine(text)).toEqual({ kind: 'other' });
  });

  it('names the word a secret becomes', () => {
    expect(REDACTED).toBe('[redacted]');
  });
});
