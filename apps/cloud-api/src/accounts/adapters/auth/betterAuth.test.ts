import { describe, expect, it } from 'vitest';
import { signInMethodOf, whoIsAskingOf } from './betterAuth.js';
import type { CloudAuth } from './betterAuth.js';

/** Better Auth as far as reading a session goes: what `getSession` answers for any request. */
function authAnswering(answer: unknown): CloudAuth {
  // Only `api.getSession` is read, so the stand-in holds nothing else.
  return { api: { getSession: async () => answer } } as unknown as CloudAuth;
}

const user = {
  id: 'dana',
  name: 'Dana Ortiz',
  email: 'dana@acme.test',
  image: 'https://avatars.acme.test/dana.png',
};

describe('whoIsAskingOf', () => {
  it("is the session's person by id, the session's own id, and its active workspace", async () => {
    const whoIsAsking = whoIsAskingOf(
      authAnswering({ user, session: { id: 's-1', activeOrganizationId: 'acme' } }),
      null,
    );
    expect(await whoIsAsking(new Headers())).toEqual({
      personId: 'dana',
      sessionId: 's-1',
      activeWorkspaceId: 'acme',
    });
  });

  it('has no active workspace when the session names none', async () => {
    for (const activeOrganizationId of [null, undefined]) {
      const whoIsAsking = whoIsAskingOf(
        authAnswering({ user, session: { id: 's-1', activeOrganizationId } }),
        null,
      );
      expect(await whoIsAsking(new Headers())).toEqual({
        personId: 'dana',
        sessionId: 's-1',
        activeWorkspaceId: null,
      });
    }
  });

  it('is null with no session', async () => {
    expect(await whoIsAskingOf(authAnswering(null), null)(new Headers())).toBeNull();
  });

  it("is null once the session's domain may no longer sign in", async () => {
    const answer = authAnswering({ user, session: { id: 's-1', activeOrganizationId: 'acme' } });
    expect(await whoIsAskingOf(answer, ['sprocket.test'])(new Headers())).toBeNull();
    expect(await whoIsAskingOf(answer, ['acme.test'])(new Headers())).toMatchObject({
      personId: 'dana',
    });
  });
});

describe('signInMethodOf', () => {
  it('is the provider of a callback, by its parameter or its path', () => {
    expect(signInMethodOf({ path: '/callback/:id', params: { id: 'google' } })).toBe('google');
    expect(signInMethodOf({ path: '/callback/:id', params: { id: 'github' } })).toBe('github');
    expect(signInMethodOf({ path: '/callback/github', params: {} })).toBe('github');
  });

  it('is email for a sign-in with an emailed code', () => {
    expect(signInMethodOf({ path: '/sign-in/email-otp', params: {} })).toBe('email');
  });

  it('is null for any other request, or a provider the page does not offer', () => {
    for (const path of ['/sign-in/social', '/get-session', '/sign-in/email', '/callback/apple']) {
      expect([path, signInMethodOf({ path, params: {} })]).toEqual([path, null]);
    }
  });
});
