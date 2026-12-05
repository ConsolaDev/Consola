import {
  CONVERSATION_RECORD_LINE_MAX_BYTES,
  CONVERSATION_RECORD_MAX_BYTES,
} from '@consola/runner-protocol';
import { describe, expect, it } from 'vite-plus/test';
import {
  admitAppDocument,
  admitEvent,
  APP_DOCUMENTS_MAX_BYTES,
  copyDone,
  fellBehind,
  RECORD_LIMITS,
  skipped,
  startedCopy,
} from './recordCopy.ts';

describe('the record copy', () => {
  it('is held to the protocol’s limits', () => {
    expect(RECORD_LIMITS).toEqual({
      lineMaxBytes: CONVERSATION_RECORD_LINE_MAX_BYTES,
      recordMaxBytes: CONVERSATION_RECORD_MAX_BYTES,
      appDocumentsMaxBytes: APP_DOCUMENTS_MAX_BYTES,
    });
    // The documents may take half the record, so its events always keep the other half.
    expect(APP_DOCUMENTS_MAX_BYTES).toBe(CONVERSATION_RECORD_MAX_BYTES / 2);
  });

  it("prints an app document's entry and bytes while they fit, and never stops the copy", () => {
    const limits = { lineMaxBytes: 100, recordMaxBytes: 1000, appDocumentsMaxBytes: 300 };
    const started = startedCopy(50);
    const whole = admitAppDocument(started, { entryBytes: 40, chunkBytes: [100, 100] }, limits);
    expect(whole.print).toBe('entry-and-bytes');
    expect(whole.copy).toMatchObject({ bytes: 290, appDocuments: 1, documentBytes: 200 });
    // Past the documents' share: the entry alone, so the cell leaves it out and names it.
    const past = admitAppDocument(whole.copy, { entryBytes: 40, chunkBytes: [100, 1] }, limits);
    expect(past.print).toBe('entry');
    expect(past.copy).toMatchObject({ bytes: 330, appDocuments: 2, documentBytes: 200 });
    // Bytes printed before under the same hash: the entry, with nothing more to print.
    const twin = admitAppDocument(past.copy, { entryBytes: 40, chunkBytes: [] }, limits);
    expect(twin.print).toBe('entry-and-bytes');
    // Bytes that are not text, and a chunk too long for a line: the entry alone.
    expect(admitAppDocument(started, { entryBytes: 40, chunkBytes: null }, limits).print).toBe(
      'entry',
    );
    expect(admitAppDocument(started, { entryBytes: 40, chunkBytes: [101] }, limits).print).toBe(
      'entry',
    );
    // Past the record's own cap: the entry alone, or nothing when the entry does not fit either.
    const roomy = { ...limits, appDocumentsMaxBytes: 10_000 };
    expect(
      admitAppDocument(
        started,
        { entryBytes: 40, chunkBytes: [100] },
        { ...roomy, recordMaxBytes: 189 },
      ).print,
    ).toBe('entry');
    const none = admitAppDocument(
      started,
      { entryBytes: 40, chunkBytes: [] },
      { ...roomy, recordMaxBytes: 89 },
    );
    expect(none.print).toBe('nothing');
    expect(none.copy).toBe(started);
    // The copy goes on: an event after any of them is printed, and record-done counts the entries.
    const after = admitEvent(past.copy, { sequence: 7, lineBytes: 50 }, limits);
    expect(after.print).toBe(true);
    expect(copyDone(after.copy, 7)).toEqual({ copy: 'whole', events: 1, appDocuments: 2 });
    // A copy that stopped prints nothing of a document.
    const stopped = fellBehind(started);
    expect(admitAppDocument(stopped, { entryBytes: 1, chunkBytes: [] }, limits).print).toBe(
      'nothing',
    );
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
      documentBytes: 0,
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
    const limits = { lineMaxBytes: 100, recordMaxBytes: 300, appDocumentsMaxBytes: 150 };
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

  it('prints the head from the empty point, and skips it, with the first events and documents, from a point that holds a batch', () => {
    expect(skipped({ held: 0, bytes: 0, events: 0, appDocuments: 0 })).toEqual({
      head: false,
      events: 0,
      appDocuments: 0,
    });
    expect(skipped({ held: 3, bytes: 900, events: 5, appDocuments: 1 })).toEqual({
      head: true,
      events: 5,
      appDocuments: 1,
    });
  });
});
