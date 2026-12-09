import { describe, expect, it } from 'vitest';
import { currentSessionOf, signInMethodOf, whoIsAskingOf } from './betterAuth.js';
import type { CloudAuth } from './betterAuth.js';

/**
 * Better Auth as far as reading a session goes: what `getSession` answers for any request, and the
 * `Set-Cookie` lines it answers with (`returnHeaders`).
 */
function authAnswering(answer: unknown, setCookies: string[] = []): CloudAuth {
  const headers = new Headers();
  for (const line of setCookies) headers.append('set-cookie', line);
  // Only `api.getSession` is read, so the stand-in holds nothing else.
  return {
    api: { getSession: async () => ({ headers, response: answer }) },
  } as unknown as CloudAuth;
}

/** Where a test that reads no cookie sends the ones a read renews. */
const noCookies = () => {};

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
    );
    expect(await whoIsAsking(new Headers(), noCookies)).toEqual({
      personId: 'dana',
      sessionId: 's-1',
      activeWorkspaceId: 'acme',
    });
  });

  it('has no active workspace when the session names none', async () => {
    for (const activeOrganizationId of [null, undefined]) {
      const whoIsAsking = whoIsAskingOf(
        authAnswering({ user, session: { id: 's-1', activeOrganizationId } }),
      );
      expect(await whoIsAsking(new Headers(), noCookies)).toEqual({
        personId: 'dana',
        sessionId: 's-1',
        activeWorkspaceId: null,
      });
    }
  });

  it('is null with no session', async () => {
    expect(await whoIsAskingOf(authAnswering(null))(new Headers(), noCookies)).toBeNull();
  });
});

describe('currentSessionOf', () => {
  const session = { id: 's-1', activeOrganizationId: 'acme' };
  const renewed = 'better-auth.session_token=t.s; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax';

  it('hands on each cookie Better Auth renews while it reads the session', async () => {
    const set: string[] = [];
    const read = currentSessionOf(authAnswering({ user, session }, [renewed]));
    expect((await read(new Headers(), (line) => set.push(line)))?.sessionId).toBe('s-1');
    expect(set).toEqual([renewed]);
  });

  it('hands on none without a session, not even the clearing of a dead one', async () => {
    const set: string[] = [];
    const cleared = 'better-auth.session_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax';
    const read = currentSessionOf(authAnswering(null, [cleared]));
    expect(await read(new Headers(), (line) => set.push(line))).toBeNull();
    expect(set).toEqual([]);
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
