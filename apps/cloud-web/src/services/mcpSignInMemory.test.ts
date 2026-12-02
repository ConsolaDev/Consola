import { afterEach, describe, expect, it, vi } from 'vitest';
import { rememberSignIn, takeRememberedSignIn } from './mcpSignInMemory';

/** The tests run in Node, so the page's `window` is a stand-in with just what the module reads. */
function storage(items: Map<string, string> = new Map()) {
  vi.stubGlobal('window', {
    sessionStorage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the connection a tab left to sign in', () => {
  it('is read back once', () => {
    storage();
    expect(takeRememberedSignIn()).toBeNull();
    rememberSignIn('c-1');
    expect(takeRememberedSignIn()).toBe('c-1');
    expect(takeRememberedSignIn()).toBeNull();
  });

  it('is only a convenience: storage that is missing remembers nothing', () => {
    vi.stubGlobal('window', {});
    rememberSignIn('c-1');
    expect(takeRememberedSignIn()).toBeNull();
  });
});
