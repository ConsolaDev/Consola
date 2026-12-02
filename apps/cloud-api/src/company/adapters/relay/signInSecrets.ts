import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { SignInRandom, SignInStateSigner } from '../../application/connectionPorts.js';

/** What the state's key is derived for, so it is never another state's key. */
const KEY_PURPOSE = 'consola cloud: the state of an MCP sign-in';

/** Longer than any state this signs, so a long text is refused before it is read. */
const MAX_LENGTH = 1024;

const STATE = z.strictObject({
  workspaceId: z.string().min(1).max(200),
  connectionId: z.string().min(1).max(200),
  personId: z.string().min(1).max(200),
  sessionId: z.string().min(1).max(200),
  signInId: z.string().min(1).max(200),
  expiresAt: z.number().int(),
});

/**
 * Signs an MCP sign-in's state with HMAC-SHA256: the state as JSON in base64url, a dot, and its
 * MAC, under a key derived from `secret` (the service's own, `BETTER_AUTH_SECRET`) with HKDF for
 * this purpose alone, so it is never a GitHub Connect's or an "Add to Slack"'s key. Reading
 * refuses a long text first, checks the MAC in constant time, then the exact shape. Whether it is
 * in time, this session's and unused is the use case's to say.
 */
export function createSignInStateSigner(secret: string): SignInStateSigner {
  const key = Buffer.from(hkdfSync('sha256', secret, '', KEY_PURPOSE, 32));
  const macOf = (body: string) => createHmac('sha256', key).update(body).digest();

  return {
    sign(state) {
      const body = Buffer.from(JSON.stringify(state)).toString('base64url');
      return `${body}.${macOf(body).toString('base64url')}`;
    },

    read(token) {
      if (token.length > MAX_LENGTH) return null;
      const parts = token.split('.');
      if (parts.length !== 2) return null;
      const [body = '', mac = ''] = parts;
      const given = Buffer.from(mac, 'base64url');
      const expected = macOf(body);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      } catch {
        return null;
      }
      const state = STATE.safeParse(parsed);
      return state.success ? state.data : null;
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
