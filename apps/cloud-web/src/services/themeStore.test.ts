import { afterEach, describe, expect, it, vi } from 'vitest';
import { THEME_KEY } from '../domain/theme';
import { onThemeCopyChange, readThemeCopy, writeThemeCopy } from './themeStore';

/** The tests run in Node, so the page's `window` is a stand-in with just what the module reads. */
function page(items: Map<string, string> = new Map()) {
  const listeners = new Set<(event: { key: string | null; newValue: string | null }) => void>();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
    },
    addEventListener: (_: string, listener: never) => listeners.add(listener),
    removeEventListener: (_: string, listener: never) => listeners.delete(listener),
  });
  const otherTabWrote = (key: string | null, newValue: string | null) => {
    for (const listener of listeners) listener({ key, newValue });
  };
  return { items, listeners, otherTabWrote };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('this browser’s copy of the theme', () => {
  it('holds nothing until a theme is written, then that theme', () => {
    const { items } = page();
    expect(readThemeCopy()).toBeNull();
    writeThemeCopy('dark');
    expect(readThemeCopy()).toBe('dark');
    expect(items.get(THEME_KEY)).toBe('dark');
  });

  it('reads what it cannot take as nothing', () => {
    page(new Map([[THEME_KEY, 'sepia']]));
    expect(readThemeCopy()).toBeNull();
  });

  it('is only a convenience: storage that refuses, or is missing, keeps nothing and never throws', () => {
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
    expect(readThemeCopy()).toBeNull();
    expect(() => writeThemeCopy('light')).not.toThrow();
    vi.stubGlobal('window', {});
    expect(readThemeCopy()).toBeNull();
    expect(() => writeThemeCopy('light')).not.toThrow();
    expect(onThemeCopyChange(() => {})).toBeTypeOf('function');
  });

  it('hears another tab’s theme, and nothing else it keeps', () => {
    const { listeners, otherTabWrote } = page();
    const heard: string[] = [];
    const stop = onThemeCopyChange((theme) => heard.push(theme));
    otherTabWrote(THEME_KEY, 'light');
    otherTabWrote('consola-cloud.panel', 'hidden');
    otherTabWrote(THEME_KEY, 'sepia');
    otherTabWrote(null, null);
    expect(heard).toEqual(['light']);
    stop();
    expect(listeners.size).toBe(0);
  });
});
