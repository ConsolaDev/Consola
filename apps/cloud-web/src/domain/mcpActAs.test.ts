import { describe, expect, it } from 'vitest';
import {
  actAsNow,
  actAsOf,
  keysGiven,
  methodNow,
  methodsOf,
  NO_SECRETS,
  secretProblems,
} from './mcpActAs';
import type { Way, Ways } from './mcpActAs';

const yes: Way = { kind: 'yes' };
const asking: Way = { kind: 'asking' };
const no: Way = { kind: 'no' };
const ways = (signIn: Way, clientSecret: Way): Ways => ({ signIn, clientSecret });

describe('who agents act as, from what the server takes', () => {
  it('chooses nothing while both can be used', () => {
    expect(actAsNow(null, ways(yes, yes))).toBeNull();
    expect(actAsNow(null, ways(yes, no))).toBeNull();
  });

  it('chooses the service account where the server offers no sign-in', () => {
    expect(actAsNow(null, ways(no, no))).toBe('service_account');
    expect(actAsNow(null, ways(no, yes))).toBe('service_account');
  });

  it('chooses nothing while the server is asked, and keeps a service account chosen meanwhile', () => {
    expect(actAsNow(null, ways(asking, asking))).toBeNull();
    expect(actAsNow('service_account', ways(asking, asking))).toBe('service_account');
  });

  it('keeps what the person chose while it can be used', () => {
    expect(actAsNow('person', ways(yes, no))).toBe('person');
    expect(actAsNow('service_account', ways(yes, yes))).toBe('service_account');
  });

  it('never leaves a person chosen where they cannot sign in', () => {
    expect(actAsNow('person', ways(no, yes))).toBe('service_account');
    expect(actAsNow('person', ways(asking, asking))).toBeNull();
  });

  it('is told from how a connection proves who it is', () => {
    expect(actAsOf('oauth')).toBe('person');
    expect(actAsOf('api_key')).toBe('service_account');
    expect(actAsOf('client_credentials')).toBe('service_account');
  });
});

describe('how a service account proves who it is', () => {
  it('offers the key first, unless the service recommends the client ID and secret', () => {
    expect(methodsOf(null)).toEqual(['api_key', 'client_credentials']);
    expect(methodsOf('api_key')).toEqual(['api_key', 'client_credentials']);
    expect(methodsOf('client_credentials')).toEqual(['client_credentials', 'api_key']);
  });

  it('starts on what the service recommends, where the server takes it', () => {
    expect(methodNow(null, ways(yes, yes), 'client_credentials')).toBe('client_credentials');
    expect(methodNow(null, ways(yes, yes), null)).toBe('api_key');
  });

  it('is a key, which can always be tried, where the server takes no client ID and secret', () => {
    expect(methodNow(null, ways(yes, no), 'client_credentials')).toBe('api_key');
    expect(methodNow('client_credentials', ways(yes, no), null)).toBe('api_key');
    expect(methodNow('client_credentials', ways(asking, asking), null)).toBe('api_key');
  });

  it('keeps what the person chose', () => {
    expect(methodNow('api_key', ways(yes, yes), 'client_credentials')).toBe('api_key');
    expect(methodNow('client_credentials', ways(no, yes), null)).toBe('client_credentials');
  });
});

const none = NO_SECRETS;

describe('what is wrong with what was typed', () => {
  it('names each thing that is missing', () => {
    expect(secretProblems('api_key', none)).toEqual({ apiKey: 'Enter the API key.' });
    expect(secretProblems('client_credentials', none)).toEqual({
      clientId: 'Enter the client ID.',
      clientSecret: 'Enter the client secret.',
    });
  });

  it('takes a key, or an ID and a secret, and looks only at those of its own way', () => {
    expect(secretProblems('api_key', { ...none, apiKey: 'sprocket-key' })).toEqual({});
    expect(
      secretProblems('client_credentials', { ...none, clientId: 'id-1', clientSecret: 's' }),
    ).toEqual({});
  });

  it('refuses a line break and a character no request can carry, in words', () => {
    expect(secretProblems('api_key', { ...none, apiKey: 'a\nb' }).apiKey).toMatch(/one line/);
    expect(secretProblems('api_key', { ...none, apiKey: 'a​b' }).apiKey).toMatch(/pasted/);
    const both = { ...none, clientId: 'id ', clientSecret: 'a\r\nb' };
    const problems = secretProblems('client_credentials', both);
    expect(problems.clientId).toMatch(/pasted/);
    expect(problems.clientSecret).toMatch(/pasted/);
  });

  it('refuses one too long', () => {
    const long = 'x'.repeat(4097);
    expect(secretProblems('api_key', { ...none, apiKey: long }).apiKey).toMatch(/4096/);
    const { clientId } = secretProblems('client_credentials', {
      ...none,
      clientId: 'x'.repeat(513),
      clientSecret: 's',
    });
    expect(clientId).toMatch(/512/);
  });

  it('refuses a space pasted with a client ID or secret, which a key may hold', () => {
    const spaced = { ...none, clientId: 'id ', clientSecret: ' s' };
    expect(Object.keys(secretProblems('client_credentials', spaced))).toEqual([
      'clientId',
      'clientSecret',
    ]);
    expect(secretProblems('api_key', { ...none, apiKey: 'a b' })).toEqual({});
  });

  it('takes scopes as words, or none', () => {
    const typed = { ...none, clientId: 'id', clientSecret: 's' };
    for (const scope of ['', 'read:me', 'read:me read:account']) {
      expect(secretProblems('client_credentials', { ...typed, scope })).toEqual({});
    }
    for (const scope of ['read:me  read', ' read', 'read"me']) {
      expect(secretProblems('client_credentials', { ...typed, scope }).scope).toMatch(/one space/);
    }
  });
});

describe('whether anything secret was typed', () => {
  it('counts what its own way sends', () => {
    expect(keysGiven(none)).toBe(false);
    expect(keysGiven({ ...none, clientId: 'id' })).toBe(true);
    expect(keysGiven({ ...none, apiKey: 'k' })).toBe(true);
  });
});
