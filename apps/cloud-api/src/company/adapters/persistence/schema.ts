import * as connectionTables from './connectionTables.js';
import * as slackTables from './slackTables.js';
import * as tables from './tables.js';

/** Company's tables, as one schema: `tables.ts`, and Slack's (`slackTables.ts`) and the connections' (`connectionTables.ts`). */
export const schema = { ...tables, ...slackTables, ...connectionTables };
