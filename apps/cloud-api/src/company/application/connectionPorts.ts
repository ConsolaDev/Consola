import type { Sealed } from '../domain/slack.js';

/**
 * Seals a secret to the row that holds it, and names the key it used. The binding (see
 * `sealBinding`) is authenticated with the text, so a sealed value copied to another row, or
 * opened under another key, opens to nothing. It never logs.
 */
export type BoundSealer = {
  /** The first 16 hex characters of the key's SHA-256: which key sealed a text. */
  readonly keyId: string;
  seal(secret: string, binding: string): Sealed;
  /** The secret, or null: another key or binding, a changed text, or a text not in this format. */
  open(sealed: Sealed, binding: string): string | null;
};
