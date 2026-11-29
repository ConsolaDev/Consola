import {
  CONVERSATION_RECORD_LINE_MAX_BYTES,
  CONVERSATION_RECORD_MAX_BYTES,
} from '@consola/runner-protocol';
import { describe, expect, it } from 'vite-plus/test';
import { admitEvent, copyDone, fellBehind, RECORD_LIMITS, startedCopy } from './recordCopy.ts';

describe('the record copy', () => {
  it('is held to the protocol’s limits', () => {
    expect(RECORD_LIMITS).toEqual({
      lineMaxBytes: CONVERSATION_RECORD_LINE_MAX_BYTES,
      recordMaxBytes: CONVERSATION_RECORD_MAX_BYTES,
    });
  });

  it('counts each event it prints, and says whole once it printed every stored one', () => {
    let copy = startedCopy(100);
    for (const sequence of [2, 3, 5]) {
      const next = admitEvent(copy, { sequence, lineBytes: 50 });
      expect(next.print).toBe(true);
      copy = next.copy;
    }
    expect(copy).toEqual({
      bytes: 250,
      events: 3,
      appDocuments: 0,
      lastSequence: 5,
      stopped: null,
    });
    expect(copyDone(copy, 5)).toEqual({ copy: 'whole', events: 3, appDocuments: 0 });
    // A stored event not printed yet: the copy is behind.
    expect(copyDone(copy, 6)).toEqual({ copy: 'fell-behind', events: 3, appDocuments: 0 });
    // The thread's end not known (its stop did not answer in time): never whole.
    expect(copyDone(copy, null)).toEqual({ copy: 'fell-behind', events: 3, appDocuments: 0 });
  });

  it('stops for good at a line over the line’s cap, or one that takes the record past its cap', () => {
    const limits = { lineMaxBytes: 100, recordMaxBytes: 300 };
    const started = startedCopy(50);
    const tooLong = admitEvent(started, { sequence: 2, lineBytes: 101 }, limits);
    expect(tooLong.print).toBe(false);
    expect(tooLong.copy.stopped).toBe('too-large');
    // Exactly at a cap is within it.
    const atLine = admitEvent(started, { sequence: 2, lineBytes: 100 }, limits);
    expect(atLine.print).toBe(true);
    const full = admitEvent(atLine.copy, { sequence: 3, lineBytes: 100 }, limits);
    expect(full.copy.bytes).toBe(250);
    const past = admitEvent(full.copy, { sequence: 4, lineBytes: 51 }, limits);
    expect(past.print).toBe(false);
    expect(copyDone(past.copy, 4)).toEqual({ copy: 'too-large', events: 2, appDocuments: 0 });
    // Nothing after: not even one that would fit.
    expect(admitEvent(past.copy, { sequence: 5, lineBytes: 1 }, limits).print).toBe(false);
  });

  it('says fell-behind once it could not keep up, whatever it printed, and keeps an earlier stop', () => {
    const copy = admitEvent(startedCopy(10), { sequence: 2, lineBytes: 10 }).copy;
    expect(copyDone(fellBehind(copy), 2)).toEqual({
      copy: 'fell-behind',
      events: 1,
      appDocuments: 0,
    });
    expect(admitEvent(fellBehind(copy), { sequence: 3, lineBytes: 10 }).print).toBe(false);
    const tooLarge = { ...copy, stopped: 'too-large' as const };
    expect(fellBehind(tooLarge).stopped).toBe('too-large');
  });
});
