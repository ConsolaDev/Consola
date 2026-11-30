export function copySorted<T>(
  values: readonly T[],
  compareFn?: (left: T, right: T) => number,
): T[] {
  return [...values].sort(compareFn);
}
