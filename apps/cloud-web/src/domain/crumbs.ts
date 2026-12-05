import type { DashboardPlace, NamedFactory } from './dashboardPlace';
import { FACTORY_PAGE_LABELS } from './factoryMessages';
import { hashOfFactoryPage } from './factoryNav';
import { NO_FILTERS, withFactory } from './runFilters';
import { hashOfRun, hashOfRunsList } from './runsRoute';

/*
 * The breadcrumb bar at the top of every dashboard page: the workspace, the factory the page
 * belongs to (whose name opens its definition, with the picker beside it), the page, and the
 * item on it. `Consola / Overview`; `Consola / Software Factory / Runs` for the Runs list narrowed
 * to one factory; `Consola / Software Factory / Runs / <its request> / <a run>` for a run, which
 * always sits under its own factory, however the person came to it. The last crumb is the page
 * on screen.
 */

/** One crumb of the bar, in its order. */
export type Crumb =
  /** The workspace, which opens the dashboard's first page (Overview). */
  | { kind: 'workspace'; href: string }
  /**
   * The factory the page belongs to, opening its definition; `factory` is null while the list
   * that names it is still being read, which the bar keeps a crumb's room for.
   */
  | { kind: 'factory'; factory: NamedFactory | null; href: string | null }
  /**
   * A crumb on the way: a page (Runs), which keeps its width, or an item (a run's request), which
   * gives way first when the bar is narrow.
   */
  | { kind: 'link'; label: string; href: string; role: 'page' | 'item' }
  /** The page on screen; `label` is null while it is still being read (a run's title). */
  | { kind: 'here'; label: string | null };

/** What the bar knows of a run once its record, or the list that showed it, has been read. */
export type RunCrumbFacts = {
  readonly factory: NamedFactory;
  readonly title: string;
  /** The request that started it, on an automation run one did. */
  readonly parent: { readonly id: string; readonly title: string } | null;
};

/** What a run's page says in the bar for a run that is not there to show. */
export const RUN_NOT_FOUND = 'Not found';

export type CrumbsInput = {
  place: DashboardPlace;
  /** The name of the section on screen (Overview, Runs, Factories…), as the panel lists it. */
  sectionLabel: string;
  /** Where the workspace's crumb leads: the dashboard's first page. */
  home: string;
  /**
   * The factories the person sees: the list, `loading` while it is read, or `unread` when it
   * could not be (a factory is then named only where a run's record names it).
   */
  factories: readonly NamedFactory[] | 'loading' | 'unread';
  /** The run on screen, as far as it is known: `loading` until it is, `missing` when it is not there. */
  run: RunCrumbFacts | 'loading' | 'missing';
};

/** The bar's crumbs for the page on screen, the workspace first and the page itself last. */
export function crumbsOf({ place, sectionLabel, home, factories, run }: CrumbsInput): Crumb[] {
  const workspace: Crumb = { kind: 'workspace', href: home };
  const factoryCrumb = (factoryId: string | null): Crumb[] => {
    if (factoryId === null || factories === 'unread') return [];
    if (factories === 'loading') return [{ kind: 'factory', factory: null, href: null }];
    const factory = factories.find((listed) => listed.id === factoryId);
    return factory ? [{ kind: 'factory', factory, href: hashOfFactoryPage(factory.id) }] : [];
  };

  switch (place.kind) {
    case 'section':
      return [workspace, { kind: 'here', label: sectionLabel }];
    case 'factory':
      return [
        workspace,
        ...factoryCrumb(place.factoryId),
        { kind: 'here', label: FACTORY_PAGE_LABELS[place.page] },
      ];
    case 'runs':
      return [
        workspace,
        ...factoryCrumb(place.filters.factoryId),
        { kind: 'here', label: sectionLabel },
      ];
    case 'run': {
      if (run === 'missing') {
        return [
          workspace,
          { kind: 'link', label: sectionLabel, href: hashOfRunsList(NO_FILTERS), role: 'page' },
          { kind: 'here', label: RUN_NOT_FOUND },
        ];
      }
      if (run === 'loading') {
        return [
          workspace,
          { kind: 'factory', factory: null, href: null },
          { kind: 'link', label: sectionLabel, href: hashOfRunsList(NO_FILTERS), role: 'page' },
          { kind: 'here', label: null },
        ];
      }
      const { factory, parent, title } = run;
      return [
        workspace,
        { kind: 'factory', factory, href: hashOfFactoryPage(factory.id) },
        {
          kind: 'link',
          label: sectionLabel,
          href: hashOfRunsList(withFactory(NO_FILTERS, factory.id)),
          role: 'page',
        },
        ...(parent
          ? [
              {
                kind: 'link',
                label: parent.title,
                href: hashOfRun(parent.id),
                role: 'item',
              } as const,
            ]
          : []),
        { kind: 'here', label: title },
      ];
    }
  }
}
