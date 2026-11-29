import { describe, expect, it } from 'vitest';
import {
  APP_DOCUMENT_GRANT_AUDIENCE,
  APP_DOCUMENT_GRANT_MAX_LIFETIME_SECONDS,
  APP_DOCUMENT_GRANT_PARAM,
  APP_DOCUMENT_GRANT_TYPE,
  appDocumentGrantClaims,
  appDocumentOfPath,
  appDocumentUrl,
  readAppDocumentGrantClaims,
} from './appDocumentGrant.js';
import { PASS_AUDIENCE, PASS_TYPE, passClaims, readPassClaims } from './pass.js';

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const grant = {
  personId: 'person-1',
  sessionId: 's-1',
  attachmentId: 'mcp-app-sprocket-1',
  issuedAt: 1_800_000_000,
  lifetimeSeconds: 60,
};

describe('the grant contract', () => {
  it('names an audience and a type no pass names, and lives a minute at most', () => {
    expect(APP_DOCUMENT_GRANT_AUDIENCE).not.toBe(PASS_AUDIENCE);
    expect(APP_DOCUMENT_GRANT_TYPE).not.toBe(PASS_TYPE);
    expect(APP_DOCUMENT_GRANT_MAX_LIFETIME_SECONDS).toBe(60);
  });

  it('is never read as a pass, and a pass is never read as a grant', () => {
    const claims = appDocumentGrantClaims(grant);
    expect(readPassClaims(wire(claims)).ok).toBe(false);
    const pass = passClaims({
      personId: 'person-1',
      workspaceId: 'ws-1',
      sessionId: 's-1',
      issuedAt: 1_800_000_000,
      lifetimeSeconds: 60,
    });
    expect(readAppDocumentGrantClaims(wire(pass)).ok).toBe(false);
  });
});

describe('appDocumentGrantClaims', () => {
  it('round-trips through readAppDocumentGrantClaims, and through JSON', () => {
    const claims = appDocumentGrantClaims(grant);
    expect(claims).toEqual({
      aud: APP_DOCUMENT_GRANT_AUDIENCE,
      sub: 'person-1',
      sid: 's-1',
      att: 'mcp-app-sprocket-1',
      iat: 1_800_000_000,
      exp: 1_800_000_060,
    });
    expect(readAppDocumentGrantClaims(wire(claims))).toEqual({ ok: true, value: claims });
  });

  it('throws on a grant the reader would refuse', () => {
    expect(() => appDocumentGrantClaims({ ...grant, lifetimeSeconds: 61 })).toThrow(/longer/);
    expect(() => appDocumentGrantClaims({ ...grant, attachmentId: ' ' })).toThrow(/`att`/);
  });
});

describe('readAppDocumentGrantClaims', () => {
  const claims = appDocumentGrantClaims(grant);
  it.each([
    ['not an object', [], 'not an object'],
    ['a missing field', { ...claims, att: undefined }, 'has no `att`'],
    ['a field the contract does not name', { ...claims, ws: 'ws-1' }, '`ws`'],
    ['another audience', { ...claims, aud: PASS_AUDIENCE }, '`aud`'],
    ['no person', { ...claims, sub: '' }, '`sub`'],
    ['no session', { ...claims, sid: 7 }, '`sid`'],
    ['a blank attachment', { ...claims, att: '  ' }, '`att`'],
    ['an attachment id past the cap', { ...claims, att: 'a'.repeat(257) }, '`att`'],
    ['a time that is not whole', { ...claims, iat: 1.5 }, '`iat`'],
    ['a negative time', { ...claims, exp: -1 }, '`exp`'],
    ['an end before its start', { ...claims, exp: claims.iat }, 'expires before'],
    ['a lifetime past the cap', { ...claims, exp: claims.iat + 61 }, 'longer'],
  ])('refuses %s, naming the field', (_, payload, reason) => {
    const read = readAppDocumentGrantClaims(wire(payload));
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toContain(reason);
  });
});

describe('an app document address', () => {
  it('names the attachment as its one path segment and carries the grant', () => {
    const url = new URL(
      appDocumentUrl('http://s-1-0123456789abcdef0123.apps.localhost:3200', 'mcp app/1?', 'g.h.i'),
    );
    expect(url.origin).toBe('http://s-1-0123456789abcdef0123.apps.localhost:3200');
    expect(url.pathname).toBe('/mcp%20app%2F1%3F');
    expect(url.searchParams.get(APP_DOCUMENT_GRANT_PARAM)).toBe('g.h.i');
    expect(appDocumentOfPath(url.pathname)).toBe('mcp app/1?');
  });

  it.each([
    ['/', 'no segment'],
    ['/a/b', 'two segments'],
    ['//a', 'an empty segment'],
    ['/%E0%A4%A', 'one that does not decode'],
    ['/%20', 'a blank id'],
    [`/${'a'.repeat(257)}`, 'an id past the cap'],
  ])('reads no attachment from %s (%s)', (path) => {
    expect(appDocumentOfPath(path)).toBeNull();
  });
});
