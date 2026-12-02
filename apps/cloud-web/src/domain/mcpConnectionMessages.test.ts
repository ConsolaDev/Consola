import { MCP_SIGN_IN_RESULTS } from './mcpConnections';
import { describe, expect, it } from 'vitest';
import { MCP_CATALOGUE } from './mcpCatalogue';
import type { McpConnection } from './mcpConnections';
import type { AvailableMcp } from './mcpList';
import type { McpRow } from './plugins';
import {
  accountUseWords,
  actsAsWords,
  availableLine,
  availableName,
  availableSignInFact,
  agentServerWords,
  connectionHealthLabel,
  connectionHealthTitle,
  connectionHealthWords,
  connectionLine,
  connectionState,
  factoryConnectionMeta,
  factoryNamer,
  fromPluginsWords,
  grantedTo,
  healthWords,
  howAgentsUse,
  isConnected,
  MCP_HEALTH_LABELS,
  MCP_HEALTHS,
  mayTryAgain,
  mcpsFoundWords,
  needOf,
  noMcpMatches,
  noSignInWords,
  otherSiteWarning,
  ownerWords,
  removeQuestion,
  shadowedWords,
  signInActionLabel,
  signInFact,
  signInResultTitle,
  signInResultWords,
  signInStartWords,
  signInUnknownWords,
  signInWithLabel,
  toolsReadWords,
  trustServerWords,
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

  it('says where its server is, and the factory whose own it is', () => {
    expect(connectionLine(connection, nameOf)).toBe('mcp.sprocket.example');
    expect(
      connectionLine({ ...connection, owner: { kind: 'factory', factoryId: 'f-call' } }, nameOf),
    ).toBe('mcp.sprocket.example · On-Call');
  });

  it('says who it is granted to, by name and in words', () => {
    expect(grantedTo(connection, nameOf)).toEqual([]);
    expect(
      grantedTo(
        {
          ...connection,
          grants: [
            { factoryId: 'f-desk', access: 'read' },
            { factoryId: 'f-call', access: 'write' },
          ],
        },
        nameOf,
      ),
    ).toEqual([
      { factoryId: 'f-call', name: 'On-Call', access: 'read and write' },
      { factoryId: 'f-desk', name: 'Support Desk', access: 'read' },
    ]);
  });

  it('says how it stands, and only to who sees every grant that no factory may use it', () => {
    const granted = {
      ...connection,
      grants: [{ factoryId: 'f-desk', access: 'read' as const }],
    };
    expect(connectionState(granted, true)).toEqual({ tone: 'good', words: 'Connected' });
    expect(connectionState(connection, true)).toEqual({
      tone: 'good',
      words: 'Connected · no factory may use it yet',
    });
    expect(connectionState(connection, false)).toEqual({ tone: 'good', words: 'Connected' });
    const changed = { names: [], checkedAt: '2026-11-29T10:00:00.000Z', changed: true };
    expect(connectionState({ ...granted, tools: changed }, true)).toEqual({
      tone: 'waits',
      words: 'Connected · tools changed',
    });
    const states = [
      ['unchecked', 'quiet', 'Not checked'],
      ['unreachable', 'waits', 'Not answering'],
      ['refused', 'bad', 'Refused'],
      ['needs_reconnect', 'waits', 'Key needed'],
    ] as const;
    for (const [health, tone, words] of states) {
      expect(connectionState({ ...connection, health }, true)).toEqual({ tone, words });
    }
    expect(connectionState({ ...connection, auth: 'oauth', health: 'unchecked' }, true)).toEqual({
      tone: 'waits',
      words: 'Not signed in',
    });
  });

  it('says what a person has to do before it works', () => {
    expect(needOf(connection)).toBeNull();
    expect(needOf({ ...connection, health: 'needs_reconnect' })).toBe('key');
    expect(needOf({ auth: 'oauth', actsAs: null, health: 'unchecked' })).toBe('sign-in');
    expect(needOf({ auth: 'oauth', actsAs: 'p-1', health: 'needs_reconnect' })).toBe('sign-in');
    expect(needOf({ auth: 'oauth', actsAs: 'p-1', health: 'ok' })).toBeNull();
    // A server that does not answer is nothing a sign-in puts right.
    expect(needOf({ auth: 'oauth', actsAs: 'p-1', health: 'unreachable' })).toBeNull();
  });

  it('says how it proves who it is, as a fact', () => {
    expect(signInFact(connection, () => null)).toBe('API key, as a Bearer token');
    expect(signInFact({ ...connection, header: 'x-api-key', scheme: 'raw' }, () => null)).toBe(
      'API key, in x-api-key',
    );
    expect(signInFact({ ...connection, auth: 'oauth', actsAs: 'p-1' }, () => 'Dana')).toBe(
      'Acts as Dana',
    );
  });

  it('says what an agent needs to use it', () => {
    expect(howAgentsUse('tracker')).toContain('factory is listed here');
    expect(howAgentsUse('tracker')).toContain('`tracker`');
  });
});

