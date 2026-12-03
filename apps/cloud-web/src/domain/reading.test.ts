import { describe, expect, it } from 'vitest';
import { READING_START, readAnswered, readAsked, readReplaced, shownOf } from './reading';
import type { Reading } from './reading';

type Answer = { kind: 'loaded'; items: string[] } | { kind: 'unavailable' } | { kind: 'switched' };
const loaded = (...items: string[]): Answer => ({ kind: 'loaded', items });
const START: Reading<Answer> = READING_START;

describe('a page’s reads', () => {
  it('show nothing of one thing while another is asked for', () => {
    const shown = { answer: { of: 'a', answer: loaded('a') }, stale: true };
    expect(shownOf(shown, 'a')).toEqual({ answer: loaded('a'), stale: true });
    expect(shownOf(shown, 'b')).toBeNull();
    expect(shownOf(shown, null)).toBeNull();
    expect(shownOf(null, 'a')).toBeNull();
    const none = { answer: { of: null, answer: { kind: 'switched' } as Answer }, stale: false };
    expect(shownOf(none, 'a')).toBeNull();
  });

  it('show the latest asked, and drop one asked before it', () => {
    const first = readAsked(START);
    const second = readAsked(first);
    const late = readAnswered(second, first.asked, loaded('old'), false);
    expect(late.shown).toBeNull();
    const shown = readAnswered(late, second.asked, loaded('new'), false);
    expect(shown.shown).toEqual({ answer: loaded('new'), stale: false });
  });

  it('keep what is shown when a quiet read is not answered, and say it may be out of date', () => {
    const asked = readAsked(START);
    const shown = readAnswered(asked, asked.asked, loaded('a'), false);
    const again = readAsked(shown);
    const stale = readAnswered(again, again.asked, { kind: 'unavailable' }, true);
    expect(stale.shown).toEqual({ answer: loaded('a'), stale: true });
    const back = readAsked(stale);
    expect(readAnswered(back, back.asked, loaded('b'), true).shown).toEqual({
      answer: loaded('b'),
      stale: false,
    });
  });

  it('show what a read the person asked for found, and a refusal even from a quiet one', () => {
    const asked = readAsked(START);
    const shown = readAnswered(asked, asked.asked, loaded('a'), false);
    const again = readAsked(shown);
    expect(readAnswered(again, again.asked, { kind: 'unavailable' }, false).shown?.answer).toEqual({
      kind: 'unavailable',
    });
    expect(readAnswered(again, again.asked, { kind: 'switched' }, true).shown?.answer).toEqual({
      kind: 'switched',
    });
  });

  it('show what a change brought, whatever was in flight', () => {
    const asked = readAsked(START);
    const replaced = readReplaced(asked, loaded('changed'));
    expect(readAnswered(replaced, asked.asked, loaded('before'), false).shown?.answer).toEqual(
      loaded('changed'),
    );
  });
});
