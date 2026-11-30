import { favouritesText, readFavouritesText } from '../domain/modelFavourites';
import type { ModelFavourite } from '../domain/modelFavourites';

/*
 * The models the person starred in a session's model picker, in this browser's storage. Only a
 * convenience: storage that is missing, full or refused (a private window, blocked site data)
 * reads as none starred and keeps nothing, and the picker works the same.
 */

const KEY = 'consola-cloud.model-favourites';

/** The starred models, or none when storage holds nothing readable. */
export function readModelFavourites(): ModelFavourite[] {
  try {
    return readFavouritesText(window.localStorage.getItem(KEY));
  } catch {
    return [];
  }
}

/** Keeps the starred models, when storage takes them. */
export function writeModelFavourites(favourites: readonly ModelFavourite[]): void {
  try {
    window.localStorage.setItem(KEY, favouritesText(favourites));
  } catch {
    // Only a convenience: the picker works the same without it.
  }
}
