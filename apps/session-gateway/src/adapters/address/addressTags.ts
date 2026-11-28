import type { AddressTags } from '../../application/ports.js';
import { ADDRESS_TAG_LENGTH } from '../../domain/sessionHost.js';

/** What the API and the gateway derive the address key with (HKDF's `info`), as the API names it. */
export const GATEWAY_ADDRESS_INFO = 'consola session gateway address v1';

const encoder = new TextEncoder();

const hexOf = (bytes: Uint8Array): string =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** Whether two strings are equal, in a time that depends on their length alone. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let at = 0; at < a.length; at += 1) difference |= a.charCodeAt(at) ^ b.charCodeAt(at);
  return difference === 0;
}

/**
 * The API's signatures of sessions' addresses, checked with WebCrypto, so any runtime that has it
 * can: the tag is the first `ADDRESS_TAG_LENGTH` hex characters of the HMAC-SHA256 of the
 * session's id under a key derived from `GATEWAY_SECRET` (HKDF-SHA256, no salt,
 * `GATEWAY_ADDRESS_INFO`, 32 bytes), exactly as the API makes it (`apps/cloud-api`'s
 * `gatewayAddresses`), compared in constant time. The key is derived once; nothing is logged.
 */
export async function createAddressTags(secret: string): Promise<AddressTags> {
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(),
      info: encoder.encode(GATEWAY_ADDRESS_INFO),
    },
    material,
    256,
  );
  const key = await crypto.subtle.importKey('raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return {
    async verify(sessionId, tag) {
      const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(sessionId));
      return sameText(hexOf(new Uint8Array(signature)).slice(0, ADDRESS_TAG_LENGTH), tag);
    },
  };
}
