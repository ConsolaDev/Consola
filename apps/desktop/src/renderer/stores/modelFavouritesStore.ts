import { modelFavouritesOf } from '@consola/conversation-ui';
import type { ModelFavourite } from '@consola/conversation-ui';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

/**
 * The models the person starred in a conversation's model picker, by each model's driver and slug
 * (`@consola/conversation-ui`'s `ModelFavourite`), so a star holds in every session of that
 * harness. Kept in the renderer, on localStorage (`MODEL_FAVOURITES_STORAGE_KEY`), never in
 * `Preferences` or on a session's record: it is a convenience of this window's, and a profile
 * from another build, or junk, reads as what it holds that is well formed
 * (`modelFavouritesOf`), each once, at most `FAVOURITES_KEPT`.
 */

export const MODEL_FAVOURITES_STORAGE_KEY = 'consola-model-favourites';

interface ModelFavouritesState {
  readonly favourites: readonly ModelFavourite[];
  /** The favourites the picker hands back: its whole list, a star added or taken away. */
  setFavourites(favourites: readonly ModelFavourite[]): void;
}

/** What is written: the favourites alone. */
export function partializeModelFavourites(state: ModelFavouritesState): {
  favourites: readonly ModelFavourite[];
} {
  return { favourites: state.favourites };
}

/**
 * Folds what storage holds into fresh state: only well-formed favourites, each once, the newest
 * kept past the cap. Nothing in it is spread over `current`, and nothing found there throws.
 */
export function mergeModelFavourites(
  persisted: unknown,
  current: ModelFavouritesState,
): ModelFavouritesState {
  const saved =
    typeof persisted === 'object' && persisted !== null && !Array.isArray(persisted)
      ? (persisted as Record<string, unknown>)
      : {};
  return { ...current, favourites: modelFavouritesOf(saved.favourites) };
}

export const useModelFavouritesStore = create<ModelFavouritesState>()(
  persist(
    (set) => ({
      favourites: [],
      setFavourites(favourites) {
        set({ favourites: modelFavouritesOf(favourites) });
      },
    }),
    {
      name: MODEL_FAVOURITES_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: partializeModelFavourites,
      merge: mergeModelFavourites,
    },
  ),
);
