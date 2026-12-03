import { describe, expect, it } from 'vitest';
import {
  askAgainIn,
  isOnItsWay,
  openedOf,
  previewAgainIn,
  READING_AGAIN_MS,
  READING_ASKS_QUICK,
  READING_SLOW_MS,
  WAITING_AGAIN_MS,
} from './pluginReading';
import type { PluginReading } from './plugins';

const NOW = new Date('2026-12-03T14:00:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

const reading = (held: Partial<PluginReading>): PluginReading => ({
  state: 'reading',
  problem: null,
  resumesAt: null,
  ...held,
});
const wait = (held: Partial<PluginReading>, asks = 0) => askAgainIn(reading(held), asks, NOW);

describe('when a page asks again about a plugin it opened', () => {
  it('asks soon while it is being read, and less once that goes on', () => {
    expect(wait({ state: 'reading' })).toBe(READING_AGAIN_MS);
    expect(wait({ state: 'reading' }, READING_ASKS_QUICK - 1)).toBe(READING_AGAIN_MS);
    expect(wait({ state: 'reading' }, READING_ASKS_QUICK)).toBe(READING_SLOW_MS);
  });

  it('asks just after a limit ends', () => {
    const asked = wait({ state: 'waiting', resumesAt: at(5) });
    expect(asked).toBeGreaterThan(5 * 60_000);
    expect(asked).toBeLessThan(5 * 60_000 + READING_AGAIN_MS);
  });

  it('asks now and then for a limit nobody said the end of, or that has passed', () => {
    for (const resumesAt of [null, at(-1), at(0), 'soon']) {
      expect(wait({ state: 'waiting', resumesAt }), String(resumesAt)).toBe(WAITING_AGAIN_MS);
    }
  });

  it('never waits longer than a timer can', () => {
    expect(wait({ state: 'waiting', resumesAt: at(60 * 24 * 365) })).toBe(60 * 60_000);
  });

  it('stops once it was read, can’t be, or GitHub did not answer', () => {
    for (const state of ['ready', 'refused', 'failed'] as const) {
      expect(wait({ state }, 3), state).toBeNull();
    }
  });
});

describe('a plugin that is ready, whose preview is not', () => {
  it('is asked about less each time, and then no more', () => {
    const waits: number[] = [];
    for (let times = 0; waits.length < 50; times++) {
      const next = previewAgainIn(times);
      if (next === null) break;
      waits.push(next);
    }
    expect(waits[0]).toBe(READING_AGAIN_MS);
    expect(waits.length).toBeGreaterThan(1);
    expect(waits.length).toBeLessThan(10);
    expect(waits).toEqual([...waits].sort((a, b) => a - b));
    expect(new Set(waits).size).toBe(waits.length);
  });
});

describe('what a page shows meanwhile', () => {
  it('goes on to the preview of one that was read', () => {
    expect(openedOf(reading({ state: 'ready' }))).toBeNull();
  });

  it('says why one can’t be installed, and when one goes on', () => {
    expect(openedOf(reading({ state: 'refused', problem: 'Too large.' }))).toEqual({
      kind: 'refused',
      problem: 'Too large.',
    });
    expect(openedOf(reading({ state: 'waiting', resumesAt: at(5) }))).toEqual({
      kind: 'waiting',
      resumesAt: at(5),
    });
    expect(openedOf(reading({ state: 'failed' }))).toEqual({ kind: 'unread' });
  });

  it('is on its way while it is read or waits, and settled otherwise', () => {
    const states = ['reading', 'waiting', 'refused', 'failed'] as const;
    const onItsWay = states.filter((state) => {
      const opened = openedOf(reading({ state }));
      return opened !== null && isOnItsWay(opened);
    });
    expect(onItsWay).toEqual(['reading', 'waiting']);
  });
});
