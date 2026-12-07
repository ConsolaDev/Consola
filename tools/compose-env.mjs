// Writes the .env compose.yaml reads: Consola Cloud on one machine, with fresh secrets made for
// this machine alone.
//
//   node tools/compose-env.mjs                 writes .env beside compose.yaml
//   node tools/compose-env.mjs --out <file>    writes it there instead
//
// It needs Node alone, no install (or Docker alone: `docker run --rm -v "$PWD:/repo" -w /repo
// node:26.13.1-trixie-slim node tools/compose-env.mjs`). It never replaces a file that is there, writes it readable by its
// owner alone, and prints no secret. What every line is for is written beside it in the file, and
// apps/cloud-api/README.md, "Run the whole cloud with Docker", says the rest.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** Where compose looks for its .env: beside compose.yaml, at the repository's root. */
export const DEFAULT_OUT = fileURLToPath(new URL('../.env', import.meta.url));

/**
 * The variables compose.yaml reads that never go in the file: CONSOLA_COMMIT is named in the shell
 * as the images are built, since a commit kept here would go stale with the next one.
 */
export const SHELL_ONLY = ['CONSOLA_COMMIT'];

/** 32 random bytes in base64: a secret of 44 printable characters, or an AES-256 key. */
const secret = () => randomBytes(32).toString('base64');

/**
 * The database's password: 24 random bytes in hex, which goes into the API's DATABASE_URL as it
 * is, with nothing to escape. Random, never a word: the API scrubs it from every log line, so a
 * guessable one would be hidden wherever it appears.
 */
const databasePassword = () => randomBytes(24).toString('hex');

/** The pass key: the API's Ed25519 private key and its public half, as one-line JSON Web Keys. */
function passKey() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const jwk = privateKey.export({ format: 'jwk' });
  return {
    private: JSON.stringify(jwk),
    public: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x }),
  };
}

/** The file's text, with fresh secrets. A JSON value is single-quoted: compose reads it as is. */
export function composeEnv() {
  const pass = passKey();
  return `# Consola Cloud on one machine (compose.yaml), written by tools/compose-env.mjs with secrets made
# for this machine alone. Never commit it (.gitignore keeps it out) and never use its values
# anywhere else. compose.yaml hands each service only the lines it reads.
# apps/cloud-api/README.md, "Run the whole cloud with Docker", says what each part needs.

# ── Where the browser opens the cloud ──
# The web app's address. Change the port with compose.yaml's.
PUBLIC_URL=http://localhost:8080
# The deployment's region, eu or us: every new workspace is made in it. eu when unset.
# REGION=eu

# ── The database ──
# Postgres's password, which the API's DATABASE_URL carries. Postgres takes it only as its volume
# is first made: to change it afterwards, change it in Postgres too (README, "A real Postgres").
POSTGRES_PASSWORD=${databasePassword()}

# ── Signing in ──
BETTER_AUTH_SECRET=${secret()}
# Google is always offered. These placeholders let the cloud start; signing in with Google needs
# an OAuth client of your own whose redirect URI is http://localhost:8080/api/auth/callback/google
# (apps/cloud-api/README.md, "Create a Google OAuth client").
GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-client-secret
# GitHub's sign-in, both or neither (callback http://localhost:8080/api/auth/callback/github).
# GITHUB_SIGN_IN_CLIENT_ID=
# GITHUB_SIGN_IN_CLIENT_SECRET=
# A code sent by email, and the invitations' email, through Resend: both or neither.
# RESEND_API_KEY=
# EMAIL_FROM=Consola <invites@example.com>

# ── What the API keeps sealed: Slack apps, MCP connections, model keys ──
CONNECTION_SECRETS_KEY=${secret()}
# Where Slack reaches the API (a tunnel's https address); PUBLIC_URL when unset.
# SLACK_PUBLIC_URL=

# ── Consola's GitHub App: all four or none ──
# GITHUB_APP_CLIENT_ID=
# GITHUB_APP_CLIENT_SECRET=
# GITHUB_APP_SLUG=
# The app's key, a path inside the API's container: mount the .pem there in compose.override.yaml.
# GITHUB_APP_PRIVATE_KEY_PATH=/run/secrets/github-app.pem
# GITHUB_WEBHOOK_SECRET=

# ── The runner pool: cloud sessions ──
# The pool's token, which the runner presents too.
RUNNER_SECRET=${secret()}
# The API's key for session passes. The gateway checks them with PASS_PUBLIC_KEY, below, its public
# half, made with it: change the two together.
PASS_PRIVATE_KEY='${pass.private}'
SESSION_SECRETS_KEY=${secret()}
# SHARED_POOL_MAX_SESSIONS=5
# SHARED_POOL_START_WAIT_MINUTES=15
# SANDBOX_HOST_SUFFIXES=e2b.app
# The runner itself (docker compose --profile runner up): the E2B account its sandboxes run on, and
# the template they start from, built there (packages/host/sandbox-template/README.md).
# E2B_API_KEY=
# CONSOLA_SESSION_TEMPLATE=consola-session

# ── The session gateway: how the browser reaches a session ──
GATEWAY_SECRET=${secret()}
PASS_PUBLIC_KEY='${pass.public}'
# *.localhost reaches this machine with no DNS. The port is compose.yaml's.
SESSION_GATEWAY_URL=http://{session}.sessions.localhost:3200
APP_DOCUMENTS_URL=http://{session}.apps.localhost:3200
SANDBOX_LINKS_URL=http://{link}.links.localhost:3200

# ── The relay: how a cloud run reaches the MCP servers its factory connects ──
RELAY_SECRET=${secret()}
# Where a sandbox reaches the relay's run door. A sandbox on E2B cannot reach this machine: put a
# tunnel's https address here to use MCP connections in runs.
RELAY_URL=http://localhost:3300
`;
}

function main() {
  const { values } = parseArgs({ options: { out: { type: 'string' } } });
  const out = values.out ?? DEFAULT_OUT;
  if (existsSync(out)) {
    console.error(
      `${out} is there already, and is left as it is. Delete it to make a new one: the cloud's sealed data needs its keys.`,
    );
    process.exit(1);
  }
  writeFileSync(out, composeEnv(), { mode: 0o600, flag: 'wx' });
  console.log(
    `Wrote ${out}, with fresh secrets for this machine. To sign in, fill in a Google OAuth client (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET), or another way to sign in.`,
  );
}

if (import.meta.main) main();
