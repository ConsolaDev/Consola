import { createHash, randomBytes } from 'node:crypto';
import type { RelayTokens } from '../../application/connectionPorts.js';

const hashOf = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/**
 * A run's relay tokens: 32 random bytes in base64url, and their SHA-256 in hex, which is all the
 * app keeps. A token is a bearer for the relay's run door: it never reaches a log or a record.
 */
export const relayTokens: RelayTokens = {
  mint() {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: hashOf(token) };
  },
  hashOf,
};
