// Prints the public half of the API's pass key, for the gateway's PASS_PUBLIC_KEY: the JSON Web
// Key of apps/cloud-api/.env's PASS_PRIVATE_KEY (or of PASS_PRIVATE_KEY in the environment) with
// its private part, "d", left out. A public key is no secret, but the private key it is read from
// is: nothing of it but the public part is printed.
//
//   pnpm --filter @consola/session-gateway pass-key:public
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const API_ENV = fileURLToPath(new URL('../../cloud-api/.env', import.meta.url));
const fromFile = existsSync(API_ENV)
  ? parseEnv(readFileSync(API_ENV, 'utf8')).PASS_PRIVATE_KEY
  : undefined;
const privateKey = process.env.PASS_PRIVATE_KEY || fromFile;

if (!privateKey) {
  console.error('No PASS_PRIVATE_KEY in the environment or in apps/cloud-api/.env.');
  process.exit(1);
}
let jwk;
try {
  jwk = JSON.parse(privateKey);
} catch {
  jwk = null;
}
if (jwk === null || jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string') {
  console.error('PASS_PRIVATE_KEY is not an Ed25519 JSON Web Key.');
  process.exit(1);
}
process.stdout.write(`${JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x })}\n`);
