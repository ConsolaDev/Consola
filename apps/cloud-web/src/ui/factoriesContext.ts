import { createContext, useContext } from 'react';
import type { NamedFactory } from '../domain/dashboardPlace';
import type { FactoriesState } from '../domain/factories';
import type { StarFailure } from './useFactoryStars';

/**
 * The factories the dashboard reads once (`useFactories`), handed to the pages that list them
 * (the Factories page) with what they may do: read them again, open New factory, its name
 * filled in when one is given, and star one. The list holds the person's presses of stars
 * already (`shownWithPresses`). The panel and the bar take the same list from `Dashboard`
 * itself, so every place agrees.
 */
export type CreateFactoryOptions = string | { name?: string; templateId?: string };

export type HeldFactories = {
  state: FactoriesState | null;
  reload: () => Promise<void>;
  create: (options?: CreateFactoryOptions) => void;
  /** Stars the factory for the person, or takes their star off it (`useFactoryStars`). */
  setStar: (factory: NamedFactory, starred: boolean) => void;
  /** A press of a star that did not hold, said until the next press. */
  starFailure: StarFailure | null;
};

export const FactoriesContext = createContext<HeldFactories | null>(null);

/** The dashboard's factories, for a page inside it. */
export function useHeldFactories(): HeldFactories {
  const held = useContext(FactoriesContext);
  if (!held) throw new Error('A page that lists factories is shown inside the dashboard.');
  return held;
}
