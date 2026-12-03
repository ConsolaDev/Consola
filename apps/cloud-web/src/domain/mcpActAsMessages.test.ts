import { describe, expect, it } from 'vitest';
import type { ServiceMethod } from './mcpActAs';
import {
  accessKeptWords,
  actsAsIdentity,
  actsNowWords,
  checkUnansweredWords,
  clientSecretOffWords,
  connectionHealthLabel,
  connectionHealthWords,
  credentialsWords,
  howSentWords,
  howToGetOf,
  maySaveAnyway,
  mayTryAgain,
  needLabel,
  needOf,
  needWhy,
  oldCredentialWords,
  otherTokenSiteWarning,
  saveAnywayWords,
  serverNameOf,
  signInOffWords,
  signInResultTitle,
  signInResultWords,
  stillActsWords,
  submitWords,
  trustWords,
  whereSecretGoes,
} from './mcpConnectionMessages';

const NO_SIGN_IN_REASONS = [
  'no_sign_in',
  'resource_mismatch',
  'issuer_mismatch',
  'no_pkce',
  'unsupported',
  'unsafe_address',
  'unreachable',
  'no_client',
  'needs_public_address',
] as const;

describe('why a choice is off', () => {
  it('names the server and says it plainly, for every reason', () => {
    expect(signInOffWords('no_sign_in', 'Miro')).toBe('Miro has no sign-in Consola can use.');
    for (const reason of NO_SIGN_IN_REASONS) {
      const words = signInOffWords(reason, 'mcp.sprocket.example');
      expect(words).toMatch(/\.$/);
      expect(words.length).toBeLessThan(120);
      // The other choice stands beside it: it is not told to use one.
      expect(words).not.toMatch(/API key/);
      expect(words).not.toContain('_');
    }
    expect(clientSecretOffWords('not_offered')).toBe('This server takes no client ID and secret.');
  });

  it('names a server by its vendor only where the host is the vendor’s', () => {
    expect(serverNameOf('https://mcp.miro.com/')).toBe('Miro');
    expect(serverNameOf('https://mcp.sprocket.example/miro')).toBe('mcp.sprocket.example');
    expect(serverNameOf('')).toBe('This server');
  });
});

describe('where a secret goes', () => {
  it('names the one host it is sent to', () => {
    expect(whereSecretGoes('auth.atlassian.com')).toBe(
      'Sealed, and sent only to auth.atlassian.com.',
    );
  });
});

describe('how a key is sent', () => {
  it('names the header only where it is not the usual one', () => {
    expect(howSentWords({ header: '', scheme: 'bearer' })).toBe('How it is sent');
    expect(howSentWords({ header: '', scheme: 'raw' })).toBe('How it is sent');
    expect(howSentWords({ header: 'x-api-key', scheme: 'raw' })).toBe('Sent in x-api-key');
  });
});

describe('how to get one', () => {
  it('is the well-known service’s, by the server’s address and never a name', () => {
    expect(howToGetOf('https://mcp.atlassian.com/v2/mcp', 'client_credentials')?.page).toContain(
      'support.atlassian.com',
    );
    expect(howToGetOf('https://mcp.notion.com/mcp', 'client_credentials')).toBeNull();
    expect(howToGetOf('https://mcp.sprocket.example/mcp', 'api_key')).toBeNull();
  });
});

const account = {
  auth: 'client_credentials',
  serviceAccount: { clientId: 'sprocket-agents', tokenHost: 'auth.atlassian.com', scope: null },
} as const;
const CHECK_FAILURES = [
  'unreachable',
  'unauthorized',
  'refused',
  'not_mcp',
  'too_large',
  'credentials_refused',
  'token_unreachable',
] as const;
const nameOf = (id: string) =>
  ({ f1: 'Software Factory', f2: 'On-call', f3: 'Docs' })[id] ?? 'a factory';
const grant = (factoryId: string) => ({ factoryId, access: 'read' as const });

