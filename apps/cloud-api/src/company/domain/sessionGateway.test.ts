import { describe, expect, it } from 'vitest';
import { SESSION_PLACEHOLDER as CONFIG_PLACEHOLDER } from '../../config.js';
import type { CloudSession } from './cloudSession.js';
import {
  GATEWAY_SOCKET_CHECKS_MAX,
  gatewayAddressOf,
  maySocketStay,
  readSocketChecks,
  SESSION_PLACEHOLDER,
} from './sessionGateway.js';

const TEMPLATE = 'https://{session}.sessions.sprocket.test';
const TAG = '0123456789abcdef0123';

describe('gatewayAddressOf', () => {
  it("fills the session's id in, as config.ts checks the template", () => {
    expect(SESSION_PLACEHOLDER).toBe(CONFIG_PLACEHOLDER);
    expect(gatewayAddressOf(TEMPLATE, '0b6d2c1e-9d7a-4c55-8f3e-2a1b0c9d8e7f', TAG)).toBe(
      `https://0b6d2c1e-9d7a-4c55-8f3e-2a1b0c9d8e7f-${TAG}.sessions.sprocket.test`,
    );
    expect(gatewayAddressOf('http://{session}.sessions.localhost:3200', 'session-1', TAG)).toBe(
      `http://session-1-${TAG}.sessions.localhost:3200`,
    );
    // The label stays a host's: at most 63 characters, for an id of 42.
    const longest = gatewayAddressOf(TEMPLATE, 'a'.repeat(42), TAG) ?? '';
    expect(new URL(longest).hostname.split('.')[0]).toHaveLength(63);
    expect(gatewayAddressOf(TEMPLATE, 'session-1', 'NOT-A-TAG')).toBeNull();
  });

  it.each([
    ['capitals, which a browser lowers', 'Session-1'],
    ['a dot, which would be two labels', 'session.1'],
    ['a leading dash', '-session'],
    ['a trailing dash', 'session-'],
    ['an empty id', ''],
    ['over 42 characters, past which its label is no host’s', 'a'.repeat(43)],
    ['a slash', 'session/1'],
  ])('names no address for an id with %s', (_what, id) => {
    expect(gatewayAddressOf(TEMPLATE, id, TAG)).toBeNull();
  });
});

const session = (over: Partial<CloudSession> = {}): CloudSession => ({
  id: 'session-1',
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

const agentRunOrigin: CloudSession['origin'] = {
  kind: 'slack',
  factoryId: 'factory-1',
  factoryName: 'Sprocket helpers',
  agent: 'orchestrator',
  via: 'mention',
  message: {
    teamId: 'T1',
    channelId: 'C1',
    threadTs: '1.1',
    messageTs: '1.1',
    permalink: 'https://sprocket.slack.com/archives/C1/p11',
    title: 'Look at the catalog',
  },
};

describe('maySocketStay', () => {
  const mine = { sessionId: 'session-1', personId: 'person-1' };

  it('keeps a running session for its person while they are a member', () => {
    expect(maySocketStay(session(), mine, true)).toBe(true);
  });

  it("keeps an agent run's socket for any member of its workspace", () => {
    const run = session({ personId: null, origin: agentRunOrigin });
    expect(maySocketStay(run, { sessionId: 'session-1', personId: 'person-2' }, true)).toBe(true);
  });

  it("keeps a person's session with a factory for that person alone", () => {
    const web = session({
      origin: {
        kind: 'web',
        factoryId: 'factory-1',
        factoryName: 'Code review',
        agent: 'orchestrator',
        title: 'Price it',
      },
    });
    expect(maySocketStay(web, mine, true)).toBe(true);
    expect(maySocketStay(web, { sessionId: 'session-1', personId: 'person-2' }, true)).toBe(false);
  });

  it.each([
    ['no such session', null, mine, true],
    ['a session that stopped', session({ status: 'stopped', endedAt: 2000 }), mine, true],
    ['a session that failed', session({ status: 'failed', endedAt: 2000 }), mine, true],
    ['a session still starting', session({ status: 'starting' }), mine, true],
    ['a person who is no longer a member', session(), mine, false],
    ["another person's session", session(), { sessionId: 'session-1', personId: 'person-2' }, true],
  ] as const)('closes %s', (_what, found, check, member) => {
    expect(maySocketStay(found, check, member)).toBe(false);
  });
});

describe('readSocketChecks', () => {
  it('reads exactly { sockets }, each a session and a person', () => {
    const body = {
      sockets: [
        { sessionId: 'session-1', personId: 'person-1' },
        { sessionId: 'session-2', personId: 'person-1' },
      ],
    };
    expect(readSocketChecks(body)).toEqual({ ok: true, value: body.sockets });
    expect(readSocketChecks({ sockets: [] })).toEqual({ ok: true, value: [] });
  });

  it.each([
    ['null', null],
    ['a list', []],
    ['another field', { sockets: [], workspaceId: 'acme' }],
    ['no sockets', {}],
    ['sockets that are no list', { sockets: 'session-1' }],
    ['a socket with another field', { sockets: [{ sessionId: 's', personId: 'p', ws: 'acme' }] }],
    ['a socket with no person', { sockets: [{ sessionId: 's' }] }],
    ['an empty id', { sockets: [{ sessionId: '', personId: 'p' }] }],
    ['an id that is no string', { sockets: [{ sessionId: 1, personId: 'p' }] }],
    ['an id too long', { sockets: [{ sessionId: 'a'.repeat(257), personId: 'p' }] }],
    [
      'too many sockets',
      {
        sockets: Array.from({ length: GATEWAY_SOCKET_CHECKS_MAX + 1 }, (_, n) => ({
          sessionId: `session-${n}`,
          personId: 'p',
        })),
      },
    ],
  ])('refuses %s', (_what, body) => {
    expect(readSocketChecks(body)).toEqual({ ok: false });
  });
});
