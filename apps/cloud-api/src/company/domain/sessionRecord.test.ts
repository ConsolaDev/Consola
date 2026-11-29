import { RECORD_REFUSAL_REASON_MAX, readConversationRecordEnd } from '@consola/runner-protocol';
import { describe, expect, it } from 'vitest';
import { consolaEnd, refusalReason } from './sessionRecord.js';

describe('consolaEnd', () => {
  it("is when the session ended, for a record the app seals itself, and reads as a record's end", () => {
    const end = consolaEnd(1_795_860_900, 1_795_861_200, 'unfinished');
    expect(end).toEqual({ endedAt: '2026-11-28T10:15:00.000Z', cutOff: 'unfinished' });
    expect(readConversationRecordEnd(end)).toEqual({ ok: true, value: end });
  });

  it('is now for a session that has not ended, such as one whose copy was too large', () => {
    expect(consolaEnd(null, 1_795_861_200, 'too-large')).toEqual({
      endedAt: '2026-11-28T10:20:00.000Z',
      cutOff: 'too-large',
    });
  });
});

describe('refusalReason', () => {
  it('keeps a reason a refusal may carry, and cuts a longer one to fit', () => {
    expect(refusalReason('`part` is not the part')).toBe('`part` is not the part');
    const long = refusalReason('x'.repeat(RECORD_REFUSAL_REASON_MAX + 10));
    expect(long).toHaveLength(RECORD_REFUSAL_REASON_MAX);
    expect(long.endsWith('…')).toBe(true);
  });
});
