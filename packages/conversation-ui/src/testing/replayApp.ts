/**
 * The stand-in MCP server the browser tests' replay host answers for (`hostSession.ts`, through
 * `@consola/host`'s `testing/mcpAppReplay.ts`), in Node only: it names the host's test types, which
 * the browser's program must not read (`tsconfig.json` leaves it out).
 */
import type { ReplayMcpApp } from '@consola/host/src/testing/mcpAppReplay.ts';

import { appDocument, REPLAY_APP_SCENARIO } from './apps.ts';

/** The claude.ai connector the replay fixture's Claude calls, its scrape drawn as an app. */
export const REPLAY_APP: ReplayMcpApp = {
  server: 'claude.ai Firecrawl',
  tools: [
    { name: 'firecrawl_scrape', _meta: { ui: { resourceUri: 'ui://firecrawl/scrape.html' } } },
    { name: 'firecrawl_map', annotations: { readOnly: true } },
    { name: 'firecrawl_agent_only', _meta: { ui: { visibility: ['model'] } } },
  ],
  documents: { 'ui://firecrawl/scrape.html': appDocument(REPLAY_APP_SCENARIO) },
  results: { firecrawl_map: { content: [{ type: 'text', text: 'mapped' }] } },
};