describe('what a change keeps and lets go of', () => {
  it('says who keeps its access, by name while there are few', () => {
    expect(accessKeptWords([], nameOf)).toBeNull();
    expect(accessKeptWords([grant('f1')], nameOf)).toBe('Software Factory keeps its access.');
    expect(accessKeptWords([grant('f1'), grant('f2')], nameOf)).toBe(
      'On-call and Software Factory keep their access.',
    );
    expect(accessKeptWords([grant('f1'), grant('f2'), grant('f3')], nameOf)).toBe(
      'All 3 factories keep their access.',
    );
  });

  const person = () => 'Dana Sprocket';
  const oauth = { auth: 'oauth', actsAs: 'p-1', serviceAccount: null } as const;
  const key = { auth: 'api_key', actsAs: null, serviceAccount: null } as const;

  it('says what happens to what it used, and nothing where there was nothing', () => {
    expect(oldCredentialWords({ ...oauth, actsAs: null }, 'service_account', person)).toBeNull();
    expect(oldCredentialWords(oauth, 'service_account', person)).toBe(
      'Once this works, Consola forgets Dana Sprocket’s sign-in.',
    );
    expect(oldCredentialWords(oauth, 'person', () => null)).toBe(
      'Once your sign-in works, Consola forgets the sign-in it has.',
    );
    expect(oldCredentialWords(key, 'person', person)).toBe(
      'Once your sign-in works, Consola forgets its old key.',
    );
    expect(oldCredentialWords({ ...key, ...account }, 'service_account', person)).toBe(
      'Once this works, Consola forgets its old client ID and secret.',
    );
  });

  it('says beside Save it anyway that what it used goes now, whether or not the new one works', () => {
    expect(saveAnywayWords(oauth, 'api_key', person)).toBe(
      'Consola forgets Dana Sprocket’s sign-in now, and agents can’t use this until the key works.',
    );
    expect(saveAnywayWords(oauth, 'client_credentials', () => undefined)).toBe(
      'Consola forgets the sign-in it has now, and agents can’t use this until the service account works.',
    );
    expect(saveAnywayWords(key, 'api_key', person)).toBe(
      'Consola forgets its old key now, and agents can’t use this until the key works.',
    );
    expect(saveAnywayWords({ ...key, ...account }, 'api_key', person)).toBe(
      'Consola forgets its old client ID and secret now, and agents can’t use this until the key works.',
    );
    expect(saveAnywayWords({ ...oauth, actsAs: null }, 'api_key', person)).toBe(
      'Agents can’t use this until the key works.',
    );
  });
});

describe('who it still acts as, once a sign-in replaced nothing', () => {
  const person = () => 'Dana Sprocket';
  const key = {
    auth: 'api_key',
    actsAs: null,
    serviceAccount: null,
    health: 'ok',
    reconnectReason: null,
  } as const;
  const serviceAccount = { clientId: 'a', tokenHost: 'auth.sprocket.example', scope: null };
  const account = { ...key, auth: 'client_credentials', serviceAccount } as const;
  const oauth = { ...key, auth: 'oauth', actsAs: 'p-1' } as const;

  it('is said by what it holds', () => {
    expect(stillActsWords(key, person, 'p-2')).toBe(
      'Nothing changed: agents still act as whoever its key belongs to.',
    );
    expect(stillActsWords(account, person, 'p-2')).toBe(
      'Nothing changed: agents still act as the service account.',
    );
    expect(stillActsWords(oauth, person, 'p-2')).toBe(
      'Nothing changed: agents still act as Dana Sprocket.',
    );
    expect(stillActsWords(oauth, person, 'p-1')).toBe('Nothing changed: agents still act as you.');
    expect(stillActsWords(oauth, () => undefined, 'p-2')).toBe(
      'Nothing changed: agents still act as the person who signed in.',
    );
  });

  it('is never said of one that does not work: it says what it still needs', () => {
    const needs = { health: 'needs_reconnect' } as const;
    expect(stillActsWords({ ...key, ...needs }, person, 'p-2')).toBe(
      'Nothing changed: it still needs a key that works.',
    );
    expect(stillActsWords({ ...account, ...needs }, person, 'p-2')).toBe(
      'Nothing changed: it still needs a client ID and secret that work.',
    );
    expect(stillActsWords({ ...oauth, ...needs }, person, 'p-2')).toBe(
      'Nothing changed: it still needs a sign-in that works.',
    );
  });

  it('says a sign-in its server refused, and one that could not be tried, each with what to do', () => {
    const still = stillActsWords(account, person, 'p-2');
    expect(signInResultTitle('server_refused', account)).toBe(
      'You signed in, but the server refused it',
    );
    expect(signInResultWords('server_refused', account, still)).toBe(
      'Nothing changed: agents still act as the service account. The server’s admin may have to allow Consola, or give your account access, before you can use it here.',
    );
    expect(mayTryAgain('server_refused')).toBe(false);
    expect(signInResultTitle('server_unchecked', account)).toBe(
      'You signed in, but Consola couldn’t try it',
    );
    expect(signInResultWords('server_unchecked', account, still)).toBe(
      'Consola couldn’t read the server’s tools as you. Nothing changed: agents still act as the service account. Try again in a moment.',
    );
    expect(mayTryAgain('server_unchecked')).toBe(true);
  });
});

