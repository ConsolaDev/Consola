import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  readSandboxLinkGrantClaims,
  SANDBOX_LINK_GRANT_PARAM,
  SANDBOX_LINKS_PER_SESSION_MAX,
} from '@consola/runner-protocol';
import type { SandboxLinkGrantClaims, SandboxLinkReport } from '@consola/runner-protocol';
import { createCloudSessionStore } from '../adapters/persistence/cloudSessions.js';
import { createConversationRecordStore } from '../adapters/persistence/conversationRecords.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import type { Database } from '../adapters/persistence/database.js';
import { createSandboxLinkStore } from '../adapters/persistence/sandboxLinks.js';
import { cloudSessions } from '../adapters/persistence/tables.js';
import { createSecretSealer } from '../adapters/sealing/secretSealer.js';
import { belongsToRunner } from '../domain/cloudSession.js';
import type { CloudSession } from '../domain/cloudSession.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { GatewayPorts, SandboxLinkPorts, SandboxLinkReportPorts } from './ports.js';
import {
  gatewaySandboxLink,
  keepSandboxLink,
  listSandboxLinks,
  SANDBOX_LINK_GRANT_SECONDS,
  sandboxLinkAddress,
  setSandboxLinkScope,
} from './sandboxLinks.js';

let db: Database;
let close: () => Promise<void>;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
});
afterEach(async () => {
  await close();
});

const TOKEN = 'token-of-sbx-sprocket-1';
const HEADERS = { 'e2b-traffic-access-token': TOKEN };
const secrets = createSecretSealer(randomBytes(32).toString('base64'), 'SESSION_SECRETS_KEY');
const RUNNER = { workspaceId: 'acme', runnerId: 'runner-1' };
/** What runner-1's socket holds: its own sessions, in its workspace. */
const OWN = (session: CloudSession) => belongsToRunner(session, RUNNER);
const SESSION = '0f6c2b1e-8d4a-4c11-9b3e-2a7d5e6f8a90';
const TEMPLATE = 'https://{link}.links.sprocket.test';

/** A person's session in `acme`, running on `runner-1`. */
const session = (over: Partial<CloudSession> = {}): CloudSession => ({
  id: SESSION,
  workspaceId: 'acme',
  personId: 'person-1',
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'running',
  title: null,
  hostUrl: 'https://7420-sbx-sprocket-1.e2b.app',
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 1000,
  endedAt: null,
  origin: null,
  agentRun: null,
  ...over,
});

const report = (port: number, over: Partial<SandboxLinkReport> = {}): SandboxLinkReport => ({
  port,
  url: `https://${port}-sbx-sprocket-1.e2b.app`,
  headers: HEADERS,
  endsBy: 29_800,
  ...over,
});

function setup() {
  const sessions = createCloudSessionStore(db);
  const links = createSandboxLinkStore(db);
  const membership = fakeMembership();
  membership.put('acme', 'person-1', 'member');
  membership.put('acme', 'person-2', 'member');
  const reported: string[] = [];
  let now = 2000;
  const clock = { nowSeconds: () => now };
  const reports: SandboxLinkReportPorts = {
    sessions,
    clock,
    sessionSecrets: secrets,
    links,
    report: (line) => reported.push(line),
  };
  const signed: SandboxLinkGrantClaims[] = [];
  const pages: SandboxLinkPorts = {
    sessions,
    clock,
    links,
    sandboxLinks: {
      template: TEMPLATE,
      grants: {
        sign: async (claims) => {
          signed.push(claims);
          return `grant-of-${claims.sub}`;
        },
      },
    },
  };
  const gateway: GatewayPorts = {
    sessions,
    membership,
    sessionSecrets: secrets,
    addresses: { suffixes: ['e2b.app'], local: false },
    report: (line) => reported.push(line),
    records: createConversationRecordStore(db),
    links,
  };
  return {
    sessions,
    links,
    membership,
    reported,
    reports,
    pages,
    gateway,
    signed,
    later: (seconds: number) => {
      now += seconds;
    },
  };
}

