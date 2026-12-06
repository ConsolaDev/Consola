import { createContext, useContext } from 'react';
import type { FactoriesState } from '../domain/factories';

/**
 * The factories the dashboard reads once (`useFactories`), handed to the pages that list them
 * (the Factories page) with what they may do: read them again, and open New factory, its name
 * filled in when one is given. The panel and the bar take the same list from `Dashboard` itself,
 * so every place agrees.
 */
export type HeldFactories = {
  state: FactoriesState | null;
  reload: () => Promise<void>;
  create: (name?: string) => void;
};

export const FactoriesContext = createContext<HeldFactories | null>(null);

/** The dashboard's factories, for a page inside it. */
export function useHeldFactories(): HeldFactories {
  const held = useContext(FactoriesContext);
  if (!held) throw new Error('A page that lists factories is shown inside the dashboard.');
  return held;
}
