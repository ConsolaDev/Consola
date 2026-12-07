/**
 * Where a thread's timeline was when it was last taken off the page: how far it was scrolled, and
 * how tall its rows were, so that coming back draws the same rows in the same place. Kept in the
 * page's memory, for the last threads left.
 */
import type { VirtualItem } from '@tanstack/react-virtual';

export interface TimelinePlace {
  readonly top: number;
  readonly sizes: VirtualItem[];
}

const PLACES_KEPT = 30;
const places = new Map<string, TimelinePlace>();

export function keepPlace(threadId: string, place: TimelinePlace): void {
  places.delete(threadId);
  places.set(threadId, place);
  for (const oldest of places.keys()) {
    if (places.size <= PLACES_KEPT) break;
    places.delete(oldest);
  }
}

export const placeOf = (threadId: string | undefined): TimelinePlace | undefined =>
  threadId === undefined ? undefined : places.get(threadId);

/** Forgets every place, for a test that starts anew. */
export function forgetPlaces(): void {
  places.clear();
}