describe('keepSandboxLink', () => {
  it("keeps a running person's session's link, its headers sealed and never on the link", async () => {
    const { sessions, links, reports, gateway } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    expect(await links.list('acme', SESSION)).toEqual([
      {
        workspaceId: 'acme',
        sessionId: SESSION,
        port: 5173,
        url: 'https://5173-sbx-sprocket-1.e2b.app',
        endsBy: 29_800,
        scope: 'person',
        createdAt: 2000,
        scopeChangedAt: null,
        scopeChangedBy: null,
      },
    ]);
    const kept = await links.findWithHeaders(SESSION, 5173);
    expect(kept?.hostHeaders).not.toBeNull();
    expect(kept?.hostHeaders).not.toContain(TOKEN);
    expect(await gatewaySandboxLink(gateway, SESSION, 5173, 'person-1')).toEqual({
      kind: 'ok',
      url: 'https://5173-sbx-sprocket-1.e2b.app',
      headers: HEADERS,
    });
  });

  it.each([
    ['another runner', { runnerId: 'runner-2' }, {}],
    ["another workspace's runner", { workspaceId: 'globex' }, {}],
    ['a session still starting', {}, { status: 'starting' as const }],
    ['an ended session', {}, { status: 'stopped' as const, endedAt: 1500 }],
  ])('keeps nothing from %s', async (_what, runnerOver, sessionOver) => {
    const { sessions, links, reports } = setup();
    await sessions.insert(session(sessionOver));
    await keepSandboxLink(
      reports,
      (session) => belongsToRunner(session, { ...RUNNER, ...runnerOver }),
      SESSION,
      report(5173),
    );
    expect(await links.list('acme', SESSION)).toEqual([]);
  });

  it("keeps no agent run's link, and says so by the session's id alone", async () => {
    const { sessions, links, reports, reported } = setup();
    await sessions.insert(session({ personId: null }));
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    expect(await links.list('acme', SESSION)).toEqual([]);
    expect(reported).toEqual([expect.stringContaining(`Session ${SESSION}:`)]);
    expect(reported.join('\n')).not.toContain(TOKEN);
    expect(reported.join('\n')).not.toContain('e2b.app');
  });

  it('keeps at most the cap of ports a session, a port again past it included', async () => {
    const { sessions, links, reports, reported } = setup();
    await sessions.insert(session());
    const ports = Array.from({ length: SANDBOX_LINKS_PER_SESSION_MAX }, (_, at) => 3000 + at);
    for (const port of ports) await keepSandboxLink(reports, OWN, SESSION, report(port));
    await keepSandboxLink(reports, OWN, SESSION, report(9999));
    expect((await links.list('acme', SESSION)).map((link) => link.port)).toEqual(ports);
    expect(reported).toEqual([expect.stringContaining('already')]);
    // A port it holds is reported again: kept, as its address and end are the runner's to say.
    await keepSandboxLink(
      reports,
      OWN,
      SESSION,
      report(3000, { url: 'https://3000-sbx-sprocket-2.e2b.app', endsBy: 31_000 }),
    );
    expect(await links.find('acme', SESSION, 3000)).toMatchObject({
      url: 'https://3000-sbx-sprocket-2.e2b.app',
      endsBy: 31_000,
    });
  });

  it('keeps who may open a link when its runner reports it again', async () => {
    const { sessions, links, reports, pages } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    await setSandboxLinkScope(pages, callerAs('person-1', 'member'), SESSION, 5173, 'workspace');
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    expect(await links.find('acme', SESSION, 5173)).toMatchObject({
      scope: 'workspace',
      scopeChangedBy: 'person-1',
    });
  });
});

