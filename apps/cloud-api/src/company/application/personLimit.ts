import type { Clock } from './ports.js';

/**
 * Holds each person to `most` of something in any `seconds`, counted in memory, per API process: what
 * has the relay ask an address a person chose. Counts one for the person it is asked of, unless they
 * had that many already.
 */
export function createPersonLimit(
  clock: Clock,
  { most, seconds }: { most: number; seconds: number },
): (personId: string) => boolean {
  const counted = new Map<string, number[]>();
  return (personId) => {
    const now = clock.nowSeconds();
    for (const [person, times] of counted) {
      const recent = times.filter((time) => time > now - seconds);
      if (recent.length === 0) counted.delete(person);
      else counted.set(person, recent);
    }
    const mine = counted.get(personId) ?? [];
    if (mine.length >= most) return false;
    counted.set(personId, [...mine, now]);
    return true;
  };
}
