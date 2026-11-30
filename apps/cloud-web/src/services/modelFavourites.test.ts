import { afterEach, describe, expect, it, vi } from 'vitest';
import { readModelFavourites, writeModelFavourites } from './modelFavourites';

/** The tests run in Node, so the page's `window` is a stand-in with just what the module reads. */
function storage(items: Map<string, string> = new Map()) {
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
    },
  });
  return items;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the starred models', () => {
  it('are kept in this browser', () => {
    const items = storage();
    writeModelFavourites([{ driver: 'claudeAgent', model: 'claude-opus-5-5' }]);
    expect(readModelFavourites()).toEqual([{ driver: 'claudeAgent', model: 'claude-opus-5-5' }]);
    expect([...items.keys()]).toEqual(['consola-cloud.model-favourites']);
  });

  it('read anything unreadable as none', () => {
    storage(new Map([['consola-cloud.model-favourites', '{nope']]));
    expect(readModelFavourites()).toEqual([]);
  });

  it('are only a convenience: storage that refuses, or is missing, costs nothing', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('SecurityError');
        },
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
      },
    });
    expect(readModelFavourites()).toEqual([]);
    expect(() => writeModelFavourites([])).not.toThrow();

    vi.stubGlobal('window', {});
    expect(readModelFavourites()).toEqual([]);
    expect(() => writeModelFavourites([])).not.toThrow();
  });
});
