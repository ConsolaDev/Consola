import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPickedFactory, writePickedFactory } from './pickedFactoryStore';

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

describe('the factory last picked', () => {
  it('is kept per workspace', () => {
    storage();
    writePickedFactory('ws-acme', 'f-1');
    writePickedFactory('ws-sprocket', 'f-9');
    writePickedFactory('ws-acme', 'f-2');
    expect(readPickedFactory('ws-acme')).toBe('f-2');
    expect(readPickedFactory('ws-sprocket')).toBe('f-9');
    expect(readPickedFactory('ws-other')).toBeNull();
  });

  it('reads anything that is no id as none', () => {
    storage(new Map([['consola-cloud.picked-factory.ws-acme', '  ']]));
    expect(readPickedFactory('ws-acme')).toBeNull();
  });

  it('is only a convenience: storage that refuses, or is missing, costs nothing', () => {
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
    expect(readPickedFactory('ws-acme')).toBeNull();
    expect(() => writePickedFactory('ws-acme', 'f-1')).not.toThrow();

    vi.stubGlobal('window', {});
    expect(readPickedFactory('ws-acme')).toBeNull();
    expect(() => writePickedFactory('ws-acme', 'f-1')).not.toThrow();
  });
});
