import { describe, expect, it } from 'vitest';
import type { Factory } from './factories';
import {
  isStarred,
  NO_PRESSES,
  pressed,
  settled,
  shownWithPresses,
  starredOf,
} from './factoryStars';
import type { StarPress } from './factoryStars';

const press = (starred: boolean, at: string, seq: number): StarPress => ({ starred, at, seq });

const factory = (id: string, name: string, starredAt: string | null = null): Factory => ({
  id,
  name,
  alias: id,
  teamId: 't-1',
  source: { kind: 'stored' },
  latestVersion: 1,
  updatedAt: '2026-12-01T10:00:00.000Z',
  starredAt,
});

const deploys = factory('f-1', 'Deploys', '2026-12-02T09:00:00.000Z');
const reviews = factory('f-2', 'Reviews');
const triage = factory('f-3', 'Triage', '2026-12-01T09:00:00.000Z');

describe('starredOf', () => {
  it('lists the starred factories in the order they were starred, oldest first', () => {
    expect(starredOf([deploys, reviews, triage]).map((each) => each.name)).toEqual([
      'Triage',
      'Deploys',
    ]);
  });

  it('lists none while nothing is starred', () => {
    expect(starredOf([reviews])).toEqual([]);
  });

  it('reads a star the list does not say as none', () => {
    const older = { ...reviews, starredAt: undefined } as unknown as Factory;
    expect(starredOf([older])).toEqual([]);
    expect(isStarred(older)).toBe(false);
    expect(isStarred(deploys)).toBe(true);
  });
});

describe('a press shown before the list agrees', () => {
  it('stars at once, at the end of the starred, and unstars at once', () => {
    const starring = pressed(NO_PRESSES, reviews.id, press(true, '2026-12-06T07:00:00.000Z', 1));
    const shown = shownWithPresses([deploys, reviews, triage], starring);
    expect(starredOf(shown).map((each) => each.name)).toEqual(['Triage', 'Deploys', 'Reviews']);

    const unstarring = pressed(starring, triage.id, press(false, '2026-12-06T07:00:01.000Z', 2));
    expect(starredOf(shownWithPresses([deploys, reviews, triage], unstarring))).toEqual([
      deploys,
      { ...reviews, starredAt: '2026-12-06T07:00:00.000Z' },
    ]);
  });

  it('keeps the time a factory was first starred when it is starred again', () => {
    const again = pressed(NO_PRESSES, deploys.id, press(true, '2026-12-06T07:00:00.000Z', 1));
    expect(shownWithPresses([deploys], again)).toEqual([deploys]);
  });

  it('shows the last press when the star is pressed twice quickly', () => {
    const first = pressed(NO_PRESSES, reviews.id, press(true, '2026-12-06T07:00:00.000Z', 1));
    const second = pressed(first, reviews.id, press(false, '2026-12-06T07:00:00.500Z', 2));
    expect(shownWithPresses([reviews], second)).toEqual([reviews]);
    // The first press settling leaves the second shown; the second's lets it go.
    expect(settled(second, reviews.id, 1)).toBe(second);
    expect(settled(second, reviews.id, 2).size).toBe(0);
  });

  it('leaves the list as it is when nothing is pressed', () => {
    const list = [deploys, reviews];
    expect(shownWithPresses(list, NO_PRESSES)).toBe(list);
  });
});
