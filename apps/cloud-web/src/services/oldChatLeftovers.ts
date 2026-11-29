/*
 * What the chat this app showed before (`@consola/agent-ui`, t3's web chat) left in a browser
 * that ran it: t3's IndexedDB databases, its connection catalog among them
 * (`t3code:connection-runtime`, which kept hosts' passes, expired now, and cached snapshots of
 * conversations), and its `localStorage` keys (`t3code:*`, and agent-ui's own records of the
 * sessions it registered, `consola-agent-ui:*`). Nothing reads them any more, so the session's
 * page sweeps them, once per page load. A browser that never ran that chat has none, and the
 * sweep finds nothing.
 */

/** t3's IndexedDB databases, by name: the ones its chat's code opens. */
export const OLD_CHAT_DATABASES: readonly string[] = [
  't3code:connection-runtime',
  't3code:cloud-auth',
  't3code:browser-history:v1',
  't3code:project-favicons',
];

/** The prefix of every database and key the old chat kept. */
export const OLD_CHAT_PREFIXES: readonly string[] = ['t3code:', 'consola-agent-ui:'];

/** Where the sweep looks: the page's IndexedDB and `localStorage`, or a test's. */
export type LeftoverStores = {
  readonly databases?: {
    readonly deleteDatabase: (name: string) => void;
    /** Every database's name, where the browser can list them. */
    readonly databases?: () => Promise<ReadonlyArray<{ readonly name?: string }>>;
  };
  readonly storage?: Pick<Storage, 'length' | 'key' | 'removeItem'>;
};

const isOld = (name: string) => OLD_CHAT_PREFIXES.some((prefix) => name.startsWith(prefix));

/** Says a sweep that failed, once, and goes on: a leftover costs nothing but space. */
const warn = (what: string, error: unknown) =>
  console.warn(
    `The old chat's ${what} could not be removed from this browser.`,
    error instanceof Error ? error.message : String(error),
  );

/**
 * Removes every database and key the old chat kept from `stores`: the known databases, and any
 * other the browser lists under its prefixes. Answers once the deletions are asked for; a store
 * that refuses (storage turned off, a private window) is skipped, with a warning.
 */
export async function sweepOldChatLeftoversIn(stores: LeftoverStores): Promise<void> {
  const { databases, storage } = stores;
  if (databases) {
    try {
      const listed = (await databases.databases?.()) ?? [];
      const names = new Set(OLD_CHAT_DATABASES);
      for (const { name } of listed) if (name !== undefined && isOld(name)) names.add(name);
      for (const name of names) databases.deleteDatabase(name);
    } catch (error) {
      warn('databases', error);
    }
  }
  if (storage) {
    try {
      const keys: string[] = [];
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key !== null && isOld(key)) keys.push(key);
      }
      for (const key of keys) storage.removeItem(key);
    } catch (error) {
      warn('saved settings', error);
    }
  }
}

/** The page's own stores, those it can reach: reading `localStorage` alone can throw. */
function pageStores(): LeftoverStores {
  let storage: LeftoverStores['storage'];
  try {
    storage = typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    storage = undefined;
  }
  const databases =
    typeof indexedDB === 'undefined'
      ? undefined
      : {
          deleteDatabase: (name: string) => indexedDB.deleteDatabase(name),
          databases:
            typeof indexedDB.databases === 'function' ? () => indexedDB.databases() : undefined,
        };
  return { databases, storage };
}

let swept = false;

/** Sweeps the old chat's leftovers from this browser, once per page load. */
export function sweepOldChatLeftovers(): void {
  if (swept) return;
  swept = true;
  void sweepOldChatLeftoversIn(pageStores());
}
