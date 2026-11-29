import { createHash, randomBytes } from 'node:crypto';
import { INVITE_TOKEN_BYTES } from '../../domain/invitation.js';
import type { InviteTokens } from '../../application/ports.js';

/**
 * An invitation's token: `INVITE_TOKEN_BYTES` (32) random bytes in base64url, kept only as its
 * SHA-256 in hex. A token is never logged.
 */
export const inviteTokens: InviteTokens = {
  newToken: () => randomBytes(INVITE_TOKEN_BYTES).toString('base64url'),
  hashOf: (token) => createHash('sha256').update(token, 'utf8').digest('hex'),
};
