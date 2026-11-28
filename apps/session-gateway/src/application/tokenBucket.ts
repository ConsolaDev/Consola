import type { Clock } from './ports.js';

/**
 * A token bucket on the gateway's clock: `perSecond` tokens a second, up to `burst` held. Each
 * `take` spends one, or answers false when none is left.
 */
export function tokenBucket(clock: Clock, perSecond: number, burst: number) {
  let tokens = burst;
  let at = clock.nowMs();
  return {
    take(): boolean {
      const now = clock.nowMs();
      tokens = Math.min(burst, tokens + ((now - at) / 1000) * perSecond);
      at = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}

export type TokenBucket = ReturnType<typeof tokenBucket>;
