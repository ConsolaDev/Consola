// Prints a new key of 32 random bytes in base64, an AES-256-GCM key the API seals what it keeps
// secret with: CONNECTION_SECRETS_KEY (a Slack app's client and signing secrets, its bot token) or
// SESSION_SECRETS_KEY (what a locked sandbox needs on every request to a session's host). Make one
// for each: they are never the same key. Put it in apps/cloud-api/.env, and nowhere else. A sealed
// secret opens only with the key that sealed it, so a new CONNECTION_SECRETS_KEY means setting
// every factory's Slack app up again; a new SESSION_SECRETS_KEY costs nothing lasting, since each
// runner reports its sessions' hosts again once it reconnects.
//
//   pnpm --filter @consola/cloud-api secrets-key:generate
import { randomBytes } from 'node:crypto';

process.stdout.write(`${randomBytes(32).toString('base64')}\n`);
