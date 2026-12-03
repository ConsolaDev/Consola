/**
 * Keeps what the person reads where it stands when the list changes above it: a turn that ends
 * folds the steps over a message they went to. Pure.
 */

/** An entry of the list as the virtualizer laid it out. */
export interface LaidEntry {
  readonly key: string | number | bigint;
  readonly start: number;
  readonly end: number;
}

/**
 * How far down what shows below `viewTop` moved from one list to the next: by the first entry that
 * shows and is in both. 0 when none is.
 */
export function movedBy(
  before: readonly LaidEntry[],
  after: readonly LaidEntry[],
  viewTop: number,
): number {
  for (const { key, start, end } of before) {
    if (end <= viewTop) continue;
    const now = after.find((entry) => entry.key === key);
    if (now !== undefined) return now.start - start;
  }
  return 0;
}
