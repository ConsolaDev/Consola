/** Runs `work` in a lane, after the lane's earlier work, and answers what it answers. */
export type RunInLane = <T>(lane: string, work: () => Promise<T>) => Promise<T>;

/**
 * A queue of lanes: each lane's work runs one at a time, in order, and at most `atOnce` lanes run
 * at a time, each in its turn. So one lane's work, however much, waits behind itself, and never
 * keeps the others from their turn.
 */
export function createLanes(atOnce: number): RunInLane {
  const waiting = new Map<string, Array<() => Promise<unknown>>>();
  const running = new Set<string>();
  /** The lanes with work waiting that do not run, in their turn. */
  const turns: string[] = [];

  const next = () => {
    while (running.size < atOnce) {
      const lane = turns.shift();
      if (lane === undefined) return;
      const work = waiting.get(lane)?.shift();
      if (!work) continue;
      running.add(lane);
      void work().finally(() => {
        running.delete(lane);
        if (waiting.get(lane)?.length) turns.push(lane);
        else waiting.delete(lane);
        next();
      });
    }
  };

  return (lane, work) =>
    new Promise((resolve, reject) => {
      const job = async () => {
        try {
          resolve(await work());
        } catch (error) {
          reject(error instanceof Error ? error : new Error('A lane’s work failed.'));
        }
      };
      const waits = waiting.get(lane);
      if (waits) waits.push(job);
      else waiting.set(lane, [job]);
      if (!running.has(lane) && !turns.includes(lane)) turns.push(lane);
      next();
    });
}
