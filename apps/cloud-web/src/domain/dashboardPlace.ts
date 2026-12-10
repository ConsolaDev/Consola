import { factoryRouteOfHash, hashOfFactoryPage } from './factoryNav';
import type { FactoryPageId, FactorySettingsSectionId } from './factoryNav';
import type { RunFilters } from './runFilters';
import { RUNS_SECTION_ID, runsRouteOfHash } from './runsRoute';
import { sectionIdOfHash } from './sections';
import { SETTINGS_SECTION_ID } from './settings';

/*
 * Where the dashboard is, read from the address once for everything that follows it: the
 * breadcrumb bar (`crumbs.ts`), which factory the panel's picker shows and where picking another
 * leads (`factoryPicker.ts`), which modal overlay sits over the sheet, and which of the panel's
 * rows is the page on screen.
 */

/** A factory as the bar and the picker name it. */
export type NamedFactory = { readonly id: string; readonly name: string };

/**
 * What the dashboard shows: a section's page (Overview, Factories, MCPs…), the Runs list with its
 * filters, one run, or a factory's page.
 */
export type DashboardPlace =
  | { kind: 'section'; id: string }
  | { kind: 'runs'; filters: RunFilters }
  | { kind: 'run'; runId: string }
  | {
      kind: 'factory';
      factoryId: string;
      page: FactoryPageId;
      automation?: string;
      settingsSection?: FactorySettingsSectionId;
    };

/**
 * Which modal overlay the address opens over the dashboard, or null when the address names a
 * sheet page: workspace Settings (`#/settings/...`) or a factory's Settings
 * (`#/factories/<id>/settings[/<section>]`).
 */
export type DashboardOverlay =
  | { kind: 'settings' }
  | { kind: 'factory-settings'; factoryId: string; section?: FactorySettingsSectionId };

/**
 * The modal overlay a hash opens, or null when the hash names a regular dashboard page.
 * Workspace Settings takes precedence if matched.
 */
export function overlayOfHash(hash: string): DashboardOverlay | null {
  if (sectionIdOfHash(hash) === SETTINGS_SECTION_ID) return { kind: 'settings' };
  const factory = factoryRouteOfHash(hash);
  if (factory?.page === 'settings') {
    const overlay: DashboardOverlay = {
      kind: 'factory-settings',
      factoryId: factory.factoryId,
    };
    if (factory.settingsSection) overlay.section = factory.settingsSection;
    return overlay;
  }
  return null;
}

/**
 * The hash rendered on the sheet behind an open overlay:
 * - No overlay: `hash` itself.
 * - Workspace Settings: the last non-overlay address (`behind`), or `''` on a direct load (which
 *   renders the dashboard's first section).
 * - Factory Settings: the last non-overlay address (`behind`) when one was open before it, or
 *   that factory's default page (`#/factories/<id>/definition`) on a direct load (`behind === null`).
 */
export function sheetHashOf(
  hash: string,
  overlay: DashboardOverlay | null,
  behind: string | null,
): string {
  if (overlay === null) return hash;
  if (overlay.kind === 'factory-settings') {
    return behind ?? hashOfFactoryPage(overlay.factoryId);
  }
  return behind ?? '';
}

/**
 * Where closing an open overlay leads: back to the last non-overlay address (`behind`) when one
 * was open before it (falling back to `home` when `behind` had no section hash, e.g. `/` with an
 * empty hash), or, on a direct load (`behind === null`), to `home` for workspace Settings and to
 * the factory's default page for Factory Settings.
 */
export function closeOverlayHash(
  overlay: DashboardOverlay,
  behind: string | null,
  home: string,
): string {
  if (behind !== null) {
    return sectionIdOfHash(behind) ? behind : home;
  }
  return overlay.kind === 'factory-settings' ? hashOfFactoryPage(overlay.factoryId) : home;
}

/**
 * The place a hash names, given the section the dashboard chose for it (`chooseSection`, which
 * opens the first section for an id this build does not list). A factory's page comes first,
 * since its address starts where the Factories page's does.
 */
export function placeOf(hash: string, sectionId: string): DashboardPlace {
  const factory = factoryRouteOfHash(hash);
  if (factory) return { kind: 'factory', ...factory };
  if (sectionId !== RUNS_SECTION_ID) return { kind: 'section', id: sectionId };
  const runs = runsRouteOfHash(hash);
  return runs.kind === 'run'
    ? { kind: 'run', runId: runs.runId }
    : { kind: 'runs', filters: runs.filters };
}

/**
 * The factory the address names, or null for none: a factory's page, the Runs list narrowed to
 * one factory, or a run once its record says its factory (`runFactoryId`, null until it does).
 */
export function factoryNamedBy(place: DashboardPlace, runFactoryId: string | null): string | null {
  switch (place.kind) {
    case 'factory':
      return place.factoryId;
    case 'runs':
      return place.filters.factoryId;
    case 'run':
      return runFactoryId;
    case 'section':
      return null;
  }
}

/** A row under the panel's picker: one of the current factory's pages, or its runs. */
export type FactoryRowId = FactoryPageId | 'runs';

/** The panel's rows for the page on screen: a section's own, or one under the picker; null for none. */
export type OpenRows = { section: string | null; factory: FactoryRowId | null };

/**
 * Which of the panel's rows is the page on screen: a section's own row (the Runs row only while
 * the list is not narrowed to one factory), or a row under the picker, for the current factory
 * (its page, or its Runs for its narrowed list and for any of its runs, which sit under it).
 * `runFactoryId` is the factory a run's record names, null until it does.
 */
export function openRowsOf(
  place: DashboardPlace,
  currentFactoryId: string | null,
  runFactoryId: string | null,
): OpenRows {
  const ours = (factoryId: string | null) => factoryId !== null && factoryId === currentFactoryId;
  switch (place.kind) {
    case 'section':
      return { section: place.id, factory: null };
    case 'runs':
      if (place.filters.factoryId === null) return { section: RUNS_SECTION_ID, factory: null };
      return { section: null, factory: ours(place.filters.factoryId) ? 'runs' : null };
    case 'run':
      return { section: null, factory: ours(runFactoryId) ? 'runs' : null };
    case 'factory':
      return { section: null, factory: ours(place.factoryId) ? place.page : null };
  }
}
