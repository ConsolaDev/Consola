import { describe, expect, it } from 'vitest';
import type { CloudSession } from './cloudSession.js';
import {
  isSandboxLinkScope,
  keepsSandboxLinks,
  mayOpenSandboxLink,
  mayShareSandboxLink,
  readLinkPort,
  sandboxLinkOrigin,
  sandboxLinkView,
} from './sandboxLink.js';
import type { SandboxLink } from './sandboxLink.js';

const SESSION = '0f6c2b1e-8d4a-4c11-9b3e-2a7d5e6f8a90';

const session = (over: Partial<CloudSession> = {}): CloudSession => ({
  id: SESSION,
  workspaceId: 'acme',
  personId: 'person-1',
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'running',
  title: null,
  hostUrl: 'https://7420-sbx.e2b.app',
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 1000,
  endedAt: null,
  origin: null,
  agentRun: null,
  ...over,
});

const link = (over: Partial<SandboxLink> = {}): SandboxLink => ({
  workspaceId: 'acme',
  sessionId: SESSION,
  port: 5173,
  url: 'https://5173-sbx.e2b.app',
  endsBy: 29_800,
  scope: 'person',
  createdAt: 2000,
  scopeChangedAt: null,
  scopeChangedBy: null,
  ...over,
});

describe('readLinkPort', () => {
  it('reads a port written in decimal with no leading zero', () => {
    expect(readLinkPort('1')).toBe(1);
    expect(readLinkPort('5173')).toBe(5173);
    expect(readLinkPort('65535')).toBe(65_535);
  });

  it.each(['0', '65536', '080', '-1', '5173.0', '5e3', ' 80', '', 'abc', '123456'])(
    'reads no port from %j',
    (param) => {
      expect(readLinkPort(param)).toBeNull();
    },
  );
});

describe("a link's origin", () => {
  it("puts the link's label in the template's place", () => {
    expect(sandboxLinkOrigin('https://{link}.links.sprocket.test', SESSION, 5173)).toBe(
      `https://${SESSION}-5173.links.sprocket.test`,
    );
  });

  it('has none for a session id that cannot stand in a label', () => {
    expect(sandboxLinkOrigin('https://{link}.links.sprocket.test', 'Not_A_Label', 80)).toBeNull();
  });
});

describe('who keeps, opens and shares a link', () => {
  it("keeps the links of a person's running session alone", () => {
    expect(keepsSandboxLinks(session())).toBe(true);
    expect(keepsSandboxLinks(session({ personId: null }))).toBe(false);
    // A person's session with a factory is an agent run: its host offers no link tool.
    const web = {
      kind: 'web' as const,
      factoryId: 'factory-1',
      factoryName: 'Code review',
      agent: 'orchestrator',
      title: 'Price it',
    };
    expect(keepsSandboxLinks(session({ origin: web }))).toBe(false);
    expect(keepsSandboxLinks(session({ status: 'starting' }))).toBe(false);
    expect(keepsSandboxLinks(session({ status: 'stopped' }))).toBe(false);
  });

  it("opens to the session's person, and to the workspace only once shared", () => {
    expect(mayOpenSandboxLink(session(), link(), 'person-1', true)).toBe(true);
    expect(mayOpenSandboxLink(session(), link(), 'person-2', true)).toBe(false);
    expect(mayOpenSandboxLink(session(), link({ scope: 'workspace' }), 'person-2', true)).toBe(
      true,
    );
  });

  it('opens to nobody who is no longer a member, once the session ended, or for another session', () => {
    const shared = link({ scope: 'workspace' });
    expect(mayOpenSandboxLink(session(), shared, 'person-1', false)).toBe(false);
    expect(mayOpenSandboxLink(session({ status: 'stopped' }), shared, 'person-1', true)).toBe(
      false,
    );
    expect(mayOpenSandboxLink(session({ status: 'failed' }), shared, 'person-2', true)).toBe(false);
    expect(mayOpenSandboxLink(session(), link({ sessionId: 'other' }), 'person-1', true)).toBe(
      false,
    );
    expect(mayOpenSandboxLink(null, shared, 'person-1', true)).toBe(false);
    expect(mayOpenSandboxLink(session(), null, 'person-1', true)).toBe(false);
    // An agent run has no person, so nobody: its links are never kept anyway.
    expect(mayOpenSandboxLink(session({ personId: null }), shared, 'person-1', true)).toBe(false);
  });

  it("is shared by the session's person alone, while it runs", () => {
    expect(mayShareSandboxLink(session(), 'person-1')).toBe(true);
    expect(mayShareSandboxLink(session(), 'person-2')).toBe(false);
    expect(mayShareSandboxLink(session({ status: 'stopped' }), 'person-1')).toBe(false);
  });

  it('names two scopes, and nothing else', () => {
    expect(isSandboxLinkScope('person')).toBe(true);
    expect(isSandboxLinkScope('workspace')).toBe(true);
    for (const value of ['public', 'Person', '', null, 1]) {
      expect(isSandboxLinkScope(value)).toBe(false);
    }
  });
});

describe('sandboxLinkView', () => {
  const template = 'https://{link}.links.sprocket.test';

  it("is the link at its gateway origin, open while the session runs, the person's to share", () => {
    expect(sandboxLinkView(template, session(), link(), 'person-1')).toEqual({
      port: 5173,
      url: `https://${SESSION}-5173.links.sprocket.test`,
      scope: 'person',
      endsBy: 29_800,
      state: 'open',
      canShare: true,
    });
  });

  it('is ended with its session, and never the sandbox address', () => {
    const view = sandboxLinkView(template, session({ status: 'stopped' }), link(), 'person-1');
    expect(view).toMatchObject({ state: 'ended', canShare: false });
    expect(JSON.stringify(view)).not.toContain('e2b.app');
  });
});
