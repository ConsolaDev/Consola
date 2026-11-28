// Passes as the API signs them (`apps/cloud-api`'s `passSigner`), for the tests alone: EdDSA over
// a key pair made for the run, `typ` `PASS_TYPE`, over the protocol's claims.

import { generateKeyPairSync } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { PASS_TYPE, passClaims } from '@consola/runner-protocol';
import { CompactSign } from 'jose';

export type PassKeys = {
  /** The public half, as the gateway takes it (`PASS_PUBLIC_KEY`). */
  readonly publicJwk: Record<string, unknown>;
  readonly privateKey: KeyObject;
};

export function makePassKeys(): PassKeys {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { publicJwk: publicKey.export({ format: 'jwk' }), privateKey };
}

/** A pass for `personId` in `sessionId`, issued `issuedAt` (seconds) for `lifetimeSeconds`. */
export async function signPass(
  keys: PassKeys,
  grant: {
    sessionId: string;
    personId?: string;
    issuedAt?: number;
    lifetimeSeconds?: number;
    typ?: string;
  },
): Promise<string> {
  const claims = passClaims({
    personId: grant.personId ?? 'person-1',
    workspaceId: 'acme',
    sessionId: grant.sessionId,
    issuedAt: grant.issuedAt ?? Math.floor(Date.now() / 1000),
    lifetimeSeconds: grant.lifetimeSeconds ?? 300,
  });
  return new CompactSign(new TextEncoder().encode(JSON.stringify(claims)))
    .setProtectedHeader({ alg: 'EdDSA', typ: grant.typ ?? PASS_TYPE })
    .sign(keys.privateKey);
}
