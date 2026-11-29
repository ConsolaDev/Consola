import { describe, expect, it } from 'vitest';
import { inviteTokens } from './inviteTokens.js';

describe('inviteTokens', () => {
  it('makes a 43-character base64url token', () => {
    expect(inviteTokens.newToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('makes a different token each time', () => {
    expect(inviteTokens.newToken()).not.toBe(inviteTokens.newToken());
  });

  it('hashes to 64 hex characters, the same every time, differently per token', () => {
    const hash = inviteTokens.hashOf('sprocket-token');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(inviteTokens.hashOf('sprocket-token')).toBe(hash);
    expect(inviteTokens.hashOf('other-token')).not.toBe(hash);
  });
});
