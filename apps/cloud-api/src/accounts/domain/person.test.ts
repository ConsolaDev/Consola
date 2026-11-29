import { describe, expect, it } from 'vitest';
import { ACCOUNT_NAME_MAX, nameForNewAccount, personAsking } from './person.js';

describe('personAsking', () => {
  const dana = { id: 'dana', name: 'Dana Ortiz', email: 'dana@acme.test', image: null };

  it('is the person by id, in their session, with the workspace it has active', () => {
    expect(personAsking({ sessionId: 's-1', person: dana, activeWorkspaceId: 'acme' })).toEqual({
      personId: 'dana',
      sessionId: 's-1',
      activeWorkspaceId: 'acme',
    });
    expect(personAsking({ sessionId: 's-1', person: dana, activeWorkspaceId: null })).toEqual({
      personId: 'dana',
      sessionId: 's-1',
      activeWorkspaceId: null,
    });
  });

  it('carries nothing else of the account: no name, no email', () => {
    const asking = personAsking({ sessionId: 's-1', person: dana, activeWorkspaceId: 'acme' });
    expect(Object.keys(asking ?? {}).sort()).toEqual([
      'activeWorkspaceId',
      'personId',
      'sessionId',
    ]);
  });

  it('is null with no session', () => {
    expect(personAsking(null)).toBeNull();
  });
});

describe('nameForNewAccount', () => {
  it('is the name the sign-in gave, its spaces collapsed', () => {
    expect(nameForNewAccount({ name: 'Dana Ortiz', email: 'dana@acme.test' })).toBe('Dana Ortiz');
    expect(nameForNewAccount({ name: '  Dana \t  Ortiz ', email: 'dana@acme.test' })).toBe(
      'Dana Ortiz',
    );
  });

  it('drops control characters', () => {
    expect(nameForNewAccount({ name: 'Dana\u0007\nOrtiz', email: 'dana@acme.test' })).toBe(
      'Dana Ortiz',
    );
  });

  it('is the address before the @ when the sign-in gave none', () => {
    for (const name of [undefined, null, '', '   ', '\u0007']) {
      expect(nameForNewAccount({ name, email: 'dana.ortiz@acme.test' })).toBe('dana.ortiz');
    }
  });

  it('is cut to ACCOUNT_NAME_MAX characters, whole characters only', () => {
    const long = 'é'.repeat(ACCOUNT_NAME_MAX + 10);
    expect(Array.from(nameForNewAccount({ name: long, email: 'dana@acme.test' }))).toHaveLength(
      ACCOUNT_NAME_MAX,
    );
  });
});
