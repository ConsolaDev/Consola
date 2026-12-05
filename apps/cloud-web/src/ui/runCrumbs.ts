import { useSyncExternalStore } from 'react';
import type { RunCrumbFacts } from '../domain/crumbs';
import type { RunDetail, RunSummary } from '../domain/runs';

/*
 * What the breadcrumb bar and the panel know of each run: its factory, its title and the request
 * that started it (`RunCrumbFacts`). A run's page tells it once its record is read, and so do the
 * Runs list and a request's page for every run they show, so a run opened from either is named
 * in the bar, under its own factory, before its own record arrives, and the bar does not jump.
 * It lives in the page's memory only, per workspace, and a reload starts it empty.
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
  return (
    a.title === b.title &&
    a.factory.id === b.factory.id &&
    a.factory.name === b.factory.name &&
    a.parent?.id === b.parent?.id &&
    a.parent?.title === b.parent?.title
  );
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

function factsOf(
  run: Pick<RunSummary, 'title' | 'factory'>,
  parent: RunCrumbFacts['parent'],
): RunCrumbFacts {
  return { factory: { id: run.factory.id, name: run.factory.name }, title: run.title, parent };
}

/**
 * What a run's own record says: the run, the request that started it, and the automations it
 * started, which are named under it.
 */
export function noteRunRead(workspaceId: string, detail: RunDetail): void {
  const { run } = detail;
  const parent = detail.parent ? { id: detail.parent.id, title: detail.parent.title } : null;
  keep(workspaceId, [
    [run.id, factsOf(run, parent)],
    ...detail.children.map((child): [string, RunCrumbFacts] => [
      child.id,
      factsOf(child, { id: run.id, title: run.title }),
    ]),
  ]);
}

/** A run whose page could not show it: the bar says it is not found, as the page does. */
export function noteRunMissing(workspaceId: string, runId: string): void {
  keep(workspaceId, [[runId, 'missing']]);
}

/**
 * The runs a list shows, and the automations shown under its opened requests. A run the list
 * names a request for, but does not show that request, is left for its own page to tell.
 */
export function noteRunsListed(
  workspaceId: string,
  runs: readonly RunSummary[],
  childrenOf: Readonly<Record<string, readonly RunSummary[]>>,
): void {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const entries: Array<[string, RunCrumbFacts]> = [];
  for (const run of runs) {
    const parent = run.parentId === null ? null : byId.get(run.parentId);
    if (parent === undefined) continue;
    entries.push([run.id, factsOf(run, parent ? { id: parent.id, title: parent.title } : null)]);
  }
  for (const [requestId, children] of Object.entries(childrenOf)) {
    const request = byId.get(requestId);
    if (!request) continue;
    for (const child of children) {
      entries.push([child.id, factsOf(child, { id: request.id, title: request.title })]);
    }
  }
  keep(workspaceId, entries);
}

/** What is known of the run `runId` in the workspace, kept in step; `loading` for no run named. */
export function useRunKnown(workspaceId: string, runId: string | null): RunKnown {
  return useSyncExternalStore(subscribe, () =>
    runId === null ? 'loading' : (known.get(keyOf(workspaceId, runId)) ?? 'loading'),
  );
}