describe('who it acts as now', () => {
  const person = () => 'Dana Sprocket';
  const bearer = {
    header: 'authorization',
    scheme: 'bearer',
    serviceAccount: null,
    reconnectReason: null,
  } as const;
  const oauth = { ...bearer, auth: 'oauth', actsAs: 'p-1' } as const;

  it('names the person, and how', () => {
    expect(actsAsIdentity(oauth, person)).toEqual({
      kind: 'person',
      name: 'Dana Sprocket',
      how: 'Their own sign-in',
    });
    expect(actsAsIdentity(oauth, () => null).name).toBe('Someone no longer in this workspace');
    expect(actsAsIdentity(oauth, () => undefined).name).toBe('The person who signed in');
  });

  it('never says a key is a service account’s', () => {
    const key = actsAsIdentity({ ...bearer, auth: 'api_key', actsAs: null }, person);
    expect(key).toEqual({
      kind: 'key',
      name: 'Whoever its key belongs to',
      how: 'API key, as a Bearer token',
    });
    expect(`${key.name} ${key.how}`).not.toMatch(/service account/i);
  });

  it('says a client ID and secret is a service account’s, and where the secret goes', () => {
    expect(actsAsIdentity({ ...bearer, actsAs: null, ...account }, person)).toEqual({
      kind: 'service_account',
      name: 'A service account',
      how: 'Its secret goes only to auth.atlassian.com',
    });
  });

  it('says no one, before anyone signed in and once its address forgot who it was', () => {
    expect(actsAsIdentity({ ...oauth, actsAs: null }, person)).toMatchObject({
      kind: 'no-one',
      name: 'No one yet',
    });
    expect(
      actsAsIdentity({ ...oauth, actsAs: null, reconnectReason: 'person_left' }, person),
    ).toMatchObject({ name: 'No one now', how: 'The person it acted as left the workspace.' });
    expect(
      actsAsIdentity({ ...bearer, auth: 'client_credentials', actsAs: null }, person),
    ).toMatchObject({
      kind: 'no-one',
      name: 'No one now',
      // Its address changed, or who saved its credentials was no longer an admin: the page cannot tell.
      how: 'Consola no longer holds who it acted as.',
    });
  });

  it('is said once it changed, and never claims more than is known', () => {
    expect(actsNowWords('client_credentials')).toBe('Agents now act as the service account.');
    expect(actsNowWords('api_key')).toBe('Agents now act as whoever the key belongs to.');
    expect(actsNowWords('oauth')).toBe('Agents now act as you.');
  });
});

describe('how a service account’s connection stands', () => {
  const base = { actsAs: null, reconnectReason: null, ...account } as const;

  it('says its credentials were refused, and never to sign in again', () => {
    const refused = {
      ...base,
      health: 'needs_reconnect',
      reconnectReason: 'credentials_refused',
    } as const;
    expect(connectionHealthLabel(refused)).toBe('Credentials refused');
    expect(needOf(refused)).toBe('credentials');
    expect(needLabel('credentials', refused)).toBe('Enter credentials');
    for (const place of ['servers', 'servers-no-relay', 'member', 'factory'] as const) {
      const words = connectionHealthWords(refused, place);
      expect(words).toMatch(/refused its client ID and secret/);
      expect(words).not.toMatch(/[Ss]ign in again|\bkey\b/);
    }
    expect(needWhy('credentials', refused)).toMatch(/refused its client ID and secret/);
    expect(connectionHealthWords(refused, 'servers')).toContain('Press Enter credentials.');
    expect(connectionHealthWords(refused, 'member')).toContain('Ask an owner or admin');
  });

  it('says which of the two did not answer, the server or where its secret goes', () => {
    const silent = { ...base, health: 'unreachable' } as const;
    expect(connectionHealthWords(silent, 'servers')).toMatch(/^The server did not answer\./);
    const token = { ...silent, reconnectReason: 'token_unreachable' } as const;
    const words = connectionHealthWords(token, 'servers');
    expect(words).toMatch(/^auth\.atlassian\.com, where its secret goes, did not answer/);
    expect(words).toMatch(/Press Check/);
    expect(connectionHealthWords(token, 'member')).toContain('Ask an owner or admin');
    expect(checkUnansweredWords(base)).toMatch(/^auth\.atlassian\.com didn’t answer, so/);
  });

  it('asks for its credentials once its address changed', () => {
    const moved = { ...base, serviceAccount: null, health: 'needs_reconnect' } as const;
    expect(connectionHealthLabel(moved)).toBe('Credentials needed');
    expect(needOf(moved)).toBe('credentials');
  });

  it('is connected when it works, and speaks of no key when it does not', () => {
    expect(connectionHealthLabel({ ...base, health: 'ok' })).toBe('Connected');
    expect(needOf({ ...base, health: 'ok' })).toBeNull();
    for (const health of ['refused', 'needs_reconnect', 'unreachable', 'unchecked'] as const) {
      expect(connectionHealthWords({ ...base, health }, 'servers')).not.toMatch(/\bkey\b/);
    }
  });

  it('is set up, where nobody signed in yet or who did left, and signed in again after', () => {
    const none = { ...base, auth: 'oauth', serviceAccount: null, health: 'unchecked' } as const;
    expect(needLabel('sign-in', none)).toBe('Set up');
    const left = { ...none, health: 'needs_reconnect', reconnectReason: 'person_left' } as const;
    expect(needLabel('sign-in', left)).toBe('Set up');
    expect(needLabel('sign-in', { ...left, actsAs: 'p-1', reconnectReason: null })).toBe(
      'Sign in again',
    );
  });
});

