import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { BoundSealer } from '../../application/connectionPorts.js';
import type { SecretSealer } from '../../application/slackPorts.js';
import type { Sealed } from '../../domain/slack.js';

/** What every text this sealer seals starts with: its format, so a later one can be told apart. */
const VERSION = 'v1';
/** AES-256-GCM's nonce, 12 random bytes for each text sealed. */
const IV_BYTES = 12;
/** GCM's tag, which says the text was sealed with this key and not changed since. */
const TAG_BYTES = 16;
/** The key: 32 bytes. */
export const SECRETS_KEY_BYTES = 32;

/** base64url, as it is written in a sealed text: letters, digits, `-` and `_`. */
const PART = /^[A-Za-z0-9_-]+$/;

/** The key's bytes, or the one error a key of the wrong shape throws. */
function keyBytes(key: string, name: string): Buffer {
  const secretKey = Buffer.from(key, 'base64');
  if (secretKey.length !== SECRETS_KEY_BYTES) {
    throw new Error(`${name} must be ${SECRETS_KEY_BYTES} bytes.`);
  }
  return secretKey;
}

/**
 * Seals the secrets Consola keeps with AES-256-GCM under one key: `v1.<iv>.<ciphertext>.<tag>`,
 * each part base64url, a new random IV every time. Opening checks the tag, so a text sealed under
 * another key, or changed, opens to nothing (null). This is the only code that seals or opens
 * one (`src/boundary.test.ts`), and it logs nothing. There are two keys: the connections'
 * `CONNECTION_SECRETS_KEY` seals Slack's client and signing secrets and bot tokens with this
 * sealer, and MCP connections' API keys with the row-bound v2 one (`createBoundSealer`, which names
 * the key's id; rotating the key leaves each unreadable until its key is entered again), and the
 * sessions' `SESSION_SECRETS_KEY` seals what a session's host needs to be reached (a locked
 * sandbox's credential). So neither key opens what the other sealed.
 *
 * `key` is the variable's value, 32 bytes in base64, which `config.ts` checks the shape of, and
 * `name` the variable's name, for the one message it can throw.
 */
export function createSecretSealer(key: string, name = 'CONNECTION_SECRETS_KEY'): SecretSealer {
  const secretKey = keyBytes(key, name);

  return {
    seal(secret) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', secretKey, iv, { authTagLength: TAG_BYTES });
      const sealed = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [VERSION, iv, sealed, tag]
        .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
        .join('.') as Sealed;
    },

    open(sealed) {
      const parts = sealed.split('.');
      if (parts.length !== 4) return null;
      const [version, ivText = '', bodyText = '', tagText = ''] = parts;
      if (version !== VERSION || ![ivText, tagText].every((part) => PART.test(part))) return null;
      if (bodyText !== '' && !PART.test(bodyText)) return null;
      const iv = Buffer.from(ivText, 'base64url');
      const tag = Buffer.from(tagText, 'base64url');
      if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null;
      try {
        const decipher = createDecipheriv('aes-256-gcm', secretKey, iv, {
          authTagLength: TAG_BYTES,
        });
        decipher.setAuthTag(tag);
        const opened = Buffer.concat([
          decipher.update(Buffer.from(bodyText, 'base64url')),
          decipher.final(),
        ]);
        return opened.toString('utf8');
      } catch {
        // Another key's, or changed: GCM's tag does not check.
        return null;
      }
    },
  };
}

/** The second format: it names its key and binds the text to its row. */
const BOUND_VERSION = 'v2';
/** The key's id: the first 16 hex characters of its SHA-256. */
const KEY_ID = /^[0-9a-f]{16}$/;

/**
 * Seals a secret to the row that holds it: `v2.<keyId>.<iv>.<ciphertext>.<tag>`, AES-256-GCM with
 * the row's binding as associated data, so a text copied to another row opens to nothing (null),
 * as one sealed under another key does (`keyId` says which key sealed it). A `v1` text is not
 * opened here, nor a `v2` one by `createSecretSealer`. It never throws on opening and logs nothing.
 */
export function createBoundSealer(key: string, name = 'CONNECTION_SECRETS_KEY'): BoundSealer {
  const secretKey = keyBytes(key, name);
  const keyId = createHash('sha256').update(secretKey).digest('hex').slice(0, 16);

  return {
    keyId,

    seal(secret, binding) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', secretKey, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(Buffer.from(binding, 'utf8'));
      const sealed = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [
        BOUND_VERSION,
        keyId,
        iv.toString('base64url'),
        sealed.toString('base64url'),
        tag.toString('base64url'),
      ].join('.') as Sealed;
    },

    open(sealed, binding) {
      const parts = sealed.split('.');
      if (parts.length !== 5) return null;
      const [version, id = '', ivText = '', bodyText = '', tagText = ''] = parts;
      if (version !== BOUND_VERSION || id !== keyId || !KEY_ID.test(id)) return null;
      if (![ivText, tagText].every((part) => PART.test(part))) return null;
      if (bodyText !== '' && !PART.test(bodyText)) return null;
      const iv = Buffer.from(ivText, 'base64url');
      const tag = Buffer.from(tagText, 'base64url');
      if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null;
      try {
        const decipher = createDecipheriv('aes-256-gcm', secretKey, iv, {
          authTagLength: TAG_BYTES,
        });
        decipher.setAAD(Buffer.from(binding, 'utf8'));
        decipher.setAuthTag(tag);
        return Buffer.concat([
          decipher.update(Buffer.from(bodyText, 'base64url')),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        // Another row's binding, or changed: GCM's tag does not check.
        return null;
      }
    },
  };
}
