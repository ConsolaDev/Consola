import { MCP_SIGN_IN_RESULTS } from './mcpConnections';
import { describe, expect, it } from 'vitest';
import type { McpConnection } from './mcpConnections';
import {
  accountUseWords,
  actsAsWords,
  agentServerWords,
  connectionHealthLabel,
  connectionHealthWords,
  connectionMeta,
  factoryConnectionMeta,
  factoryNamer,
  grantsWords,
  healthWords,
  isConnected,
  MCP_HEALTH_LABELS,
  MCP_HEALTHS,
  mayTryAgain,
  noSignInWords,
  otherSiteWarning,
  removeQuestion,
  shadowedWords,
  signInActionLabel,
  signInResultWords,
  signInStartWords,
  signInUnknownWords,
  toolsReadWords,
} from './mcpConnectionMessages';

const connection: McpConnection = {
  connectionId: 'c-1',
  name: 'tracker',
  displayName: 'Tracker',
  url: 'https://mcp.sprocket.example/mcp',
  header: 'authorization',
  scheme: 'bearer',
  auth: 'api_key',
  actsAs: null,
  owner: { kind: 'workspace' },
  health: 'ok',
  reconnectReason: null,
  tools: {
    names: [
      { name: 'list_issues', readOnly: true },
      { name: 'save_comment', readOnly: false },
    ],
    checkedAt: '2026-11-29T10:00:00.000Z',
    changed: false,
  },
  grants: [],
};

const nameOf = factoryNamer([
  { id: 'f-desk', name: 'Support Desk' },
  { id: 'f-call', name: 'On-Call' },
]);

describe('how a connection is said', () => {
  it('names factories, and one the page has not read as a factory', () => {
    expect(nameOf('f-desk')).toBe('Support Desk');
    expect(nameOf('f-gone')).toBe('a factory');
    expect(factoryNamer(null)('f-desk')).toBe('a factory');
  });

  it('says whose it is and what tools it has', () => {
    expect(connectionMeta(connection, nameOf)).toBe('MCP · workspace · 2 tools (1 read, 1 write)');
    expect(
      connectionMeta(
        { ...connection, owner: { kind: 'factory', factoryId: 'f-call' }, tools: null },
        nameOf,
      ),
    ).toBe('MCP · On-Call');
  });

  it('says who it is granted to, by name and in words', () => {
    expect(grantsWords(connection, nameOf)).toBe('Granted to no factory yet.');
    expect(
      grantsWords(
        {
          ...connection,
          grants: [
            { factoryId: 'f-desk', access: 'read' },
            { factoryId: 'f-call', access: 'write' },
          ],
        },
        nameOf,
      ),
    ).toBe('Granted to: On-Call (read and write), Support Desk (read)');
  });

  it('labels every health', () => {
    for (const health of MCP_HEALTHS) expect(MCP_HEALTH_LABELS[health]).not.toBe('');
  });

  it('lists what the relay read', () => {
    expect(toolsReadWords(connection.tools?.names ?? [])).toBe(
      'The relay read 2 tools (1 read, 1 write).',
    );
    expect(toolsReadWords([])).toBe('The relay read no tools: the server lists none.');
  });
});

describe('a factory’s view', () => {
  it('says whose a connection is and what the factory may do with it', () => {
    expect(factoryConnectionMeta({ ...connection, access: 'write', shadowed: false })).toBe(
      'The workspace’s · may read and write · 2 tools (1 read, 1 write)',
    );
    expect(
      factoryConnectionMeta({
        ...connection,
        owner: { kind: 'factory', factoryId: 'f-desk' },
        tools: null,
        access: 'read',
        shadowed: false,
      }),
    ).toBe('This factory’s own · may read');
  });

  it('says why a shadowed connection is not used', () => {
    expect(shadowedWords('linear')).toBe('Not used: this factory has its own `linear`.');
  });

  it('says what each server of an agent gives it', () => {
    expect(
      agentServerWords({
        name: 'linear',
        connectionId: 'c-1',
        tools: ['list_issues', 'get_issue'],
      }),
    ).toBe('2 tools: list_issues, get_issue');
    expect(agentServerWords({ name: 'linear', connectionId: 'c-1', tools: ['get_issue'] })).toBe(
      '1 tool: get_issue',
    );
    expect(agentServerWords({ name: 'linear', connectionId: null, tools: [] })).toBe(
      'Not connected',
    );
    expect(agentServerWords({ name: 'linear', connectionId: 'c-1', tools: [] })).toBe('No tools');
  });
});

