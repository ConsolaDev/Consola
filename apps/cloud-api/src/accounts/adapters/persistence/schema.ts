import * as auth from './auth-schema.js';
import * as tables from './tables.js';

/**
 * Every table accounts holds: Better Auth's, generated into `auth-schema.ts` (people, their
 * sessions, workspaces and memberships), and `tables.ts`, accounts' own (the invite send log). The company part's tables are its own, and accounts'
 * stores never read them.
 */
export const schema = { ...auth, ...tables };