describe('a change that came to nothing', () => {
  const at = { url: 'https://mcp.atlassian.com/v2/mcp', tokenHost: 'auth.atlassian.com' };

  const words = (reason: (typeof CHECK_FAILURES)[number], method: ServiceMethod) =>
    credentialsWords({ kind: 'check-failed', reason }, { ...at, method });

  it('says which side refused, by host', () => {
    expect(words('credentials_refused', 'client_credentials')).toMatch(
      /^auth\.atlassian\.com refused/,
    );
    expect(words('token_unreachable', 'client_credentials')).toMatch(
      /^auth\.atlassian\.com didn’t/,
    );
    expect(words('unauthorized', 'api_key')).toMatch(/^mcp\.atlassian\.com refused this key/);
    expect(words('unauthorized', 'client_credentials')).toMatch(/refused this service account/);
    for (const reason of CHECK_FAILURES) {
      for (const method of ['api_key', 'client_credentials'] as const) {
        expect(words(reason, method)).toMatch(/\.$/);
        expect(words(reason, method)).not.toContain('_');
      }
    }
  });
  it('says a secret was not sent where the server moved', () => {
    const method = 'client_credentials';
    expect(credentialsWords({ kind: 'token-host-moved' }, { ...at, method })).toMatch(
      /wasn’t sent/,
    );
    expect(credentialsWords({ kind: 'other-site' }, { ...at, method })).toMatch(/wasn’t sent/);
    expect(credentialsWords({ kind: 'too-many' }, { ...at, method })).toMatch(/Wait a few minutes/);
    expect(credentialsWords({ kind: 'address-changed' }, { ...at, method })).toMatch(
      /nothing was sent/,
    );
  });

  it('may be kept all the same only where it was tried, or could not be', () => {
    expect(maySaveAnyway({ kind: 'check-failed' }, 'client_credentials')).toBe(true);
    expect(maySaveAnyway({ kind: 'relay-unavailable' }, 'api_key')).toBe(true);
    // Where a secret goes is the relay's to find out.
    expect(maySaveAnyway({ kind: 'relay-unavailable' }, 'client_credentials')).toBe(false);
    for (const kind of ['token-host-moved', 'address-changed', 'not-allowed', 'unavailable']) {
      expect(maySaveAnyway({ kind }, 'api_key')).toBe(false);
    }
  });

  it('warns where a secret would go to another site', () => {
    expect(otherTokenSiteWarning(at.url, { tokenHost: at.tokenHost, sameSite: true })).toBeNull();
    const words = otherTokenSiteWarning(at.url, {
      tokenHost: 'login.sprocket.example',
      sameSite: false,
    });
    expect(trustWords(at.url, 'login.sprocket.example')).toBe(
      'I trust mcp.atlassian.com: it will get access to what this account can reach at login.sprocket.example’s service.',
    );
    expect(words).toContain('login.sprocket.example');
    expect(words).toContain('mcp.atlassian.com');
  });
});

describe('the main button', () => {
  const at = 'https://mcp.atlassian.com/v2/mcp';

  it('says what pressing it does', () => {
    expect(submitWords({ actAs: null, method: 'api_key', url: at, adding: true })).toBe('Connect');
    expect(submitWords({ actAs: 'person', method: 'api_key', url: at, adding: true })).toBe(
      'Sign in with Atlassian',
    );
    expect(
      submitWords({ actAs: 'service_account', method: 'api_key', url: at, adding: true }),
    ).toBe('Connect');
    expect(
      submitWords({
        actAs: 'service_account',
        method: 'client_credentials',
        url: at,
        adding: false,
      }),
    ).toBe('Use this service account');
    expect(
      submitWords({ actAs: 'service_account', method: 'api_key', url: at, adding: false }),
    ).toBe('Use this key');
  });
});
