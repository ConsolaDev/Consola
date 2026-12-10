import { describe, expect, it } from 'vitest';
import { crumbsOf, RUN_NOT_FOUND } from './crumbs';
import type { Crumb, CrumbsInput } from './crumbs';
import { placeOf } from './dashboardPlace';

const software = { id: 'f-1', name: 'Software Factory' };
const support = { id: 'f-2', name: 'Support desk' };

function crumbs(hash: string, sectionId: string, more: Partial<CrumbsInput> = {}): Crumb[] {
  return crumbsOf({
    place: placeOf(hash, sectionId),
    sectionLabel: { overview: 'Overview', runs: 'Runs', factories: 'Factories', mcps: 'MCPs' }[
      sectionId
    ] as string,
    home: '#/overview',
    factories: [software, support],
    run: 'loading',
    ...more,
  });
}

/** A crumb as the bar reads it: `…` for one still being read, the page on screen in brackets. */
function sayCrumb(crumb: Crumb): string {
  if (crumb.kind === 'workspace') return 'Consola';
  if (crumb.kind === 'factory') return crumb.factory ? crumb.factory.name : '…';
  if (crumb.kind === 'link') return crumb.label;
  return `[${crumb.label ?? '…'}]`;
}

/** The crumbs as the bar reads them: `Consola / Software Factory / Runs`. */
function said(list: Crumb[]): string {
  return list.map(sayCrumb).join(' / ');
}

describe('the bar', () => {
  it("names the workspace, then a section's page", () => {
    expect(said(crumbs('#/overview', 'overview'))).toBe('Consola / [Overview]');
    expect(said(crumbs('#/runs', 'runs'))).toBe('Consola / [Runs]');
    expect(said(crumbs('#/factories', 'factories'))).toBe('Consola / [Factories]');
    expect(said(crumbs('#/mcps', 'mcps'))).toBe('Consola / [MCPs]');
  });

  it('leads home from the workspace, and the page is always last', () => {
    for (const hash of ['#/overview', '#/runs?factory=f-1', '#/factories/f-1/settings']) {
      const list = crumbs(hash, hash.startsWith('#/runs') ? 'runs' : 'overview');
      expect(list[0]).toEqual({ kind: 'workspace', href: '#/overview' });
      expect(list.at(-1)?.kind).toBe('here');
    }
  });

  it('puts the Runs list narrowed to one factory under that factory', () => {
    expect(said(crumbs('#/runs?factory=f-1&phase=failed', 'runs'))).toBe(
      'Consola / Software Factory / [Runs]',
    );
    // A team's runs are no one factory's.
    expect(said(crumbs('#/runs?team=t-1', 'runs'))).toBe('Consola / [Runs]');
  });

  it("puts a factory's page under the factory, whose name opens its definition", () => {
    const list = crumbs('#/factories/f-2/settings', 'factories');
    expect(said(list)).toBe('Consola / Support desk / [Settings]');
    expect(said(crumbs('#/factories/f-2/settings/slack', 'factories'))).toBe(
      'Consola / Support desk / [Settings]',
    );
    expect(list[1]).toEqual({
      kind: 'factory',
      factory: support,
      href: '#/factories/f-2/definition',
    });
    expect(said(crumbs('#/factories/f-1/definition', 'factories'))).toBe(
      'Consola / Software Factory / [Factory definition]',
    );
    expect(said(crumbs('#/factories/f-1/session', 'factories'))).toBe(
      'Consola / Software Factory / [New session]',
    );
    expect(said(crumbs('#/factories/f-1/automations', 'factories'))).toBe(
      'Consola / Software Factory / [Automations]',
    );
    const detail = crumbs('#/factories/f-1/automations/review-pull-requests', 'factories');
    expect(said(detail)).toBe('Consola / Software Factory / Automations / [review-pull-requests]');
    expect(detail[2]).toEqual({
      kind: 'link',
      label: 'Automations',
      href: '#/factories/f-1/automations',
    });
  });

  it('keeps the factory’s room while the list is read, and names none it cannot', () => {
    expect(said(crumbs('#/factories/f-1/settings', 'factories', { factories: 'loading' }))).toBe(
      'Consola / … / [Settings]',
    );
    expect(said(crumbs('#/factories/f-9/settings', 'factories'))).toBe('Consola / [Settings]');
    expect(said(crumbs('#/runs?factory=f-1', 'runs', { factories: 'unread' }))).toBe(
      'Consola / [Runs]',
    );
  });

  it('puts a run under its own factory, however it was opened', () => {
    const run = { factory: software, title: 'Review #482' };
    const list = crumbs('#/runs/r-1', 'runs', { run });
    expect(said(list)).toBe('Consola / Software Factory / Runs / [Review #482]');
    expect(list[2]).toEqual({ kind: 'link', label: 'Runs', href: '#/runs?factory=f-1' });
  });

  it("names a run's factory from its record, even one the list does not hold", () => {
    const run = { factory: { id: 'f-9', name: 'Elsewhere' }, title: 'A run' };
    expect(said(crumbs('#/runs/r-1', 'runs', { run, factories: 'unread' }))).toBe(
      'Consola / Elsewhere / Runs / [A run]',
    );
  });

  it('shows what it knows of a run still being read, and says when there is none', () => {
    const loading = crumbs('#/runs/r-1', 'runs');
    expect(said(loading)).toBe('Consola / … / Runs / […]');
    expect(loading[2]).toEqual({ kind: 'link', label: 'Runs', href: '#/runs' });
    expect(said(crumbs('#/runs/r-1', 'runs', { run: 'missing' }))).toBe(
      `Consola / Runs / [${RUN_NOT_FOUND}]`,
    );
  });
});
