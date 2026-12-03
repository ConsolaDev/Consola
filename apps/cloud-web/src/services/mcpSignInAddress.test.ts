import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onStillHere, SIGN_IN_OPENS_MS, takeMcpSignInResult } from './mcpSignInAddress';

/** The tests run in Node, so the page's `window` is a stand-in with just what the module reads. */
function pageAt(href: string) {
  const location = { href };
  const replaceState = vi.fn((_state: unknown, _title: string, url: string) => {
    location.href = new URL(url, location.href).href;
  });
  vi.stubGlobal('window', { location, history: { replaceState } });
  return { location, replaceState };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('onStillHere', () => {
  function page() {
    const listeners = new Set<(event: { persisted: boolean }) => void>();
    vi.stubGlobal('window', {
      addEventListener: (_: string, listener: (event: { persisted: boolean }) => void) =>
        listeners.add(listener),
      removeEventListener: (_: string, listener: (event: { persisted: boolean }) => void) =>
        listeners.delete(listener),
    });
    const heard = vi.fn();
    const stop = onStillHere(heard);
    const show = (persisted: boolean) => {
      for (const listener of listeners) listener({ persisted });
    };
    return { heard, stop, show };
  }

  it('hears once that the sign-in page has not opened some seconds after going', () => {
    const { heard, show } = page();
    vi.advanceTimersByTime(SIGN_IN_OPENS_MS - 1);
    expect(heard).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    show(true);
    expect(heard.mock.calls).toEqual([['not-opened']]);
  });

  it('hears once that the person came back to the page the browser kept', () => {
    const { heard, show } = page();
    // The page as it first loads is shown too.
    show(false);
    expect(heard).not.toHaveBeenCalled();
    show(true);
    vi.runAllTimers();
    expect(heard.mock.calls).toEqual([['back']]);
  });

  it('hears nothing once stopped', () => {
    const { heard, stop, show } = page();
    stop();
    show(true);
    vi.runAllTimers();
    expect(heard).not.toHaveBeenCalled();
  });
});

describe('takeMcpSignInResult', () => {
  it('is null and leaves the address alone without a result', () => {
    const { replaceState } = pageAt('http://localhost:5175/?tab=1#/mcps');
    expect(takeMcpSignInResult()).toBeNull();
    vi.runAllTimers();
    expect(replaceState).not.toHaveBeenCalled();
  });

  it('reads the same to both runs of an effect, as StrictMode runs one in development', () => {
    const { location, replaceState } = pageAt('http://localhost:5175/?mcp=denied&tab=1#/mcps/c-1');
    expect(takeMcpSignInResult()).toBe('denied');
    expect(takeMcpSignInResult()).toBe('denied');
    vi.runAllTimers();
    expect(location.href).toBe('http://localhost:5175/?tab=1#/mcps/c-1');
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(takeMcpSignInResult()).toBeNull();
  });

  it('keeps where the page went before the address was cleared', () => {
    const { location } = pageAt('http://localhost:5175/?mcp=connected#/mcps');
    expect(takeMcpSignInResult()).toBe('connected');
    location.href = 'http://localhost:5175/?mcp=connected#/mcps/c-1';
    vi.runAllTimers();
    expect(location.href).toBe('http://localhost:5175/#/mcps/c-1');
  });

  it('reads a result it does not know as unknown, and still clears it', () => {
    const { location } = pageAt('http://localhost:5175/?mcp=%3Cscript%3E#/mcps');
    expect(takeMcpSignInResult()).toBe('unknown');
    vi.runAllTimers();
    expect(location.href).toBe('http://localhost:5175/#/mcps');
  });
});
