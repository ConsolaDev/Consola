import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import { createCloudSessionStore } from '../adapters/persistence/cloudSessions.js';
import { createConversationRecordStore } from '../adapters/persistence/conversationRecords.js';
import { createSandboxLinkStore } from '../adapters/persistence/sandboxLinks.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import type { Database } from '../adapters/persistence/database.js';
import { createSecretSealer } from '../adapters/sealing/secretSealer.js';
import type { CloudSession } from '../domain/cloudSession.js';
import { checkGatewaySockets, gatewayRoute } from './gateway.js';
import { sealHostHeaders } from './hostHeaders.js';
import { fakeMembership } from './membership.test-helpers.js';
import type { GatewayPorts } from './ports.js';

let db: Database;
let close: () => Promise<void>;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
});
afterEach(async () => {
  await close();
});

const HEADERS = { 'e2b-traffic-access-token': 'token-of-sbx-sprocket-1' };
const secrets = createSecretSealer(randomBytes(32).toString('base64'), 'SESSION_SECRETS_KEY');

/** A person's session in `acme`, running at an address under `e2b.app`. */
const session = (over: Partial<CloudSession> = {}): CloudSession => ({
  id: 'session-1',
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

function setup() {
  const membership = fakeMembership();
  membership.put('acme', 'person-1', 'member');
  const reported = memoryLog();
  const ports: GatewayPorts = {
    sessions: createCloudSessionStore(db),
    membership,
    sessionSecrets: secrets,
    addresses: { suffixes: ['e2b.app'], local: false },
    log: reported.log,
    records: createConversationRecordStore(db),
    links: createSandboxLinkStore(db),
  };
  /** Records `row`, with its host's headers sealed as a runner's update would leave them. */
  const holds = async (row: CloudSession, headers: Record<string, string> = HEADERS) => {
    await ports.sessions.insert(row);
    await ports.sessions.update(row.id, row.status, {
      hostHeaders: sealHostHeaders(secrets, headers),
    });
  };
  return { ports, membership, reported, holds };
}

describe('gatewayRoute', () => {
  it("is a running session's address with its sandbox's headers, opened", async () => {
    const { ports, holds } = setup();
    await holds(session());
    expect(await gatewayRoute(ports, 'session-1')).toEqual({
      kind: 'ok',
      hostUrl: 'https://7420-sbx-sprocket-1.e2b.app',
      headers: HEADERS,
    });
  });

  it('is no headers for a host that needs none', async () => {
    const { ports, holds } = setup();
    await holds(session(), {});
    expect(await gatewayRoute(ports, 'session-1')).toMatchObject({ kind: 'ok', headers: {} });
  });

  it.each([
    ['still starting', { status: 'starting' as const, hostUrl: null }],
    ['running with no address yet', { hostUrl: null }],
    ['stopped', { status: 'stopped' as const, endedAt: 2000 }],
    ['failed', { status: 'failed' as const, endedAt: 2000, error: 'The sandbox ended.' }],
  ])('is not_found for a session %s', async (_what, over) => {
    const { ports, holds } = setup();
    await holds(session(over));
    expect(await gatewayRoute(ports, 'session-1')).toEqual({ kind: 'not_found' });
  });

  it('is not_found for an id the app does not hold', async () => {
    const { ports } = setup();
    expect(await gatewayRoute(ports, 'nope')).toEqual({ kind: 'not_found' });
  });

  it('never routes to an address the deployment does not call, and says so by id alone', async () => {
    const { ports, holds, reported } = setup();
    await holds(session({ hostUrl: 'https://metadata.internal.sprocket.test' }));
    expect(await gatewayRoute(ports, 'session-1')).toEqual({ kind: 'not_found' });
    expect(reported.messages()).toEqual([expect.stringContaining('Session session-1:')]);
    expect(reported.text()).not.toContain('metadata.internal');
    expect(reported.text()).not.toContain(HEADERS['e2b-traffic-access-token']);
  });

  it('is unavailable while its headers cannot be opened, sealed under another key', async () => {
    const { ports } = setup();
    await ports.sessions.insert(session());
    const otherKey = createSecretSealer(randomBytes(32).toString('base64'));
    await ports.sessions.update('session-1', 'running', {
      hostHeaders: sealHostHeaders(otherKey, HEADERS),
    });
    expect(await gatewayRoute(ports, 'session-1')).toEqual({ kind: 'unavailable' });
    expect(await gatewayRoute({ ...ports, sessionSecrets: null }, 'session-1')).toEqual({
      kind: 'unavailable',
    });
  });
});

describe('checkGatewaySockets', () => {
  it('keeps each socket whose session runs for a member who sees it, in the order asked', async () => {
    const { ports, membership, holds } = setup();
    membership.put('acme', 'person-2', 'member');
    await holds(session());
    await holds(session({ id: 'session-2', personId: 'person-2' }));
    await holds(session({ id: 'session-3', status: 'stopped', endedAt: 2000 }));
    await holds(
      session({
        id: 'run-1',
        personId: null,
        origin: {
          kind: 'slack',
          factoryId: 'factory-1',
          factoryName: 'Sprocket helpers',
          agent: 'orchestrator',
          via: 'dm',
          message: {
            teamId: 'T1',
            channelId: 'D1',
            threadTs: '1.1',
            messageTs: '1.1',
            permalink: 'https://sprocket.slack.com/archives/D1/p11',
            title: 'Look at the catalog',
          },
        },
      }),
    );
    const checks = [
      { sessionId: 'session-1', personId: 'person-1' },
      { sessionId: 'session-2', personId: 'person-1' },
      { sessionId: 'session-3', personId: 'person-1' },
      { sessionId: 'run-1', personId: 'person-2' },
      { sessionId: 'nope', personId: 'person-1' },
      { sessionId: 'session-2', personId: 'person-2' },
    ];
    expect(await checkGatewaySockets(ports, checks)).toEqual([
      { ...checks[0], keep: true },
      // Another person's session.
      { ...checks[1], keep: false },
      // Ended.
      { ...checks[2], keep: false },
      // An agent run, which every member sees.
      { ...checks[3], keep: true },
      // No such session.
      { ...checks[4], keep: false },
      { ...checks[5], keep: true },
    ]);
  });

  it('closes the sockets of a person no longer a member, read live', async () => {
    const { ports, membership, holds } = setup();
    await holds(session());
    const check = [{ sessionId: 'session-1', personId: 'person-1' }];
    expect(await checkGatewaySockets(ports, check)).toEqual([{ ...check[0], keep: true }]);
    membership.remove('acme', 'person-1');
    expect(await checkGatewaySockets(ports, check)).toEqual([{ ...check[0], keep: false }]);
  });

  it("reads each person's membership of a workspace once, and nothing for an empty check", async () => {
    const { ports, holds } = setup();
    await holds(session());
    const asked: string[] = [];
    const counting = {
      ...ports,
      membership: {
        ...ports.membership,
        roleOf: (personId: string, workspaceId: string) => {
          asked.push(`${personId}@${workspaceId}`);
          return ports.membership.roleOf(personId, workspaceId);
        },
      },
    };
    const check = { sessionId: 'session-1', personId: 'person-1' };
    await checkGatewaySockets(counting, [check, check, check]);
    expect(asked).toEqual(['person-1@acme']);
    expect(await checkGatewaySockets(counting, [])).toEqual([]);
  });
});
