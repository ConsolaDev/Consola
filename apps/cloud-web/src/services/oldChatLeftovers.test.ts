import { describe, expect, it } from 'vitest';
import { OLD_CHAT_DATABASES, sweepOldChatLeftoversIn } from './oldChatLeftovers';

/** A stand-in `localStorage` holding `keys`. */
function storageWith(keys: string[]) {
  const held = new Map(keys.map((key) => [key, 'x']));
  return {
    held,
    storage: {
      get length() {
        return held.size;
      },
      key: (index: number) => [...held.keys()][index] ?? null,
      removeItem: (key: string) => void held.delete(key),
    },
  };
}

describe("the old chat's leftovers", () => {
  it("remove t3's databases, those the browser lists too, and only the old chat's keys", async () => {
    const deleted: string[] = [];
    const { held, storage } = storageWith([
      't3code:theme',
      't3code:last-editor',
      'consola-agent-ui:session:cs-1',
      'consola-cloud:folds',
      'theme',
    ]);
    await sweepOldChatLeftoversIn({
      databases: {
        deleteDatabase: (name) => deleted.push(name),
        databases: async () => [{ name: 't3code:other' }, { name: 'sprocket-cache' }, {}],
      },
      storage,
    });
    expect(deleted.sort()).toEqual([...OLD_CHAT_DATABASES, 't3code:other'].sort());
    expect([...held.keys()]).toEqual(['consola-cloud:folds', 'theme']);
  });

  it('remove the known databases where the browser cannot list them, and skip a store that refuses', async () => {
    const deleted: string[] = [];
    await sweepOldChatLeftoversIn({
      databases: { deleteDatabase: (name) => deleted.push(name) },
      storage: {
        get length(): number {
          throw new Error('The storage is turned off.');
        },
        key: () => null,
        removeItem: () => {},
      },
    });
    expect(deleted).toEqual([...OLD_CHAT_DATABASES]);
  });

  it('find nothing to do with no store', async () => {
    await expect(sweepOldChatLeftoversIn({})).resolves.toBeUndefined();
  });
});
