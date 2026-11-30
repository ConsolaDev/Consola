import { useCallback, useState } from 'react';
import type { ModelFavourite } from '../domain/modelFavourites';
import { readModelFavourites, writeModelFavourites } from '../services/modelFavourites';

/**
 * The models the person starred in a session's model picker: read once from this browser as the
 * chat mounts, and written back on each change (`services/modelFavourites.ts`).
 */
export function useModelFavourites(): readonly [
  readonly ModelFavourite[],
  (favourites: readonly ModelFavourite[]) => void,
] {
  const [favourites, setFavourites] = useState<readonly ModelFavourite[]>(readModelFavourites);
  const change = useCallback((next: readonly ModelFavourite[]) => {
    setFavourites(next);
    writeModelFavourites(next);
  }, []);
  return [favourites, change] as const;
}
