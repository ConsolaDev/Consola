import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { SignInRandom, SignInStateSigner } from '../../application/connectionPorts.js';

/** What the state's key is derived for, so it is never another state's key. */
const KEY_PURPOSE = 'consola cloud: the state of an MCP sign-in';

/** Longer than any state this signs, so a long text is refused before it is read. */
const MAX_LENGTH = 200;

/** A pending sign-in's id, a dot, its expiry in seconds, a dot, and the MAC of both. */
const STATE = /^([A-Za-z0-9_-]{1,100})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;

/**
 * Signs an MCP sign-in's state with HMAC-SHA256, under a key derived from `secret` (the service's
 * own, `BETTER_AUTH_SECRET`) with HKDF for this purpose alone, so it is never a GitHub Connect's or
 * an "Add to Slack"'s key. The state is the pending sign-in's id, its expiry and their MAC, and
 * nothing else goes to the service. Reading refuses a long text first, then the exact shape, then
 * checks the MAC in constant time. Whether it is in time, this session's and unused is the use
 * case's to say.
 */
export function createSignInStateSigner(secret: string): SignInStateSigner {
  const key = Buffer.from(hkdfSync('sha256', secret, '', KEY_PURPOSE, 32));
  const macOf = (body: string) => createHmac('sha256', key).update(body).digest();

  return {
    sign(state) {
      const body = `${state.signInId}.${state.expiresAt}`;
      return `${body}.${macOf(body).toString('base64url')}`;
    },

    read(token) {
      if (token.length > MAX_LENGTH) return null;
      const parts = STATE.exec(token);
      if (parts === null) return null;
      const [, signInId = '', expiresAt = '', mac = ''] = parts;
      const given = Buffer.from(mac, 'base64url');
      const expected = macOf(`${signInId}.${expiresAt}`);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      return { signInId, expiresAt: Number(expiresAt) };
    },
  };
}

/**
 * PKCE (RFC 7636) and a pending sign-in's id, from the machine's randomness: a verifier of 32
 * random bytes in base64url (43 letters, within the 43 to 128 PKCE allows), its S256 challenge,
 * and an id of 32 random bytes.
 */
export const signInRandom: SignInRandom = {
  pkce() {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
    return { verifier, challenge };
  },
  signInId: () => randomBytes(32).toString('base64url'),
};
