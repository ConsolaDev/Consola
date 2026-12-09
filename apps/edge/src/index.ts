/**
 * The Worker's entry: the edge (`edge.ts`) on the Workers runtime's own fetch, clock and console.
 * One edge per isolate, so its settings are read once and its Google ID token is shared.
 */
import { createEdge } from './edge.ts';
import { consoleLog } from './log.ts';
import type { RawSettings } from './settings.ts';

/** The page's files, and the settings the deploy uploads (`scripts/deploy.mjs`), read as text. */
type Env = RawSettings & { ASSETS: Fetcher };

const edge = createEdge({
  // Called as a plain function: the runtime's fetch refuses to run as another object's method.
  fetch: (request) => fetch(request),
  now: () => Date.now(),
  log: consoleLog,
});

export default {
  fetch: (request, env, ctx) => edge.fetch(request, env, ctx),
} satisfies ExportedHandler<Env>;
