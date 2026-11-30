import type { LinkCookies } from '../../application/ports.js';
import { readLinkCookieClaims } from '../../domain/sandboxLinks.js';

/** What the gateway derives its link cookies' key with (HKDF's `info`): a key of their own. */
export const LINK_COOKIE_INFO = 'consola sandbox link cookie v1';

/** The longest cookie value read: a session id and a person's id are short. */
const VALUE_MAX = 1024;

const BASE64URL = /^[A-Za-z0-9_-]+$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const base64urlOf = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

function bytesOf(text: string): Uint8Array | null {
  if (!BASE64URL.test(text)) return null;
  try {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Whether two strings are equal, in a time that depends on their length alone. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let at = 0; at < a.length; at += 1) difference |= a.charCodeAt(at) ^ b.charCodeAt(at);
  return difference === 0;
}

/**
 * The gateway's own cookie on a sandbox link's origin (42.49, CON-217), with WebCrypto, so any
 * runtime that has it can: `base64url(JSON of the claims)`, a dot, and `base64url` of the
 * HMAC-SHA256 of the first part under a key derived from `GATEWAY_SECRET` (HKDF-SHA256, no salt,
 * `LINK_COOKIE_INFO`, 32 bytes), compared in constant time. Only the gateway makes one, and it
 * reads one back only when it made it, then by the claims' rules (`readLinkCookieClaims`). The key
 * is derived once; nothing is logged.
 */
export async function createLinkCookies(secret: string): Promise<LinkCookies> {
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(),
      info: encoder.encode(LINK_COOKIE_INFO),
    },
    material,
    256,
  );
  const key = await crypto.subtle.importKey('raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const macOf = async (payload: string): Promise<string> =>
    base64urlOf(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload))));

  return {
    async make(claims) {
      const payload = base64urlOf(encoder.encode(JSON.stringify(claims)));
      return `${payload}.${await macOf(payload)}`;
    },
    async read(value) {
      if (value.length > VALUE_MAX) return null;
      const parts = value.split('.');
      if (parts.length !== 2) return null;
      const [payload = '', mac = ''] = parts;
      if (!BASE64URL.test(payload) || !BASE64URL.test(mac)) return null;
      if (!sameText(await macOf(payload), mac)) return null;
      const bytes = bytesOf(payload);
      if (bytes === null) return null;
      try {
        return readLinkCookieClaims(JSON.parse(decoder.decode(bytes)));
      } catch {
        return null;
      }
    },
  };
}
