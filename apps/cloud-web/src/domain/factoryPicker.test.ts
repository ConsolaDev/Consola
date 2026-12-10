import { describe, expect, it } from 'vitest';
import { placeOf } from './dashboardPlace';
import {
  currentFactoryOf,
  destinationOfPick,
  factoriesMatching,
  factoriesNamed,
  hashOfFactoryRuns,
  matchIn,
  newFactoryNameOf,
  readPickedText,
} from './factoryPicker';

const factories = [
  { id: 'f-1', name: 'Software Factory', teamId: 't-eng' },
  { id: 'f-2', name: 'Support desk', teamId: 't-support' },
  { id: 'f-3', name: 'Release notes', teamId: 't-eng' },
];
const teams = [
  { id: 't-eng', name: 'Engineering' },
  { id: 't-support', name: 'Customer support' },
];

describe('the current factory', () => {
  it('is the one the address names', () => {
    expect(currentFactoryOf(factories, 'f-2', 'f-3')?.id).toBe('f-2');
  });

  it('is the one last picked when the address names none', () => {
    expect(currentFactoryOf(factories, null, 'f-3')?.id).toBe('f-3');
  });

  it('is the first listed when neither names one', () => {
    expect(currentFactoryOf(factories, null, null)?.id).toBe('f-1');
  });

  it('passes over a factory the list does not hold, gone or now another team’s', () => {
    expect(currentFactoryOf(factories, 'f-gone', 'f-3')?.id).toBe('f-3');
    expect(currentFactoryOf(factories, 'f-gone', 'f-gone-too')?.id).toBe('f-1');
  });

  it('is none when no factory is listed', () => {
    expect(currentFactoryOf([], 'f-1', 'f-2')).toBeNull();
  });
});

describe('where picking a factory leads', () => {
  it("keeps a factory's page: the same page of the picked factory", () => {
    for (const page of ['session', 'definition', 'settings']) {
      expect(destinationOfPick(placeOf(`#/factories/f-1/${page}`, 'factories'), 'f-2')).toBe(
        `#/factories/f-2/${page}`,
      );
    }
    expect(destinationOfPick(placeOf('#/factories/f-1/settings/slack', 'factories'), 'f-2')).toBe(
      '#/factories/f-2/settings/slack',
    );
  });

  it("leads from Runs, any of it, to the picked factory's runs", () => {
    expect(destinationOfPick(placeOf('#/runs', 'runs'), 'f-2')).toBe('#/runs?factory=f-2');
    expect(destinationOfPick(placeOf('#/runs?team=t-eng', 'runs'), 'f-2')).toBe(
      '#/runs?factory=f-2',
    );
    // The list's other filters stay, as its own factory chip keeps them.
    expect(destinationOfPick(placeOf('#/runs?factory=f-1&phase=failed', 'runs'), 'f-2')).toBe(
      '#/runs?factory=f-2&phase=failed',
    );
  });

  it("leads from a run to the picked factory's runs", () => {
    expect(destinationOfPick(placeOf('#/runs/r-1?view=automations', 'runs'), 'f-2')).toBe(
      '#/runs?factory=f-2',
    );
  });

  it('opens the definition from anywhere else', () => {
    for (const [hash, section] of [
      ['#/overview', 'overview'],
      ['#/factories', 'factories'],
      ['#/mcps', 'mcps'],
    ] as const) {
      expect(destinationOfPick(placeOf(hash, section), 'f-2')).toBe('#/factories/f-2/definition');
    }
  });

  it("names a factory's runs as the list narrowed to it", () => {
    expect(hashOfFactoryRuns('a b')).toBe('#/runs?factory=a+b');
  });
});

describe('finding a factory by what is typed', () => {
  it('lists every factory for nothing typed, in the API’s order', () => {
    expect(factoriesNamed(factories, '  ')).toEqual(factories);
  });

  it('matches a name anywhere, whatever its case or spacing', () => {
    expect(factoriesNamed(factories, 'S').map((factory) => factory.id)).toEqual([
      'f-1',
      'f-2',
      'f-3',
    ]);
    expect(factoriesNamed(factories, 'support').map((factory) => factory.id)).toEqual(['f-2']);
    expect(factoriesNamed(factories, '  SOFTWARE   factory ').map((factory) => factory.id)).toEqual(
      ['f-1'],
    );
    expect(factoriesNamed(factories, 'nothing')).toEqual([]);
  });

  it('lists the names that start with it first, then those with a word that does', () => {
    const named = [
      { name: 'Code review team' },
      { name: 'Help desk' },
      { name: 'Decision keeper' },
      { name: 'Demo · desk' },
    ];
    expect(factoriesNamed(named, 'de').map((factory) => factory.name)).toEqual([
      'Decision keeper',
      'Demo · desk',
      'Help desk',
      'Code review team',
    ]);
    expect(factoriesNamed(named, 'desk').map((factory) => factory.name)).toEqual([
      'Help desk',
      'Demo · desk',
    ]);
  });

  it("matches the picker's names alone, never a team it does not show", () => {
    expect(factoriesNamed(factories, 'engineering')).toEqual([]);
  });

  it("matches the Factories page's names and their teams, its second line", () => {
    expect(factoriesMatching(factories, teams, 'engineering').map((factory) => factory.id)).toEqual(
      ['f-1', 'f-3'],
    );
    expect(factoriesMatching(factories, teams, 'customer').map((factory) => factory.id)).toEqual([
      'f-2',
    ]);
    expect(factoriesMatching(factories, teams, 'notes').map((factory) => factory.id)).toEqual([
      'f-3',
    ]);
    expect(factoriesMatching(factories, [], 'engineering')).toEqual([]);
  });

  it('finds a factory by its alias, shown beside its name', () => {
    const aliased = factories.map((factory, at) => ({
      ...factory,
      alias: ['sf', 'helpdesk', 'rn'][at],
    }));
    expect(factoriesMatching(aliased, teams, 'helpd').map((factory) => factory.id)).toEqual([
      'f-2',
    ]);
  });

  it('marks where in a name it matched', () => {
    expect(matchIn('Software Factory', 'fact')).toEqual({ start: 9, end: 13 });
    expect(matchIn('Software Factory', ' SOFT ')).toEqual({ start: 0, end: 4 });
    expect(matchIn('Release  notes', 'release notes')).toEqual({ start: 0, end: 14 });
    expect(matchIn('Software Factory', 'desk')).toBeNull();
    expect(matchIn('Software Factory', '')).toBeNull();
  });

  it('matches a name it cannot mark, and marks none of it', () => {
    // "İ" is two letters in lower case, so no place in the name is the match's.
    expect(factoriesNamed([{ name: 'İzmir ops' }], 'ops')).toHaveLength(1);
    expect(matchIn('İzmir ops', 'ops')).toBeNull();
  });

  it('offers a new factory by the name typed, when it is one the API would take', () => {
    expect(newFactoryNameOf('  Releases ')).toBe('Releases');
    expect(newFactoryNameOf('   ')).toBeNull();
    expect(newFactoryNameOf('x'.repeat(65))).toBeNull();
  });
});

describe('the factory last picked, as this browser keeps it', () => {
  it('is an id', () => {
    expect(readPickedText('f-1')).toBe('f-1');
    expect(readPickedText(' f-1 ')).toBe('f-1');
  });

  it('is none for anything else', () => {
    for (const text of [null, '', '   ', 'a\nb', 'x'.repeat(201)]) {
      expect(readPickedText(text), String(text)).toBeNull();
    }
  });
});