describe('signing in (CON-270)', () => {
  const tracker = {
    url: 'https://mcp.tracker.example/mcp',
    signInHost: 'auth.tracker.example',
    sameSite: true,
  };
  const elsewhere = { ...tracker, signInHost: 'login.sprocket.example', sameSite: false };

  it('names whose account which server will use, by host, before the person leaves', () => {
    expect(accountUseWords(tracker)).toBe(
      'Your account at auth.tracker.example will be used by the server at mcp.tracker.example. Every run of the agents granted this connection will act as you there. A service account is better for something several people use.',
    );
  });

  it('warns when the two hosts are not one site, naming both, and only then', () => {
    expect(otherSiteWarning(tracker)).toBeNull();
    expect(otherSiteWarning(elsewhere)).toBe(
      'Careful: login.sprocket.example and mcp.tracker.example are different sites, so different people may run them. Continue only if you trust the server at mcp.tracker.example with your account at login.sprocket.example.',
    );
  });

  it('says in words why a sign-in could not start: what was shown no longer holds, or too many', () => {
    expect(signInStartWords({ kind: 'address-changed' })).toMatch(/address changed/);
    expect(signInStartWords({ kind: 'sign-in-moved' })).toMatch(
      /somewhere else than you were told/,
    );
    expect(signInStartWords({ kind: 'too-many' })).toMatch(/Wait a few minutes/);
    expect(signInStartWords({ kind: 'not-offered', reason: 'no_pkce' })).toMatch(/PKCE/);
    expect(signInStartWords({ kind: 'invalid', message: 'Use an `https` address.' })).toBe(
      'Use an `https` address.',
    );
  });

  it('says who a connection acts as, one who left, and one not read yet', () => {
    const names = new Map([['p-1', 'Dana']]);
    const nameOf = (id: string) => names.get(id) ?? null;
    expect(actsAsWords('p-1', nameOf)).toBe('Acts as Dana.');
    expect(actsAsWords('p-2', nameOf)).toBe('Acts as someone no longer in this workspace.');
    expect(actsAsWords('p-1', () => undefined)).toBe('Acts as the person who signed in.');
    expect(actsAsWords(null, nameOf)).toBe('Not signed in yet.');
  });

  it('says every result of a sign-in in words, and one it does not know without quoting it', () => {
    for (const result of [...MCP_SIGN_IN_RESULTS, 'unknown' as const]) {
      const words = signInResultWords(result);
      expect(words.length).toBeGreaterThan(10);
      expect(words).not.toContain('_');
    }
  });

  it('never speaks of a key to someone who signed in', () => {
    const signedIn = { auth: 'oauth' as const, actsAs: 'p-1', reconnectReason: null };
    for (const health of MCP_HEALTHS) {
      for (const place of ['servers', 'servers-no-relay', 'member', 'factory'] as const) {
        const words = connectionHealthWords({ ...signedIn, health }, place);
        expect(words).not.toMatch(/\bkey\b/);
        expect(words.length).toBeGreaterThan(10);
      }
    }
    expect(removeQuestion({ ...connection, auth: 'oauth' })).toContain('forgets its sign-in');
    expect(removeQuestion(connection)).toContain('forgets its key');
  });

  it('says a sign-in worked without claiming its tools were read, and what was if they were not', () => {
    expect(signInResultWords('connected')).toBe('Signed in. The connection acts as you.');
    const facts = { auth: 'oauth' as const, actsAs: 'p-1', reconnectReason: null };
    expect(signInResultWords('connected', { ...facts, health: 'ok' })).toBe(
      'Signed in. The connection acts as you, and its tools were read.',
    );
    expect(signInResultWords('connected', { ...facts, health: 'refused' })).toBe(
      `Signed in, but its tools could not be read. ${connectionHealthWords({ ...facts, health: 'refused' }, 'servers')}`,
    );
    expect(signInResultWords('denied', { ...facts, health: 'ok' })).toBe(
      signInResultWords('denied'),
    );
  });

  it('offers Try again where a new sign-in could end otherwise', () => {
    for (const result of ['denied', 'refused', 'expired', 'bad_state', 'unavailable'] as const) {
      expect(mayTryAgain(result)).toBe(true);
    }
    for (const result of ['connected', 'not_allowed', 'not_configured', 'signed_out'] as const) {
      expect(mayTryAgain(result)).toBe(false);
    }
  });

  it('says why this Consola’s address is what keeps it from signing in, and what to do instead', () => {
    expect(noSignInWords('needs_public_address')).toMatch(/public https address.*API key/);
    expect(signInStartWords({ kind: 'registration-refused', reason: 'redirect' })).toMatch(
      /send people back to this Consola.*public https address.*add it again with an API key/,
    );
    expect(signInStartWords({ kind: 'registration-refused', reason: 'other' })).toMatch(
      /add it again with an API key/,
    );
  });

  it('says why the server could not be asked how to sign in, for every way that fails', () => {
    const words = (
      ['relay-unavailable', 'relay-not-configured', 'not-configured', 'unavailable'] as const
    ).map((kind) => signInUnknownWords({ kind }));
    expect(new Set(words).size).toBe(4);
    for (const each of words) expect(each).toMatch(/API key/);
    expect(signInUnknownWords({ kind: 'invalid', message: 'Use an `https` address.' })).toBe(
      'Use an `https` address.',
    );
  });

  it('says a signed-in connection’s health for its sign-in, and a key’s as before', () => {
    const oauth = {
      auth: 'oauth' as const,
      actsAs: null,
      health: 'unchecked' as const,
      reconnectReason: null,
    };
    expect(connectionHealthWords(oauth, 'servers')).toMatch(/Sign in/);
    expect(connectionHealthLabel(oauth)).toBe('Not signed in');
    const lapsed = { ...oauth, actsAs: 'p-1', health: 'needs_reconnect' as const };
    expect(connectionHealthWords(lapsed, 'member')).toMatch(/owner or admin signs it in again/);
    expect(connectionHealthLabel(lapsed)).toBe('Sign in again');
    expect(signInActionLabel('p-1')).toBe('Sign in again');
    const keyed = { ...lapsed, auth: 'api_key' as const, actsAs: null };
    expect(connectionHealthWords(keyed, 'servers')).toBe(healthWords('needs_reconnect', 'servers'));
  });

  it('says the person a connection acted as left, and what to do where it is read', () => {
    const left = {
      auth: 'oauth' as const,
      actsAs: null,
      health: 'needs_reconnect' as const,
      reconnectReason: 'person_left' as const,
    };
    expect(connectionHealthWords(left, 'servers')).toBe(
      'The person this connection acted as left the workspace. Press Sign in to connect it.',
    );
    expect(connectionHealthWords(left, 'factory')).toBe(
      'The person this connection acted as left the workspace. An owner or admin signs it in again.',
    );
    expect(connectionHealthLabel(left)).toBe('Sign in again');
  });
});

describe('a connection a page calls connected', () => {
  const signed = { auth: 'oauth' as const, actsAs: 'person-dana', health: 'ok' as const };

  it('is one whose key or sign-in worked when it was last checked', () => {
    expect(isConnected({ auth: 'api_key', actsAs: null, health: 'ok' })).toBe(true);
    expect(isConnected(signed)).toBe(true);
  });

  it('is not one that waits for its sign-in, its key or a check', () => {
    expect(isConnected({ ...signed, actsAs: null })).toBe(false);
    expect(isConnected({ ...signed, health: 'needs_reconnect' })).toBe(false);
    for (const health of MCP_HEALTHS.filter((each) => each !== 'ok')) {
      expect(isConnected({ auth: 'api_key', actsAs: null, health })).toBe(false);
    }
  });
});
