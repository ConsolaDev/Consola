/**
 * What the person opened in a work log: turns, groups and rows, and how far a group was scrolled.
 * Kept per thread in the page's memory, so it survives a row that scrolls out of sight and a pane
 * that is drawn again, and goes with the page.
 */

const THREADS_KEPT = 30;

export class LogState {
  /** The turns and attempts that are open: the same set until one of them opens or closes. */
  folds: ReadonlySet<string> = new Set();
  /** How far each open group was scrolled, by its entry. */
  readonly scrolled = new Map<string, number>();
  readonly #openKeys = new Set<string>();
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  isOpen(key: string): boolean {
    return this.#openKeys.has(key);
  }

  /** Opens or closes `keys` together. */
  setOpen(keys: readonly string[], opened: boolean): void {
    for (const key of keys) {
      if (opened) this.#openKeys.add(key);
      else this.#openKeys.delete(key);
    }
    this.#changed();
  }

  setFold(id: string, opened: boolean): void {
    const folds = new Set(this.folds);
    if (opened) folds.add(id);
    else folds.delete(id);
    this.folds = folds;
    this.#changed();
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
