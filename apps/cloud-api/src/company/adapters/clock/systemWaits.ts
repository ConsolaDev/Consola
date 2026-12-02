import type { Waits } from '../../application/connectionPorts.js';

/** Waits on the machine's timers. A wait ended early leaves no timer behind. */
export const systemWaits: Waits = {
  wait: (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      }
      signal?.addEventListener('abort', done, { once: true });
    }),
};
