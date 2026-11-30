import { describe, expect, it } from 'vitest';
import {
  APP_DOCUMENT_GRANT_AUDIENCE,
  APP_DOCUMENT_GRANT_TYPE,
  appDocumentGrantClaims,
  readAppDocumentGrantClaims,
} from './appDocumentGrant.js';
import { readHostLine } from './hostLine.js';
import { readRunnerMessage } from './messages.js';
import { PASS_AUDIENCE, PASS_TYPE, passClaims, readPassClaims } from './pass.js';
import {
  isLinkPort,
  readSandboxLinkGrantClaims,
  SANDBOX_LINK_GRANT_AUDIENCE,
  SANDBOX_LINK_GRANT_MAX_LIFETIME_SECONDS,
  SANDBOX_LINK_GRANT_PARAM,
  SANDBOX_LINK_GRANT_TYPE,
  SANDBOX_LINKS_PER_SESSION_MAX,
  SANDBOX_PROVIDER_PORTS,
  sandboxLinkGrantClaims,
  sandboxLinkGrantUrl,
  sandboxLinkLabel,
  sandboxLinkOfLabel,
} from './sandboxLink.js';

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const SESSION = '0f6c2b1e-8d4a-4c11-9b3e-2a7d5e6f8a90';

const grant = {
  personId: 'person-1',
  sessionId: SESSION,
  port: 5173,
  issuedAt: 1_800_000_000,
  lifetimeSeconds: 60,
};

describe('the contract', () => {
  it('names an audience and a type no pass and no app document grant names', () => {
    expect(
      new Set([SANDBOX_LINK_GRANT_AUDIENCE, PASS_AUDIENCE, APP_DOCUMENT_GRANT_AUDIENCE]).size,
    ).toBe(3);
    expect(new Set([SANDBOX_LINK_GRANT_TYPE, PASS_TYPE, APP_DOCUMENT_GRANT_TYPE]).size).toBe(3);
    expect(SANDBOX_LINK_GRANT_MAX_LIFETIME_SECONDS).toBe(60);
    expect(SANDBOX_LINKS_PER_SESSION_MAX).toBe(8);
  });

  it('takes a port from 1 to 65535, a whole number', () => {
    for (const port of [1, 80, 5173, 65_535]) expect(isLinkPort(port)).toBe(true);
    for (const port of [0, -1, 65_536, 80.5, '80', Number.NaN, null]) {
      expect(isLinkPort(port)).toBe(false);
    }
  });

  it("names the sandbox provider's own ports, each one a link could otherwise name", () => {
    expect(SANDBOX_PROVIDER_PORTS).toEqual([49_983]);
    for (const port of SANDBOX_PROVIDER_PORTS) expect(isLinkPort(port)).toBe(true);
    expect(Object.isFrozen(SANDBOX_PROVIDER_PORTS)).toBe(true);
  });

  it('never reads a link grant as a pass or an app document grant, nor either as one', () => {
    const claims = wire(sandboxLinkGrantClaims(grant));
    expect(readPassClaims(claims).ok).toBe(false);
    expect(readAppDocumentGrantClaims(claims).ok).toBe(false);
    const pass = passClaims({
      personId: 'person-1',
      workspaceId: 'ws-1',
      sessionId: SESSION,
      issuedAt: 1_800_000_000,
      lifetimeSeconds: 60,
    });
    expect(readSandboxLinkGrantClaims(wire(pass)).ok).toBe(false);
    const document = appDocumentGrantClaims({
      personId: 'person-1',
      sessionId: SESSION,
      attachmentId: 'mcp-app-1',
      issuedAt: 1_800_000_000,
      lifetimeSeconds: 60,
    });
    expect(readSandboxLinkGrantClaims(wire(document)).ok).toBe(false);
  });
});

describe('sandboxLinkGrantClaims', () => {
  it('round-trips through the reader, and through JSON', () => {
    const claims = sandboxLinkGrantClaims(grant);
    expect(claims).toEqual({
      aud: SANDBOX_LINK_GRANT_AUDIENCE,
      sub: 'person-1',
      sid: SESSION,
      port: 5173,
      iat: 1_800_000_000,
      exp: 1_800_000_060,
    });
    expect(readSandboxLinkGrantClaims(wire(claims))).toEqual({ ok: true, value: claims });
  });

  it('throws on a grant the reader would refuse', () => {
    expect(() => sandboxLinkGrantClaims({ ...grant, port: 0 })).toThrow(/port/);
    expect(() => sandboxLinkGrantClaims({ ...grant, lifetimeSeconds: 61 })).toThrow(/longer/);
    expect(() => sandboxLinkGrantClaims({ ...grant, personId: '' })).toThrow(/sub/);
  });
});

describe('readSandboxLinkGrantClaims', () => {
  const claims = sandboxLinkGrantClaims(grant);

  it.each([
    ['not an object', 'grant', /object/],
    ['a missing claim', { ...claims, port: undefined }, /port/],
    ['an extra claim', { ...claims, ws: 'ws-1' }, /ws/],
    ['another audience', { ...claims, aud: PASS_AUDIENCE }, /aud/],
    ['no person', { ...claims, sub: '' }, /sub/],
    ['no session', { ...claims, sid: 7 }, /sid/],
    ['port 0', { ...claims, port: 0 }, /port/],
    ['a port as text', { ...claims, port: '5173' }, /port/],
    ['a fractional time', { ...claims, iat: 1.5 }, /iat/],
    ['an end before its start', { ...claims, exp: claims.iat }, /expires/],
    ['a lifetime too long', { ...claims, exp: claims.iat + 61 }, /longer/],
  ])('refuses %s', (_name, value, reason) => {
    const read = readSandboxLinkGrantClaims(wire(value));
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toMatch(reason);
  });
});

