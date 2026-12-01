import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPanelShown, writePanelShown } from './panelStore';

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

describe('whether the panel is shown', () => {
  it('is shown until the person hides it, and kept', () => {
    storage();
    expect(readPanelShown()).toBe(true);
    writePanelShown(false);
    expect(readPanelShown()).toBe(false);
    writePanelShown(true);
    expect(readPanelShown()).toBe(true);
  });

  it('is only a convenience: storage that refuses, or is missing, shows the panel', () => {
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
    expect(readPanelShown()).toBe(true);
    expect(() => writePanelShown(false)).not.toThrow();

    vi.stubGlobal('window', {});
    expect(readPanelShown()).toBe(true);
    expect(() => writePanelShown(false)).not.toThrow();
  });
});
