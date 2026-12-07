import { useSyncExternalStore } from 'react';
import type { RunCrumbFacts } from '../domain/crumbs';
import type { RunSummary } from '../domain/runs';

/*
 * What the breadcrumb bar and the panel know of each run: its factory and its title
 * (`RunCrumbFacts`). A run's page tells it once its record is read, and so does the Runs list for
 * every run it shows, so a run opened from it is named in the bar, under its own factory, before
 * its own record arrives, and the bar does not jump. It lives in the page's memory only, per
 * workspace, and a reload starts it empty.
 */

/** What is known of a run: what the bar says, `loading` until it is known, `missing` when it is not there. */
export type RunKnown = RunCrumbFacts | 'loading' | 'missing';

/** The most runs kept, so the page's memory does not grow without end; the oldest go first. */
const KEPT = 500;

const known = new Map<string, RunCrumbFacts | 'missing'>();
const listeners = new Set<() => void>();

const keyOf = (workspaceId: string, runId: string) => JSON.stringify([workspaceId, runId]);

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

function same(a: RunCrumbFacts | 'missing' | undefined, b: RunCrumbFacts | 'missing'): boolean {
  if (a === undefined || a === 'missing' || b === 'missing') return a === b;
  return a.title === b.title && a.factory.id === b.factory.id && a.factory.name === b.factory.name;
}

/** Keeps what is known of each run, telling the bar only when something changed. */
function keep(workspaceId: string, entries: ReadonlyArray<[string, RunCrumbFacts | 'missing']>) {
  let changed = false;
  for (const [runId, facts] of entries) {
    const key = keyOf(workspaceId, runId);
    if (same(known.get(key), facts)) continue;
    known.delete(key);
    known.set(key, facts);
    changed = true;
  }
  if (!changed) return;
  for (const key of known.keys()) {
    if (known.size <= KEPT) break;
    known.delete(key);
  }
  for (const listener of listeners) listener();
}

function factsOf(run: Pick<RunSummary, 'title' | 'factory'>): RunCrumbFacts {
  return { factory: { id: run.factory.id, name: run.factory.name }, title: run.title };
}

/** What a run's own record says of it. */
export function noteRunRead(workspaceId: string, run: RunSummary): void {
  keep(workspaceId, [[run.id, factsOf(run)]]);
}

/** A run whose page could not show it: the bar says it is not found, as the page does. */
export function noteRunMissing(workspaceId: string, runId: string): void {
  keep(workspaceId, [[runId, 'missing']]);
}

/** The runs a list shows. */
export function noteRunsListed(workspaceId: string, runs: readonly RunSummary[]): void {
  keep(
    workspaceId,
    runs.map((run): [string, RunCrumbFacts] => [run.id, factsOf(run)]),
  );
}

/** What is known of the run `runId` in the workspace, kept in step; `loading` for no run named. */
export function useRunKnown(workspaceId: string, runId: string | null): RunKnown {
  return useSyncExternalStore(subscribe, () =>
    runId === null ? 'loading' : (known.get(keyOf(workspaceId, runId)) ?? 'loading'),
  );
}