describe("a link's address", () => {
  it('labels a link with its session and port, and reads the label back', () => {
    expect(sandboxLinkLabel(SESSION, 5173)).toBe(`${SESSION}-5173`);
    expect(sandboxLinkOfLabel(`${SESSION}-5173`)).toEqual({ sessionId: SESSION, port: 5173 });
    // A UUID's last group can be all digits: the port is after the last dash.
    const digits = '0f6c2b1e-8d4a-4c11-9b3e-123456789012';
    expect(sandboxLinkOfLabel(`${digits}-80`)).toEqual({ sessionId: digits, port: 80 });
  });

  it('keeps a label a host label: 63 at most, the longest session id and port included', () => {
    const longest = `a${'b'.repeat(40)}c`;
    const label = sandboxLinkLabel(longest, 65_535);
    expect(label?.length).toBeLessThanOrEqual(63);
    expect(sandboxLinkOfLabel(label ?? '')).toEqual({ sessionId: longest, port: 65_535 });
  });

  it('labels no session id that cannot stand in a host label, and no port no link names', () => {
    expect(sandboxLinkLabel('Upper-Case', 80)).toBeNull();
    expect(sandboxLinkLabel(`${'a'.repeat(43)}`, 80)).toBeNull();
    expect(sandboxLinkLabel('-leading', 80)).toBeNull();
    expect(sandboxLinkLabel(SESSION, 0)).toBeNull();
  });

  it.each([
    ['no port', SESSION],
    ['a leading zero', `${SESSION}-080`],
    ['port 0', `${SESSION}-0`],
    ['a port past 65535', `${SESSION}-65536`],
    ['six digits', `${SESSION}-123456`],
    ['capitals', `${SESSION.toUpperCase()}-80`],
    ['a dot', `${SESSION}.x-80`],
    ['nothing before the port', '-80'],
  ])('reads no link from a label with %s', (_name, label) => {
    expect(sandboxLinkOfLabel(label)).toBeNull();
  });

  it("puts the grant in the root's query, where the gateway reads it", () => {
    const url = new URL(sandboxLinkGrantUrl('https://s-80.links.sprocket.test', 'a.b.c'));
    expect(url.origin).toBe('https://s-80.links.sprocket.test');
    expect(url.pathname).toBe('/');
    expect(url.searchParams.get(SANDBOX_LINK_GRANT_PARAM)).toBe('a.b.c');
  });
});

describe('the host line', () => {
  it('reads a sandbox-link line with its port', () => {
    expect(readHostLine(wire({ type: 'sandbox-link', port: 3000 }))).toEqual({
      ok: true,
      value: { type: 'sandbox-link', port: 3000 },
    });
  });

  it.each([
    ['no port', { type: 'sandbox-link' }],
    ['port 0', { type: 'sandbox-link', port: 0 }],
    ['a port as text', { type: 'sandbox-link', port: '3000' }],
    ['another field', { type: 'sandbox-link', port: 3000, scope: 'workspace' }],
  ])('refuses one with %s', (_name, line) => {
    expect(readHostLine(wire(line)).ok).toBe(false);
  });
});

describe("the runner's report of a link", () => {
  const link = {
    port: 5173,
    url: 'https://5173-sbx.e2b.app',
    headers: { 'e2b-traffic-access-token': 'tok-sprocket' },
    endsBy: 1_800_028_800,
  };

  it('rides in session.update, read whole', () => {
    expect(readRunnerMessage(wire({ type: 'session.update', sessionId: SESSION, link }))).toEqual({
      ok: true,
      value: { type: 'session.update', sessionId: SESSION, link },
    });
  });

  it('takes no headers for a public port, and a loopback address for a local sandbox', () => {
    const local = { ...link, url: 'http://127.0.0.1:5173', headers: {} };
    expect(
      readRunnerMessage(wire({ type: 'session.update', sessionId: SESSION, link: local })).ok,
    ).toBe(true);
  });

  it.each([
    ['no port', { ...link, port: undefined }, /port/],
    ['an address with a path', { ...link, url: 'https://5173-sbx.e2b.app/x' }, /url/],
    ['an address on another network over http', { ...link, url: 'http://sbx.test' }, /url/],
    ['a header a browser sets', { ...link, headers: { cookie: 'a=b' } }, /headers/],
    ['no end', { ...link, endsBy: 0 }, /endsBy/],
    ['a scope', { ...link, scope: 'workspace' }, /scope/],
  ])('refuses a report with %s, never quoting a header', (_name, value, reason) => {
    const read = readRunnerMessage(
      wire({ type: 'session.update', sessionId: SESSION, link: value }),
    );
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.reason).toMatch(reason);
      expect(read.reason).not.toContain('tok-sprocket');
    }
  });
});
