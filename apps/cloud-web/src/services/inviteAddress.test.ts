import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentInviteToken, leaveInvite, onInviteChange } from './inviteAddress';

function pageAt(hash: string) {
  const listeners = new Set<() => void>();
  const location = { hash, replace: vi.fn() };
  vi.stubGlobal('window', {
    location,
    addEventListener: (type: string, listener: () => void) => {
      if (type === 'hashchange') listeners.add(listener);
    },
    removeEventListener: (type: string, listener: () => void) => {
      if (type === 'hashchange') listeners.delete(listener);
    },
  });
  const moveTo = (next: string) => {
    location.hash = next;
    for (const listener of listeners) listener();
  };
  return { location, listeners, moveTo };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the invite page’s address', () => {
  it('names the token, or none', () => {
    pageAt('#/invite/tok%2Ben');
    expect(currentInviteToken()).toBe('tok+en');
    pageAt('#/overview');
    expect(currentInviteToken()).toBeNull();
  });

  it('is heard as it changes, until stopped', () => {
    const { moveTo, listeners } = pageAt('#/overview');
    const heard: Array<string | null> = [];
    const stop = onInviteChange((token) => heard.push(token));
    moveTo('#/invite/abc');
    moveTo('#/runs');
    stop();
    expect(heard).toEqual(['abc', null]);
    expect(listeners.size).toBe(0);
  });

  it('is left for the dashboard, in its place in the history', () => {
    const { location } = pageAt('#/invite/abc');
    leaveInvite();
    expect(location.replace).toHaveBeenCalledWith('#/');
  });
});