describe('a server that is not added', () => {
  const row: McpRow = {
    installId: 'i-1',
    plugin: 'Tracker',
    marketplace: 'Sprocket',
    name: 'tracker\nserver',
    transport: 'http',
    url: 'https://mcp.sprocket.example/mcp',
    headers: {},
    args: [],
    needs: [],
    connectable: true,
  };
  const named = (over: Partial<McpRow> = {}): AvailableMcp => ({
    kind: 'plugin',
    row: { ...row, ...over },
    rows: [{ ...row, ...over }],
    state: { kind: 'connectable' },
    service: null,
  });

  it('is said by its name and the plugins that name it, each on one line', () => {
    expect(availableName(named())).toBe('tracker server');
    expect(availableLine(named())).toBe('From the Tracker plugin');
    expect(fromPluginsWords(['Tracker', 'Wiki', 'Tracker'])).toBe(
      'From the Tracker and Wiki plugins',
    );
    expect(fromPluginsWords(['A', 'B', 'C'])).toBe('From the A, B and C plugins');
    const [service] = MCP_CATALOGUE;
    if (service === undefined) throw new Error('no service');
    expect(availableName({ kind: 'service', service })).toBe('Atlassian');
    expect(availableLine({ kind: 'service', service })).toBe('Jira, Confluence and Compass');
  });

  it('says how it is signed in to, as far as it is known', () => {
    expect(availableSignInFact(named())).toBe('A sign-in or an API key');
    expect(availableSignInFact(named({ headers: { 'X-Api-Key': '${KEY}' } }))).toBe(
      'API key, in x-api-key',
    );
    expect(availableSignInFact(named({ headers: { A: '${A}', B: '${B}' } }))).toBe(
      'API keys, in A, B',
    );
    const miro = MCP_CATALOGUE.find(({ id }) => id === 'miro');
    if (miro === undefined) throw new Error('no Miro');
    expect(availableSignInFact({ kind: 'service', service: miro })).toBe('A sign-in');
  });

  it('names the host to trust, never a name', () => {
    expect(trustServerWords('mcp.sprocket.example')).toContain('whoever runs mcp.sprocket.example');
    expect(trustServerWords(null)).toContain('whoever runs it');
  });
});

describe('a search of the MCPs', () => {
  it('says what it found, and what it looked for on one line', () => {
    expect(mcpsFoundWords(0)).toBe('No MCP found');
    expect(mcpsFoundWords(1)).toBe('1 MCP found');
    expect(mcpsFoundWords(3)).toBe('3 MCPs found');
    expect(noMcpMatches('tra\ncker')).toBe('No MCP matches “tra cker”.');
  });
});

describe('what is said of an MCP connection', () => {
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
      'You sign in at auth.tracker.example. The server at mcp.tracker.example then uses your account there, and every agent granted this connection acts as you. A service account is better for something several people use.',
    );
  });

  it('names the vendor only where the server’s host is its own, else the host', () => {
    expect(signInWithLabel('https://mcp.notion.com/mcp')).toBe('Sign in with Notion');
    expect(signInWithLabel('https://mcp.notion.com.sprocket.example/mcp')).toBe(
      'Sign in with mcp.notion.com.sprocket.example',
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
      expect(signInResultTitle(result)).toBe(
        result === 'connected' ? 'Signed in' : 'The sign-in didn’t finish',
      );
    }
  });

  it('says whose a server known already will be', () => {
    expect(ownerWords({ kind: 'workspace' }, 'The workspace')).toBe('owned by the workspace');
    expect(ownerWords({ kind: 'factory', factoryId: 'f-1' }, 'Release notes')).toBe(
      'owned by Release notes',
    );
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
    expect(signInResultWords('connected')).toBe('The connection acts as you.');
    const facts = { auth: 'oauth' as const, actsAs: 'p-1', reconnectReason: null };
    expect(signInResultWords('connected', { ...facts, health: 'ok' })).toBe(
      'The connection acts as you, and its tools were read.',
    );
    expect(signInResultWords('connected', { ...facts, health: 'refused' })).toBe(
      `The connection acts as you, but its tools could not be read. ${connectionHealthWords({ ...facts, health: 'refused' }, 'servers')}`,
    );
    expect(signInResultWords('denied', { ...facts, health: 'ok' })).toBe(
      signInResultWords('denied'),
    );
  });

  it('says a sign-in the server then refused is not one to begin again', () => {
    const refused = {
      auth: 'oauth' as const,
      actsAs: 'p-1',
      health: 'needs_reconnect' as const,
      reconnectReason: null,
    };
    expect(signInResultTitle('connected', refused)).toBe(
      'You signed in, but the server refused it',
    );
    expect(signInResultWords('connected', refused)).toBe(
      'The server’s admin may have to allow Consola first. Once they have, press Check.',
    );
    expect(signInResultTitle('connected', { ...refused, health: 'ok' })).toBe('Signed in');
    // It is still said once the page no longer remembers the sign-in, to who can do something.
    expect(connectionHealthWords(refused, 'servers')).toMatch(
      /Press Sign in again to connect it\. .*admin may have to allow Consola first/,
    );
    expect(connectionHealthWords(refused, 'member')).not.toMatch(/admin may have to allow/);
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
    expect(connectionHealthTitle(lapsed)).toBe('Signed out');
    expect(connectionHealthTitle(oauth)).toBe('Not signed in');
    expect(signInActionLabel(null)).toBe('Sign in');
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
