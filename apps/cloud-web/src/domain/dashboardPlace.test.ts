import { describe, expect, it } from 'vitest';
import { factoryNamedBy, openRowsOf, placeOf } from './dashboardPlace';
import { NO_FILTERS, togglePhase, withFactory } from './runFilters';

describe('where the dashboard is', () => {
  it("is a factory's page wherever its address names one, its definition for none named", () => {
    expect(placeOf('#/factories/f-1/settings', 'factories')).toEqual({
      kind: 'factory',
      factoryId: 'f-1',
      page: 'settings',
    });
    expect(placeOf('#/factories/f-1', 'factories')).toEqual({
      kind: 'factory',
      factoryId: 'f-1',
      page: 'definition',
    });
  });

  it('is the Factories page for #/factories alone', () => {
    expect(placeOf('#/factories', 'factories')).toEqual({ kind: 'section', id: 'factories' });
  });

  it('is the Runs list with its filters, or one run', () => {
    expect(placeOf('#/runs', 'runs')).toEqual({ kind: 'runs', filters: NO_FILTERS });
    expect(placeOf('#/runs?factory=f-1&phase=failed', 'runs')).toEqual({
      kind: 'runs',
      filters: togglePhase(withFactory(NO_FILTERS, 'f-1'), 'failed'),
    });
    expect(placeOf('#/runs/r-1?view=automations', 'runs')).toEqual({ kind: 'run', runId: 'r-1' });
  });

  it("is any other section's page, as the dashboard chose it", () => {
    expect(placeOf('#/overview', 'overview')).toEqual({ kind: 'section', id: 'overview' });
    expect(placeOf('#/nowhere', 'overview')).toEqual({ kind: 'section', id: 'overview' });
    expect(placeOf('#/mcps', 'mcps')).toEqual({ kind: 'section', id: 'mcps' });
  });
});

describe('the factory the address names', () => {
  it("is a factory page's, the narrowed list's, or a run's once its record says it", () => {
    expect(factoryNamedBy(placeOf('#/factories/f-1/session', 'factories'), null)).toBe('f-1');
    expect(factoryNamedBy(placeOf('#/runs?factory=f-2', 'runs'), null)).toBe('f-2');
    expect(factoryNamedBy(placeOf('#/runs/r-1', 'runs'), 'f-3')).toBe('f-3');
  });

  it('is none elsewhere, and none for a run not read yet', () => {
    expect(factoryNamedBy(placeOf('#/runs', 'runs'), 'f-3')).toBeNull();
    expect(factoryNamedBy(placeOf('#/runs?team=t-1', 'runs'), null)).toBeNull();
    expect(factoryNamedBy(placeOf('#/runs/r-1', 'runs'), null)).toBeNull();
    expect(factoryNamedBy(placeOf('#/overview', 'overview'), 'f-3')).toBeNull();
    expect(factoryNamedBy(placeOf('#/factories', 'factories'), null)).toBeNull();
  });
});

describe("the panel's row for the page on screen", () => {
  it("is a section's own row", () => {
    expect(openRowsOf(placeOf('#/overview', 'overview'), 'f-1', null)).toEqual({
      section: 'overview',
      factory: null,
    });
    expect(openRowsOf(placeOf('#/factories', 'factories'), 'f-1', null)).toEqual({
      section: 'factories',
      factory: null,
    });
  });

  it('is the top Runs row only while the list is not narrowed to one factory', () => {
    expect(openRowsOf(placeOf('#/runs?phase=failed', 'runs'), 'f-1', null)).toEqual({
      section: 'runs',
      factory: null,
    });
    expect(openRowsOf(placeOf('#/runs?factory=f-1', 'runs'), 'f-1', null)).toEqual({
      section: null,
      factory: 'runs',
    });
  });

  it("is the current factory's Runs for any of its runs, however it was opened", () => {
    expect(openRowsOf(placeOf('#/runs/r-1', 'runs'), 'f-1', 'f-1')).toEqual({
      section: null,
      factory: 'runs',
    });
    expect(openRowsOf(placeOf('#/runs/r-1', 'runs'), 'f-1', null)).toEqual({
      section: null,
      factory: null,
    });
  });

  it("is the current factory's page", () => {
    expect(openRowsOf(placeOf('#/factories/f-1/settings', 'factories'), 'f-1', null)).toEqual({
      section: null,
      factory: 'settings',
    });
    expect(
      openRowsOf(placeOf('#/factories/f-1/automations/review-pr', 'factories'), 'f-1', null),
    ).toEqual({
      section: null,
      factory: 'automations',
    });
  });

  it('is none for another factory than the one the panel shows', () => {
    expect(openRowsOf(placeOf('#/factories/f-9/settings', 'factories'), 'f-1', null)).toEqual({
      section: null,
      factory: null,
    });
    expect(openRowsOf(placeOf('#/runs?factory=f-9', 'runs'), 'f-1', null)).toEqual({
      section: null,
      factory: null,
    });
  });
});
