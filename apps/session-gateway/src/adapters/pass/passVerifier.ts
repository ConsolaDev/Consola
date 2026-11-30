import { compactVerify, importJWK } from 'jose';
import type { GrantVerifier, LinkGrantVerifier, PassVerifier } from '../../application/ports.js';
import { readGrant } from '../../domain/appDocuments.js';
import { readPass } from '../../domain/pass.js';
import { readLinkGrant } from '../../domain/sandboxLinks.js';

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
  return { verify: await signedBy(publicJwk, readPass) };
}

/**
 * The app documents' grants the API signs (42.45, CON-213), checked as passes are, with the same
 * key, then read by the grant's rules (`readGrant`): a pass is never a grant, nor a grant a pass,
 * since each `typ` and `aud` is its own. A grant is never logged.
 */
export async function createGrantVerifier(
  publicJwk: Record<string, unknown>,
): Promise<GrantVerifier> {
  return { verify: await signedBy(publicJwk, readGrant) };
}

/**
 * Sandbox links' grants (42.49, CON-217), checked as passes are, with the same key, then read by
 * the link grant's rules (`readLinkGrant`): its `typ` and `aud` are its own, so it is never a pass
 * or an app document's grant, nor either one a link's. A grant is never logged.
 */
export async function createLinkGrantVerifier(
  publicJwk: Record<string, unknown>,
): Promise<LinkGrantVerifier> {
  return { verify: await signedBy(publicJwk, readLinkGrant) };
}

/**
 * What checks a token the API signed with its pass key, offline: the key imported once (one that
 * holds a private part is refused), EdDSA alone, then `read` of its `typ` and payload. Never
 * throws for a token.
 */
async function signedBy<T>(
  publicJwk: Record<string, unknown>,
  read: (typ: unknown, payload: unknown) => T | null,
): Promise<(token: string) => Promise<T | null>> {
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
  return async (token) => {
    try {
      const verified = await compactVerify(token, key, { algorithms: [PASS_ALGORITHM] });
      const payload: unknown = JSON.parse(decoder.decode(verified.payload));
      return read(verified.protectedHeader.typ, payload);
    } catch {
      return null;
    }
  };
}
