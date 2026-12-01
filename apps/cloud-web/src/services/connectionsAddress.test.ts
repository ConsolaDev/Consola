import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectionPageReturnedTo } from './connectionsAddress';

/** The tests run in Node, so the page's `window` is a stand-in with just what the module reads. */
function pageAt(href: string) {
  const replaceState = vi.fn();
  vi.stubGlobal('window', { location: { href }, history: { replaceState } });
  return { replaceState };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('connectionPageReturnedTo', () => {
  it('names GitHub’s page for what GitHub sent back, and leaves the address alone', () => {
    const { replaceState } = pageAt(
      'http://localhost:5175/?github=connected#/settings/connections',
    );
    expect(connectionPageReturnedTo()).toBe('github');
    expect(replaceState).not.toHaveBeenCalled();
  });

  it('names GitHub’s page for a choice to make', () => {
    pageAt('http://localhost:5175/?github=choose&choice=eyJ3.c2ln#/settings/connections');
    expect(connectionPageReturnedTo()).toBe('github');
    pageAt('http://localhost:5175/?choice=eyJ3.c2ln#/settings/connections');
    expect(connectionPageReturnedTo()).toBe('github');
  });

  it('names Slack’s page for how an "Add to Slack" with no factory ended', () => {
    const { replaceState } = pageAt('http://localhost:5175/?slack=installed#/settings/connections');
    expect(connectionPageReturnedTo()).toBe('slack');
    expect(replaceState).not.toHaveBeenCalled();
  });

  it('names nothing when nothing came back', () => {
    pageAt('http://localhost:5175/?tab=1#/settings/connections');
    expect(connectionPageReturnedTo()).toBeNull();
  });
});
