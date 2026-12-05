import { filtersOfQuery, NO_FILTERS, queryOfFilters } from './runFilters';
import type { RunFilters } from './runFilters';

/**
 * Where the Runs section is, as the address names it. The list is `#/runs`, its filters after a
 * `?` (`runFilters.ts`); one run is `#/runs/<runId>`, and whatever follows its `?` (a place an
 * older build kept there) is let go. All of it is the section's own part of the hash
 * (`sections.ts`), so the dashboard opens Runs for any.
 */

export const RUNS_SECTION_ID = 'runs';

export type RunsRoute = { kind: 'list'; filters: RunFilters } | { kind: 'run'; runId: string };

/** The Sessions section's addresses, before sessions were shown by their runs. */
const OLD_SESSIONS_HASH = /^#\/sessions(?:\/([^?]*))?(?:\?.*)?$/s;

/** The form that started a session, where a session's id would be. */
const OLD_NEW_SESSION = 'new';

/**
 * Where an address of the Sessions section leads now, or null for any other: a session's
 * (`#/sessions/<id>`) to the run its conversation is in, whose id is the session's, and the list
 * and the form that started one to the list of runs. A session no factory started has no run, so
 * its address leads to a run that is not there, and the run's page says so.
 */
export function runsHashOfOldSession(hash: string): string | null {
  const match = OLD_SESSIONS_HASH.exec(hash);
  if (!match) return null;
  // One segment, a slash at its end allowed; an id's own slashes are escaped.
  const path = (match[1] ?? '').replace(/\/+$/, '');
  if (path !== '' && path !== OLD_NEW_SESSION && !path.includes('/')) {
    try {
      return hashOfRun(decodeURIComponent(path));
    } catch {
      // A malformed escape: no session, so the list.
    }
  }
  return hashOfRunsList(NO_FILTERS);
}

const RUNS_HASH = /^#\/runs(?:\/([^?]*))?(?:\?(.*))?$/s;

/** Where a hash puts the Runs section; a hash outside it, or one it cannot read, is the list. */
export function runsRouteOfHash(hash: string): RunsRoute {
  const match = RUNS_HASH.exec(hash);
  // One segment, a slash at its end allowed; an id's own slashes are escaped (`hashOfRun`).
  const path = (match?.[1] ?? '').replace(/\/+$/, '');
  if (path !== '' && !path.includes('/')) {
    try {
      return { kind: 'run', runId: decodeURIComponent(path) };
    } catch {
      // A malformed escape: no run, so the list.
    }
  }
  return { kind: 'list', filters: filtersOfQuery(match?.[2] ?? '') };
}

/** The hash that shows the list narrowed by `filters`. */
export function hashOfRunsList(filters: RunFilters): string {
  const query = queryOfFilters(filters);
  return query === '' ? `#/${RUNS_SECTION_ID}` : `#/${RUNS_SECTION_ID}?${query}`;
}

/** The hash that shows one run. */
export function hashOfRun(runId: string): string {
  return `#/${RUNS_SECTION_ID}/${encodeURIComponent(runId)}`;
}
