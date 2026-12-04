/**
 * What the person opened in a work log: turns, groups and rows, and how far a group was scrolled.
 * Kept per thread in the page's memory, so it survives a row that scrolls out of sight and a pane
 * that is drawn again, and goes with the page.
 */

import type { DrawnGroup } from './drawn.ts';

const THREADS_KEPT = 30;

export class LogState {
  /** What was last drawn of each group, by its entry, so it is drawn on from there. */
  readonly drawn = new Map<string, DrawnGroup>();
  /** The row the keyboard is on. */
  focused: string | null = null;
  /** The turns and attempts that are open: the same set until one of them opens or closes. */
  folds: ReadonlySet<string> = new Set();
  /** How far each open group was scrolled, by its entry. */
  readonly scrolled = new Map<string, number>();
  /**
   * What the person opened in a turn that ran then, by its rows: the turn stays open around it once
   * it ends. The same set until it changes.
   */
  keptOpen: ReadonlySet<string> = new Set();
  readonly #openKeys = new Set<string>();
  /** Whether a row is in a turn that runs now. */
  #runs: (row: string) => boolean = () => false;
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  isOpen(key: string): boolean {
    return this.#openKeys.has(key);
  }

  /** Which of some steps are open: equal while the same ones are. */
  openOf(steps: ReadonlyArray<{ readonly key: string }>): string {
    return steps
      .filter(({ key }) => this.#openKeys.has(key))
      .map(({ key }) => key)
      .join('\n');
  }

  /** Opens or closes `keys` together. */
  setOpen(keys: readonly string[], opened: boolean): void {
    for (const key of keys) {
      if (opened) this.#openKeys.add(key);
      else this.#openKeys.delete(key);
    }
    // Once its turn is over, closing a row folds nothing away: only the turn's own line does.
    const rows = keys.map((key) => key.replace(/^work:/, '')).filter((row) => this.#runs(row));
    if (opened) this.#keep([...this.keptOpen, ...rows]);
    else this.#keep([...this.keptOpen].filter((row) => !rows.includes(row)));
    this.#changed();
  }

  /** Opens or closes a fold by its line. `rows` are the ones it was kept open for: no more. */
  setFold(id: string, opened: boolean, rows: readonly string[] = []): void {
    const folds = new Set(this.folds);
    if (opened) folds.add(id);
    else folds.delete(id);
    this.folds = folds;
    this.#keep([...this.keptOpen].filter((row) => !rows.includes(row)));
    this.#changed();
  }

  /** Says how to tell whether a row is in a turn that runs now. */
  follow(runs: (row: string) => boolean): void {
    this.#runs = runs;
  }

  #keep(rows: readonly string[]): void {
    const next = new Set(rows);
    if (next.size === this.keptOpen.size && rows.every((row) => this.keptOpen.has(row))) return;
    this.keptOpen = next;
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }
}

const states = new Map<string, LogState>();

/** The log state of a thread, made on the first ask. The threads asked for least recently go. */
export function logStateOf(threadId: string): LogState {
  const state = states.get(threadId) ?? new LogState();
  states.delete(threadId);
  states.set(threadId, state);
  for (const oldest of states.keys()) {
    if (states.size <= THREADS_KEPT) break;
    states.delete(oldest);
  }
  return state;
}

/** Forgets every thread's state, for a test that starts anew. */
export function forgetLogStates(): void {
  states.clear();
}
