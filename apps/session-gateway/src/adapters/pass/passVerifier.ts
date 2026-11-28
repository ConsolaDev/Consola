import { compactVerify, importJWK } from 'jose';
import type { PassVerifier } from '../../application/ports.js';
import { readPass } from '../../domain/pass.js';

/** The one signature a pass may carry: EdDSA over Ed25519, as the API signs and the host checks. */
const PASS_ALGORITHM = 'EdDSA';

/** The API's pass key is not the public half of an Ed25519 key. Names the problem, never the key. */
export class PassKeyInvalid extends Error {
  constructor() {
    super('PASS_PUBLIC_KEY is not the public half of an Ed25519 key (a JSON Web Key with no "d").');
    this.name = 'PassKeyInvalid';
  }
}

/**
 * The passes the API signs, checked offline with the public half of its pass key
 * (`PASS_PUBLIC_KEY`, a JSON Web Key): jose over WebCrypto, `algorithms: ['EdDSA']`, so `none`,
 * HMAC and every other algorithm are refused, then read by the host's rules (`readPass`). The key
 * is imported once, here; one that holds a private part is refused, so the gateway never holds
 * what signs a pass. A pass is never logged.
 */
export async function createPassVerifier(
  publicJwk: Record<string, unknown>,
): Promise<PassVerifier> {
  if (
    publicJwk.kty !== 'OKP' ||
    publicJwk.crv !== 'Ed25519' ||
    typeof publicJwk.x !== 'string' ||
    'd' in publicJwk
  ) {
    throw new PassKeyInvalid();
  }
  let key: Awaited<ReturnType<typeof importJWK>>;
  try {
    key = await importJWK({ kty: 'OKP', crv: 'Ed25519', x: publicJwk.x }, PASS_ALGORITHM);
  } catch {
    throw new PassKeyInvalid();
  }
  const decoder = new TextDecoder();
  return {
    async verify(token) {
      try {
        const verified = await compactVerify(token, key, { algorithms: [PASS_ALGORITHM] });
        const payload: unknown = JSON.parse(decoder.decode(verified.payload));
        return readPass(verified.protectedHeader.typ, payload);
      } catch {
        return null;
      }
    },
  };
}
