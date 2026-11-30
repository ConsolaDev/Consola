/*
 * The models the person starred in a session's model picker, as this browser keeps them: each by
 * its harness's driver and its slug (`@consola/conversation-ui`'s `ModelFavourite`), so a star
 * holds in every session of that harness. Stored as JSON, read back defensively: anything that is
 * not a well-formed entry is dropped, each kept once, and only the newest `FAVOURITES_KEPT`.
 */

export type ModelFavourite = { readonly driver: string; readonly model: string };

/** How many favourites are kept: the newest, past this. */
export const FAVOURITES_KEPT = 50;

/** The favourites `text` holds, or none when it holds nothing readable. */
export function readFavouritesText(text: string | null): ModelFavourite[] {
  if (text === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const kept: ModelFavourite[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { driver, model } = entry as Record<string, unknown>;
    if (typeof driver !== 'string' || typeof model !== 'string') continue;
    if (driver.length === 0 || model.length === 0) continue;
    if (kept.some((each) => each.driver === driver && each.model === model)) continue;
    kept.push({ driver, model });
  }
  return kept.slice(-FAVOURITES_KEPT);
}

/** The favourites as they are stored. */
export function favouritesText(favourites: readonly ModelFavourite[]): string {
  return JSON.stringify(
    favourites.slice(-FAVOURITES_KEPT).map(({ driver, model }) => ({ driver, model })),
  );
}
