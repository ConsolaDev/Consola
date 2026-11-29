import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createRelayTokens, relayTokenOf } from './relayTokens.js';

const SECRET = 'sprocket-relay-secret-0123456789abcdefghij';

/**
 * The test vector the relay's own test holds too (`apps/relay/src/adapters/node/node.test.ts`):
 * with this secret and these 32 bytes, the token is this, so the relay's check takes what the app
 * makes.
 */
const VECTOR = {
  secret: SECRET,
  random: Uint8Array.from({ length: 32 }, (_, index) => index),
  token: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh_eGcYa4bQmzdsRs1gfGNLb',
};

describe('relay tokens', () => {
  it('make 32 random bytes and their tag, in base64url, and hand back the whole token’s SHA-256', () => {
    const tokens = createRelayTokens(SECRET);
    const one = tokens.mint();
    const two = tokens.mint();
    expect(one.token).toMatch(/^[A-Za-z0-9_-]{64}$/);
    const bytes = Buffer.from(one.token, 'base64url');
    expect(bytes).toHaveLength(48);
    // The tag: the first 16 bytes of HMAC-SHA256 of the 32 random ones, under a key of the secret.
    const key = createHmac('sha256', SECRET).update('consola relay run token v1').digest();
    const tag = createHmac('sha256', key).update(bytes.subarray(0, 32)).digest().subarray(0, 16);
    expect(bytes.subarray(32).equals(tag)).toBe(true);
    expect(one.token).not.toBe(two.token);
    expect(one.hash).toBe(createHash('sha256').update(one.token, 'utf8').digest('hex'));
    expect(tokens.hashOf(one.token)).toBe(one.hash);
    expect(one.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('tag a token as the relay checks it', () => {
    expect(relayTokenOf(VECTOR.secret, VECTOR.random)).toBe(VECTOR.token);
    expect(relayTokenOf(`${VECTOR.secret}x`, VECTOR.random)).not.toBe(VECTOR.token);
  });

  it('make none with no relay configured, and still hash one', () => {
    const tokens = createRelayTokens(null);
    expect(() => tokens.mint()).toThrow('RELAY_SECRET');
    expect(tokens.hashOf(VECTOR.token)).toBe(
      createHash('sha256').update(VECTOR.token, 'utf8').digest('hex'),
    );
  });
});