describe("a person's page", () => {
  it('lists the links at their gateway origins, the session person alone may share', async () => {
    const { sessions, reports, pages } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    await keepSandboxLink(reports, OWN, SESSION, report(3000));
    expect(await listSandboxLinks(pages, callerAs('person-1', 'member'), SESSION)).toEqual({
      kind: 'ok',
      links: [3000, 5173].map((port) => ({
        port,
        url: `https://${SESSION}-${port}.links.sprocket.test`,
        scope: 'person',
        endsBy: 29_800,
        state: 'open',
        canShare: true,
      })),
    });
  });

  it("lists nothing of another person's session, and says the links ended with the session", async () => {
    const { sessions, reports, pages } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    expect(await listSandboxLinks(pages, callerAs('person-2', 'member'), SESSION)).toEqual({
      kind: 'not_found',
    });
    await sessions.update(SESSION, 'running', { status: 'stopped', endedAt: 2100 });
    expect(await listSandboxLinks(pages, callerAs('person-1', 'member'), SESSION)).toEqual({
      kind: 'ok',
      links: [expect.objectContaining({ port: 5173, state: 'ended', canShare: false })],
    });
  });

  it('says the deployment serves no links without SANDBOX_LINKS_URL', async () => {
    const { sessions, pages } = setup();
    await sessions.insert(session());
    const none = { ...pages, sandboxLinks: null };
    const caller = callerAs('person-1', 'member');
    expect(await listSandboxLinks(none, caller, SESSION)).toEqual({ kind: 'no_link_origin' });
    expect(await sandboxLinkAddress(none, caller, SESSION, 5173)).toEqual({ kind: 'not_found' });
  });

  it('lets the session person alone share, and never once the session ended', async () => {
    const { sessions, reports, pages } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    expect(
      await setSandboxLinkScope(pages, callerAs('person-2', 'admin'), SESSION, 5173, 'workspace'),
    ).toEqual({ kind: 'not_found' });
    expect(
      await setSandboxLinkScope(pages, callerAs('person-1', 'member'), SESSION, 3000, 'workspace'),
    ).toEqual({ kind: 'not_found' });
    expect(
      await setSandboxLinkScope(pages, callerAs('person-1', 'member'), SESSION, 5173, 'workspace'),
    ).toMatchObject({ kind: 'ok', link: { scope: 'workspace', canShare: true } });
    await sessions.update(SESSION, 'running', { status: 'stopped', endedAt: 2100 });
    expect(
      await setSandboxLinkScope(pages, callerAs('person-1', 'member'), SESSION, 5173, 'person'),
    ).toEqual({ kind: 'link_ended' });
  });
});

