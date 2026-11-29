import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Sealed } from '../../domain/slack.js';
import { createBoundSealer, createSecretSealer } from './secretSealer.js';

const key = () => randomBytes(32).toString('base64');
const SIGNING_SECRET = '8f742231b10e8888abcd99yyyzzz85a5';

describe('the secret sealer', () => {
  it('opens what it sealed, and nothing of the secret shows in the sealed text', () => {
    const sealer = createSecretSealer(key());
    const sealed = sealer.seal(SIGNING_SECRET);
    expect(sealed).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(sealed).not.toContain(SIGNING_SECRET);
    expect(sealer.open(sealed)).toBe(SIGNING_SECRET);
  });

  it('seals the same secret differently each time', () => {
    const sealer = createSecretSealer(key());
    expect(sealer.seal(SIGNING_SECRET)).not.toBe(sealer.seal(SIGNING_SECRET));
  });

  it('seals an empty text and any text', () => {
    const sealer = createSecretSealer(key());
    for (const secret of ['', 'xoxb-1-2-sprocket', 'ünïcödé ✓']) {
      expect(sealer.open(sealer.seal(secret))).toBe(secret);
    }
  });

  it('opens nothing sealed under another key', () => {
    const sealed = createSecretSealer(key()).seal(SIGNING_SECRET);
    expect(createSecretSealer(key()).open(sealed)).toBeNull();
  });

  it('opens nothing changed, or not sealed at all', () => {
    const sealer = createSecretSealer(key());
    const sealed = sealer.seal(SIGNING_SECRET);
    const [version, iv, body, tag] = sealed.split('.') as [string, string, string, string];
    const flipped = `${body.startsWith('A') ? 'B' : 'A'}${body.slice(1)}`;
    for (const text of [
      `${version}.${iv}.${flipped}.${tag}`,
      `v2.${iv}.${body}.${tag}`,
      `${version}.${iv}.${body}`,
      `${version}.${iv}.${body}.${tag}.x`,
      `${version}.!!.${body}.${tag}`,
      SIGNING_SECRET,
      '',
    ]) {
      expect(sealer.open(text as Sealed)).toBeNull();
    }
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => createSecretSealer(randomBytes(16).toString('base64'))).toThrow('32 bytes');
  });
});

describe('the bound sealer', () => {
  const BINDING = 'w|c1|api_token';

  it('opens what it sealed for the same binding', () => {
    const s = createBoundSealer(key());
    expect(s.open(s.seal('k', BINDING), BINDING)).toBe('k');
    expect(s.open(s.seal('', BINDING), BINDING)).toBe('');
  });

  it('opens nothing sealed for another row', () => {
    const s = createBoundSealer(key());
    expect(s.open(s.seal('k', BINDING), 'w|c2|api_token')).toBeNull();
  });

  it('opens nothing sealed under another key', () => {
    const a = createBoundSealer(key());
    const b = createBoundSealer(key());
    expect(b.open(a.seal('k', BINDING), BINDING)).toBeNull();
  });

  it('names its key: v2.<keyId>.<iv>.<ciphertext>.<tag>', () => {
    const s = createBoundSealer(key());
    const sealed = s.seal('k', 'b');
    expect(sealed).toMatch(/^v2\.[0-9a-f]{16}\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(sealed.split('.')[1]).toBe(s.keyId);
  });

  it('opens nothing changed or malformed, and never throws', () => {
    const s = createBoundSealer(key());
    const [v, id, iv, body, tag] = s.seal('secret', BINDING).split('.');
    const flip = (part: string) => (part.startsWith('A') ? 'B' : 'A') + part.slice(1);
    for (const text of [
      [v, id, iv, flip(body ?? ''), tag],
      [v, id, iv, body, flip(tag ?? '')],
      [v, id, flip(iv ?? ''), body, tag],
      [v, id, iv, body],
      [v, id, iv, body, tag, 'x'],
      ['v3', id, iv, body, tag],
      [v, 'zz', iv, body, tag],
    ]) {
      expect(s.open(text.join('.') as Sealed, BINDING)).toBeNull();
    }
    expect(s.open('' as Sealed, BINDING)).toBeNull();
  });

  it('leaves v1 alone: v1 values are null to it, and v2 values are null to v1', () => {
    const k = key();
    const v1 = createSecretSealer(k);
    const v2 = createBoundSealer(k);
    expect(v1.open(v1.seal('slack'))).toBe('slack');
    expect(v2.open(v1.seal('slack'), BINDING)).toBeNull();
    expect(v1.open(v2.seal('k', BINDING))).toBeNull();
  });

  it('refuses a key of the wrong size', () => {
    expect(() => createBoundSealer('c2hvcnQ=')).toThrow('CONNECTION_SECRETS_KEY must be 32 bytes.');
  });
});
