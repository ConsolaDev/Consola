/// <reference types="vite/client" />
/**
 * Every zustand store of the renderer (`stores/*Store.ts`), so `setup.ts` can
 * put each back to the state it was created with after every test. A store
 * keeps module state outside zustand (a cache, a timer) only with its own
 * reset, which `setup.ts` calls beside this.
 */

interface Resettable {
  getInitialState(): unknown;
  setState(state: unknown, replace: true): void;
}

function isStore(value: unknown): value is Resettable {
  return (
    typeof value === 'function' &&
    typeof (value as Partial<Resettable>).getInitialState === 'function' &&
    typeof (value as Partial<Resettable>).setState === 'function'
  );
}

const modules = import.meta.glob<Record<string, unknown>>('../stores/*Store.ts', { eager: true });
const stores = Object.values(modules).flatMap((exports) => Object.values(exports).filter(isStore));

/** Puts every store back to the state it was created with. */
export function resetStores(): void {
  for (const store of stores) store.setState(store.getInitialState(), true);
}

/** How many stores `resetStores` resets, for the test that checks it finds them. */
export const storeCount = stores.length;
