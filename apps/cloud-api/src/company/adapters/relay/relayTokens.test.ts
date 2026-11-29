import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { relayTokens } from './relayTokens.js';

describe('relay tokens', () => {
  it('makes 32 random bytes in base64url, and hands back their SHA-256 in hex', () => {
    const one = relayTokens.mint();
    const two = relayTokens.mint();
    expect(one.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(one.token, 'base64url')).toHaveLength(32);
    expect(one.token).not.toBe(two.token);
    expect(one.hash).toBe(createHash('sha256').update(one.token, 'utf8').digest('hex'));
    expect(relayTokens.hashOf(one.token)).toBe(one.hash);
    expect(one.hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
