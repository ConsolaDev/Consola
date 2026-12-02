import * as connectionTables from './connectionTables.js';
import * as pluginTables from './pluginTables.js';
import * as slackTables from './slackTables.js';
import * as tables from './tables.js';

/** Company's tables, as one schema: `tables.ts`, and Slack's (`slackTables.ts`), the connections' (`connectionTables.ts`) and the plugins' (`pluginTables.ts`). */
export const schema = { ...tables, ...slackTables, ...connectionTables, ...pluginTables };