describe("a link's address and its route", () => {
  it("grants the session's person a minute's visit, and the gateway routes it for them", async () => {
    const { sessions, reports, pages, gateway, signed } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    const answer = await sandboxLinkAddress(pages, callerAs('person-1', 'member'), SESSION, 5173);
    expect(answer).toEqual({
      kind: 'ok',
      url: `https://${SESSION}-5173.links.sprocket.test/?${SANDBOX_LINK_GRANT_PARAM}=grant-of-person-1`,
      expiresAt: 2000 + SANDBOX_LINK_GRANT_SECONDS,
    });
    expect(signed).toHaveLength(1);
    expect(readSandboxLinkGrantClaims(signed[0])).toEqual({
      ok: true,
      value: {
        aud: 'consola-sandbox-link',
        sub: 'person-1',
        sid: SESSION,
        port: 5173,
        iat: 2000,
        exp: 2060,
      },
    });
    expect(await gatewaySandboxLink(gateway, SESSION, 5173, 'person-1')).toMatchObject({
      kind: 'ok',
    });
  });

  it('opens to another member only once the person shared it, and never to another workspace', async () => {
    const { sessions, reports, pages, gateway } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    const teammate = callerAs('person-2', 'member');
    expect(await sandboxLinkAddress(pages, teammate, SESSION, 5173)).toEqual({ kind: 'not_found' });
    expect(await gatewaySandboxLink(gateway, SESSION, 5173, 'person-2')).toEqual({
      kind: 'not_found',
    });
    await setSandboxLinkScope(pages, callerAs('person-1', 'member'), SESSION, 5173, 'workspace');
    expect(await sandboxLinkAddress(pages, teammate, SESSION, 5173)).toMatchObject({ kind: 'ok' });
    expect(await gatewaySandboxLink(gateway, SESSION, 5173, 'person-2')).toMatchObject({
      kind: 'ok',
    });
    // Someone of another workspace, whatever it shares.
    expect(
      await sandboxLinkAddress(pages, callerAs('person-3', 'owner', 'globex'), SESSION, 5173),
    ).toEqual({ kind: 'not_found' });
    expect(await gatewaySandboxLink(gateway, SESSION, 5173, 'person-3')).toEqual({
      kind: 'not_found',
    });
  });

  it('closes to a person removed from the workspace, read live', async () => {
    const { sessions, reports, pages, gateway, membership } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    await setSandboxLinkScope(pages, callerAs('person-1', 'member'), SESSION, 5173, 'workspace');
    membership.remove('acme', 'person-2');
    expect(await gatewaySandboxLink(gateway, SESSION, 5173, 'person-2')).toEqual({
      kind: 'not_found',
    });
    membership.remove('acme', 'person-1');
    expect(await gatewaySandboxLink(gateway, SESSION, 5173, 'person-1')).toEqual({
      kind: 'not_found',
    });
  });

  it('ends with its session, for everyone', async () => {
    const { sessions, reports, pages, gateway } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    await setSandboxLinkScope(pages, callerAs('person-1', 'member'), SESSION, 5173, 'workspace');
    await sessions.update(SESSION, 'running', { status: 'stopped', endedAt: 2100 });
    for (const person of ['person-1', 'person-2']) {
      expect(await sandboxLinkAddress(pages, callerAs(person, 'member'), SESSION, 5173)).toEqual({
        kind: 'not_found',
      });
      expect(await gatewaySandboxLink(gateway, SESSION, 5173, person)).toEqual({
        kind: 'not_found',
      });
    }
  });

  it('routes to no address the deployment does not call, and says so by id alone', async () => {
    const { sessions, reports, gateway, reported } = setup();
    await sessions.insert(session());
    await keepSandboxLink(
      reports,
      OWN,
      SESSION,
      report(5173, { url: 'https://metadata.internal.sprocket.test' }),
    );
    expect(await gatewaySandboxLink(gateway, SESSION, 5173, 'person-1')).toEqual({
      kind: 'not_found',
    });
    expect(reported).toEqual([expect.stringContaining(`Session ${SESSION}:`)]);
    expect(reported.join('\n')).not.toContain('metadata.internal');
  });

  it('is unavailable when its headers cannot be opened', async () => {
    const { sessions, reports, gateway } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    const otherKey = createSecretSealer(randomBytes(32).toString('base64'), 'SESSION_SECRETS_KEY');
    expect(
      await gatewaySandboxLink({ ...gateway, sessionSecrets: otherKey }, SESSION, 5173, 'person-1'),
    ).toEqual({ kind: 'unavailable' });
  });

  it('is no headers for a port that needs none', async () => {
    const { sessions, reports, gateway } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173, { headers: {} }));
    expect(await gatewaySandboxLink(gateway, SESSION, 5173, 'person-1')).toMatchObject({
      kind: 'ok',
      headers: {},
    });
  });

  it('goes with its session', async () => {
    const { sessions, links, reports } = setup();
    await sessions.insert(session());
    await keepSandboxLink(reports, OWN, SESSION, report(5173));
    await db.delete(cloudSessions).where(eq(cloudSessions.id, SESSION));
    expect(await links.findWithHeaders(SESSION, 5173)).toBeNull();
  });
});
