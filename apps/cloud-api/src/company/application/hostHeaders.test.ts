import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSecretSealer } from '../adapters/sealing/secretSealer.js';
import type { Sealed } from '../domain/slack.js';
import { openHostHeaders, sealHostHeaders } from './hostHeaders.js';

const secrets = createSecretSealer(randomBytes(32).toString('base64'), 'SESSION_SECRETS_KEY');
const HEADERS = { 'e2b-traffic-access-token': 'token-of-sbx-sprocket-1' };

describe("a host's headers, sealed", () => {
  it('seal to text that holds no value, and open to what was sealed', () => {
    const sealed = sealHostHeaders(secrets, HEADERS);
    expect(sealed).not.toBeNull();
    expect(sealed).not.toContain('token-of-sbx-sprocket-1');
    expect(openHostHeaders(secrets, sealed)).toEqual(HEADERS);
  });

  it('keep nothing for none, which opens to none', () => {
    expect(sealHostHeaders(secrets, {})).toBeNull();
    expect(sealHostHeaders(secrets, undefined)).toBeNull();
    expect(openHostHeaders(secrets, null)).toEqual({});
  });

  it('are never kept in the clear: with no key, none is kept', () => {
    expect(sealHostHeaders(null, HEADERS)).toBeNull();
  });

  it('open to nothing under another key, with no key, or when they read as no headers', () => {
    const sealed = sealHostHeaders(secrets, HEADERS);
    const otherKey = createSecretSealer(randomBytes(32).toString('base64'));
    expect(openHostHeaders(otherKey, sealed)).toBeNull();
    expect(openHostHeaders(null, sealed)).toBeNull();
    expect(openHostHeaders(secrets, secrets.seal('not json'))).toBeNull();
    expect(openHostHeaders(secrets, secrets.seal(JSON.stringify({ host: 'x' })))).toBeNull();
    expect(openHostHeaders(secrets, 'v1.changed' as Sealed)).toBeNull();
  });
});
