import { createHash, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { organization } from 'better-auth/plugins';
import type { TestHelpers } from 'better-auth/plugins';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closedPaths, PROVIDER_TOKEN_PATHS } from './accounts/adapters/auth/betterAuth.js';
import { schema } from './accounts/adapters/persistence/schema.js';
import { WORKSPACE_HEADER } from './shared/workspaceHeader.js';
import { slackPersonLinks } from './company/adapters/persistence/slackTables.js';
import {
  cloudSessions,
  invitationTeams,
  teamMembers,
  teams,
} from './company/adapters/persistence/tables.js';
import { ROUTES } from './compose.js';
import { membershipChanges, workspaceOpening } from './persistence/database.js';
import { recordingMailer, startApi } from './testing/harness.js';
import type { Harness, RecordingMailer } from './testing/harness.js';

// Accounts' routes and the front door, on the app as `main.ts` composes it (`startApi`, through
// `composeApi`): signing in with Google (its token endpoint stubbed), who is signed in, their
// workspaces, a workspace's icon and members, and what stands in front of every route. GitHub's
// routes are `gitHubApp.test.ts`'s, and the company part's `companyApp.test.ts`'s.

let harness: Harness;
let test: TestHelpers;
let closed: boolean;
// Better Auth keeps rate-limit counts per client address and path, so each test signs in from
// an address of its own (TEST-NET-3, never routed).
let clients = 0;
let clientIp: string;

/**
 * The app on a fresh database, with `environment` over the harness's stand-in configuration and
 * `mailer` as its invitations' mailer (none unless given).
 */
async function start(environment?: Record<string, string>, mailer?: RecordingMailer) {
  harness = await startApi({ environment, mailer: mailer ?? null });
  closed = false;
  // The plugin is passed in at runtime, so the type of `$context` does not know about it.
  test = ((await harness.auth.$context) as unknown as { test: TestHelpers }).test;
}

/** Closes the database once, whether a test closed it already or not. */
async function closeDatabase() {
  if (closed) return;
  closed = true;
  await harness.close();
}

/** The app again, on a new database, configured with `environment`, with `mailer` if given. */
async function restart(environment: Record<string, string>, mailer?: RecordingMailer) {
  await closeDatabase();
  await start(environment, mailer);
}

beforeEach(async () => {
  clients += 1;
  clientIp = `203.0.113.${clients}`;
  await start();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await closeDatabase();
});

const webOrigin = () => harness.config.publicUrl;
const db = () => harness.db.accounts;

/** A person signed in: their id, and the headers their browser sends (the session cookie). */
async function signIn(email: string, name: string) {
  const person = await harness.signIn(email, name);
  return { personId: person.personId, headers: new Headers({ cookie: person.cookie }) };
}

/** Another session for a person who is signed in already, as signing in again makes. */
async function signInAgain(personId: string) {
  return (await test.login({ userId: personId })).headers;
}

/** A request the web app's proxy forwards: from the web origin, with the client's address. */
function fromBrowser(headers?: HeadersInit): Headers {
  const forwarded = new Headers(headers);
  forwarded.set('origin', webOrigin());
  forwarded.set('content-type', 'application/json');
  forwarded.set('x-forwarded-for', clientIp);
  return forwarded;
}

function startGoogleSignIn() {
  return harness.app.request('/api/auth/sign-in/social', {
    method: 'POST',
    headers: fromBrowser(),
    body: JSON.stringify({ provider: 'google', callbackURL: '/', errorCallbackURL: '/' }),
  });
}

/**
 * Google's token endpoint, answering with an id token for `claims`. It is unsigned: Better Auth
 * only decodes the id token it gets back from the token endpoint.
 */
function stubGoogleToken(claims: Record<string, unknown>) {
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
  const idToken = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
    iss: 'https://accounts.google.com',
    aud: harness.config.google.clientId,
    ...claims,
  })}.`;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith('https://oauth2.googleapis.com/token')) {
      throw new Error(`The test made an unexpected request to ${url}`);
    }
    return Response.json({
      access_token: 'sprocket-access-token',
      refresh_token: 'sprocket-refresh-token',
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'openid email profile',
      id_token: idToken,
    });
  });
  return idToken;
}

type GoogleSignIn = { state: string; cookie: string };

/** Starts Google sign-in the way the web app does, keeping what the browser brings back. */
async function beginGoogleSignIn(): Promise<GoogleSignIn> {
  const started = await startGoogleSignIn();
  const { url } = (await started.json()) as { url: string };
  return {
    state: new URL(url).searchParams.get('state') ?? '',
    cookie: started.headers
      .getSetCookie()
      .map((setCookie) => setCookie.split(';')[0])
      .join('; '),
  };
}

/** Google sending the browser back to the callback: where the browser is sent next. */
async function returnFromGoogle(signIn: GoogleSignIn) {
  const response = await harness.app.request(
    `/api/auth/callback/google?code=sprocket-code&state=${encodeURIComponent(signIn.state)}`,
    { headers: { cookie: signIn.cookie, 'x-forwarded-for': clientIp } },
  );
  const location = response.headers.get('location');
  return {
    status: response.status,
    location: location ? new URL(location, webOrigin()) : null,
    setCookies: response.headers.getSetCookie(),
  };
}

/** Better Auth logs each state it cannot read; the tests that send one expect that line. */
function expectStateLogged() {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  return () =>
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining('Failed to parse state'),
      expect.anything(),
    );
}

/** Every line logged from now on, as one text, with each argument printed in full. */
function logged() {
  const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
  // What the app logs from now on, and all a harness started after this logs.
  const from = harness;
  const fresh = harness.logged.since();
  const appLogged = () => fresh.text() + (harness === from ? '' : harness.logged.text());
  return () =>
    [
      appLogged(),
      ...spies
        .flatMap((spy) => spy.mock.calls)
        .map((args) => args.map((arg) => inspect(arg, { depth: 10 })).join(' ')),
    ].join('\n');
}

type ContractResponse = {
  content: { 'application/json': { schema: { safeParse(value: unknown): { error?: unknown } } } };
};

/**
 * A route's answer, checked against the contract: its status must be one the route declares,
 * and its body must match that status's schema, with no field the contract does not name.
 */
async function answerOf(method: string, path: string, response: Response) {
  const body: unknown = await response.json();
  const route = ROUTES.find((r) => r.method === method.toLowerCase() && r.path === path);
  expect(route, `${method} ${path} is in the contract`).toBeDefined();
  const responses = (route?.responses ?? {}) as Record<number, ContractResponse | undefined>;
  const declared = responses[response.status];
  expect(declared, `${method} ${path} declares ${response.status}`).toBeDefined();
  const parsed = declared?.content['application/json'].schema.safeParse(body);
  expect(
    parsed?.error,
    `${method} ${path} ${response.status} matches the contract`,
  ).toBeUndefined();
  // `any`: the tests read bodies by their fields.
  return { status: response.status, body: body as any };
}

async function get(path: string, headers?: Headers) {
  return answerOf('GET', path, await harness.app.request(path, { headers }));
}

/** A change the web app sends: a JSON body, from the web origin, as `headers`' session. */
async function send(method: 'POST' | 'PUT', path: string, body: unknown, headers?: Headers) {
  const response = await harness.app.request(path, {
    method,
    headers: fromBrowser(headers),
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return answerOf(method, path, response);
}

const acme = { name: 'Acme', slug: 'acme' };

/** `headers` as a page sends them: naming the workspace it shows (`WORKSPACE_HEADER`). */
function shows(headers: Headers, workspaceId: string): Headers {
  const page = new Headers(headers);
  page.set(WORKSPACE_HEADER, workspaceId);
  return page;
}

/** Makes a workspace as `headers`' session, failing the test unless it is made. */
async function makeWorkspace(headers: Headers, request: Record<string, unknown> = acme) {
  const made = await send('POST', '/api/workspaces', request, headers);
  expect(made.status).toBe(201);
  return made.body as { id: string; name: string; slug: string; region: string; role: string };
}

/** The workspace rows as stored, for checks that a route changed nothing. */
function storedWorkspaces() {
  return db()
    .select({
      id: schema.organization.id,
      name: schema.organization.name,
      slug: schema.organization.slug,
      region: schema.organization.region,
    })
    .from(schema.organization);
}

/** Puts `personId` in the workspace with `role`, straight into `member`, as no route does yet. */
async function addMember(workspaceId: string, personId: string, role: string) {
  await db()
    .insert(schema.member)
    .values({
      id: `m-${workspaceId}-${personId}`,
      organizationId: workspaceId,
      userId: personId,
      role,
      // A second after now, so the list's join order puts them after the owner.
      createdAt: new Date(Date.now() + 1000),
    });
}

describe('who is signed in', () => {
  it('GET /api/me is 401 signed out', async () => {
    expect(await get('/api/me')).toEqual({ status: 401, body: { error: 'signed_out' } });
  });

  it('someone who has made no workspace is signed in, in none', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    expect(await get('/api/me', dana.headers)).toEqual({
      status: 200,
      body: {
        user: { id: dana.personId, name: 'Dana Ortiz', email: 'dana@acme.test', image: null },
        workspace: null,
      },
    });
  });

  it('signing in joins no workspace', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    await makeWorkspace(dana.headers);
    await signIn('lee@sprocket.test', 'Lee Park');
    expect(await db().select().from(schema.member)).toEqual([
      expect.objectContaining({ userId: dana.personId, role: 'owner' }),
    ]);
  });

  it('a person no longer in their active workspace is in none', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    await makeWorkspace(dana.headers);
    await db().delete(schema.member).where(eq(schema.member.userId, dana.personId));
    expect((await get('/api/me', dana.headers)).body.workspace).toBeNull();
  });

  it('an unverified email cannot create an account', async () => {
    await expect(
      test.saveUser(test.createUser({ email: 'sam@sprocket.test', emailVerified: false })),
    ).rejects.toThrow('A verified email address is required.');
    expect(await db().select().from(schema.user)).toEqual([]);
  });

  it('a person whose email is no longer verified gets no session', async () => {
    const dana = await test.saveUser(
      test.createUser({ email: 'dana@sprocket.test', name: 'Dana Ortiz', emailVerified: true }),
    );
    await db().update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, dana.id));
    await expect(test.login({ userId: dana.id })).rejects.toThrow(
      'A verified email address is required.',
    );
    expect(await db().select().from(schema.session)).toEqual([]);
  });
});

describe('workspaces', () => {
  it('every workspace route is 401 signed out', async () => {
    expect(await get('/api/workspaces')).toEqual({ status: 401, body: { error: 'signed_out' } });
    expect(await send('POST', '/api/workspaces', acme)).toEqual({
      status: 401,
      body: { error: 'signed_out' },
    });
    expect(await send('PUT', '/api/me/workspace', { workspaceId: 'any' })).toEqual({
      status: 401,
      body: { error: 'signed_out' },
    });
    expect(await storedWorkspaces()).toEqual([]);
  });

  it("a person makes a workspace, owns it and is in it, in the deployment's region", async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const made = await send('POST', '/api/workspaces', acme, dana.headers);
    expect(made).toEqual({
      status: 201,
      body: {
        id: expect.any(String),
        name: 'Acme',
        slug: 'acme',
        // No REGION: the deployment's default.
        region: 'eu',
        role: 'owner',
        icon: null,
        canManage: true,
      },
    });
    expect((await get('/api/me', dana.headers)).body.workspace).toEqual(made.body);
    expect(await get('/api/workspaces', dana.headers)).toEqual({
      status: 200,
      body: { workspaces: [made.body] },
    });
  });

  it('every new workspace is made in REGION, whatever the request names', async () => {
    await restart({ REGION: 'us' });
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const made = await makeWorkspace(dana.headers, { ...acme, region: 'eu' });
    expect(made.region).toBe('us');
    expect(await storedWorkspaces()).toEqual([
      { id: made.id, name: 'Acme', slug: 'acme', region: 'us' },
    ]);
  });

  it('two people each make a workspace and see only their own', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const lee = await signIn('lee@sprocket.test', 'Lee Park');
    const danas = await makeWorkspace(dana.headers, acme);
    const lees = await makeWorkspace(lee.headers, { name: 'Sprocket', slug: 'sprocket' });

    expect((await get('/api/workspaces', dana.headers)).body).toEqual({ workspaces: [danas] });
    expect((await get('/api/workspaces', lee.headers)).body).toEqual({ workspaces: [lees] });
    expect((await get('/api/me', dana.headers)).body.workspace).toEqual(danas);
    expect((await get('/api/me', lee.headers)).body.workspace).toEqual(lees);
  });

  it('a slug that is taken is refused', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const lee = await signIn('lee@sprocket.test', 'Lee Park');
    await makeWorkspace(dana.headers, acme);

    expect(await send('POST', '/api/workspaces', acme, lee.headers)).toEqual({
      status: 409,
      body: { error: 'slug_taken' },
    });
    expect(await send('POST', '/api/workspaces', acme, dana.headers)).toEqual({
      status: 409,
      body: { error: 'slug_taken' },
    });
    expect(await storedWorkspaces()).toEqual([expect.objectContaining({ slug: 'acme' })]);
    expect((await get('/api/workspaces', lee.headers)).body).toEqual({ workspaces: [] });
    expect((await get('/api/me', lee.headers)).body.workspace).toBeNull();
  });

  it('a workspace the rules refuse is 400, naming every problem', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    expect(
      await send('POST', '/api/workspaces', { name: ' ', slug: 'Acme' }, dana.headers),
    ).toEqual({
      status: 400,
      body: { error: 'invalid_workspace', problems: ['name_missing', 'slug_invalid'] },
    });
    expect(
      await send('POST', '/api/workspaces', { name: 'A'.repeat(200), slug: 'acme' }, dana.headers),
    ).toEqual({ status: 400, body: { error: 'invalid_workspace', problems: ['name_too_long'] } });
    // JSON of the wrong shape is a workspace with every problem; a body that is not JSON at all
    // is refused before the rules see it, as on every route.
    for (const body of ['[]', 'null', '{}', { name: 7, slug: ['acme'] }]) {
      expect(await send('POST', '/api/workspaces', body, dana.headers)).toEqual({
        status: 400,
        body: { error: 'invalid_workspace', problems: ['name_missing', 'slug_invalid'] },
      });
    }
    expect(await send('POST', '/api/workspaces', 'not json', dana.headers)).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(await storedWorkspaces()).toEqual([]);
  });

  it('a person switches between their workspaces', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const first = await makeWorkspace(dana.headers, acme);
    const second = await makeWorkspace(dana.headers, { ...acme, slug: 'acme-labs' });
    expect((await get('/api/me', dana.headers)).body.workspace).toEqual(second);

    expect(await send('PUT', '/api/me/workspace', { workspaceId: first.id }, dana.headers)).toEqual(
      { status: 200, body: first },
    );
    expect((await get('/api/me', dana.headers)).body.workspace).toEqual(first);
  });

  it('a workspace the person is not in is 404, like one that is not there', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const lee = await signIn('lee@sprocket.test', 'Lee Park');
    const danas = await makeWorkspace(dana.headers);

    for (const workspaceId of [danas.id, 'not-a-workspace']) {
      expect(await send('PUT', '/api/me/workspace', { workspaceId }, lee.headers)).toEqual({
        status: 404,
        body: { error: 'workspace_not_found' },
      });
    }
    expect((await get('/api/me', lee.headers)).body.workspace).toBeNull();
  });

  it('switching needs a workspace id', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    for (const body of [{}, { workspaceId: 7 }, 'not json']) {
      expect(await send('PUT', '/api/me/workspace', body, dana.headers)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
  });

  it('a body must be sent as JSON', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    for (const contentType of ['text/plain;charset=UTF-8', null]) {
      const headers = fromBrowser(dana.headers);
      if (contentType === null) headers.delete('content-type');
      else headers.set('content-type', contentType);
      const response = await harness.app.request('/api/workspaces', {
        method: 'POST',
        headers,
        body: JSON.stringify(acme),
      });
      expect(await answerOf('POST', '/api/workspaces', response)).toEqual({
        status: 415,
        body: { error: 'unsupported_media_type' },
      });
    }
    expect(await storedWorkspaces()).toEqual([]);
  });

  it('signed out is 401 whatever the body', async () => {
    for (const body of ['not json', '{}', { workspaceId: 7 }]) {
      expect(await send('PUT', '/api/me/workspace', body)).toEqual({
        status: 401,
        body: { error: 'signed_out' },
      });
      expect(await send('POST', '/api/workspaces', body)).toEqual({
        status: 401,
        body: { error: 'signed_out' },
      });
    }
  });

  it('a new session opens the workspace the person last had active', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const acmeWorkspace = await makeWorkspace(dana.headers, acme);
    await makeWorkspace(dana.headers, { ...acme, slug: 'acme-labs' });
    await send('PUT', '/api/me/workspace', { workspaceId: acmeWorkspace.id }, dana.headers);

    const again = await signInAgain(dana.personId);
    expect((await get('/api/me', again)).body.workspace).toEqual(acmeWorkspace);
  });

  it('a change from anywhere but the web app is refused', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    for (const origin of ['http://localhost:3000', 'null', null]) {
      const headers = fromBrowser(dana.headers);
      if (origin === null) headers.delete('origin');
      else headers.set('origin', origin);
      const response = await harness.app.request('/api/workspaces', {
        method: 'POST',
        headers,
        body: JSON.stringify(acme),
      });
      expect(await answerOf('POST', '/api/workspaces', response)).toEqual({
        status: 403,
        body: { error: 'bad_origin' },
      });
    }
    expect(await storedWorkspaces()).toEqual([]);
  });
});

describe('a workspace is born whole', () => {
  it('POST /api/workspaces writes the workspace, its owner, its first team and their place in it', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const made = await makeWorkspace(dana.headers);

    expect(await storedWorkspaces()).toEqual([
      { id: made.id, name: 'Acme', slug: 'acme', region: 'eu' },
    ]);
    expect(await db().select().from(schema.member)).toEqual([
      expect.objectContaining({ organizationId: made.id, userId: dana.personId, role: 'owner' }),
    ]);
    // As the owner's page reads it: the first team, with the owner in it.
    const page = new Headers(dana.headers);
    page.set(WORKSPACE_HEADER, made.id);
    const teamsRead = await harness.app.request('/api/teams', { headers: page });
    expect(teamsRead.status).toBe(200);
    expect(await teamsRead.json()).toEqual({
      canManage: true,
      teams: [
        {
          id: expect.any(String),
          name: 'General',
          first: true,
          memberIds: [dana.personId],
          invitationIds: [],
        },
      ],
    });
    // And as stored: one team, one place, both of this workspace.
    const [team, ...otherTeams] = await harness.db.company.select().from(teams);
    expect(otherTeams).toEqual([]);
    expect(team).toMatchObject({ workspaceId: made.id, isFirst: true });
    expect(await harness.db.company.select().from(teamMembers)).toEqual([
      expect.objectContaining({
        workspaceId: made.id,
        teamId: team?.teamId,
        personId: dana.personId,
      }),
    ]);
  });

  it('a workspace whose opening fails leaves no row behind: no workspace, member or team', async () => {
    const log = logged();
    // The company part's opening, run as the composition runs it, and then failing: what it
    // wrote must go with the rest. The composition takes the ring's hooks as it builds the app,
    // so the app is built again once the hook is replaced.
    const opening = workspaceOpening.onCreated;
    if (!opening) throw new Error('The composition opens no workspace.');
    vi.spyOn(workspaceOpening as Required<typeof workspaceOpening>, 'onCreated').mockImplementation(
      async (tx, opened) => {
        await opening(tx, opened);
        throw new Error('The company part could not open the workspace.');
      },
    );
    await restart({});
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');

    const response = await harness.app.request('/api/workspaces', {
      method: 'POST',
      headers: fromBrowser(dana.headers),
      body: JSON.stringify(acme),
    });

    expect(response.status).toBe(500);
    expect(log()).toContain('The company part could not open the workspace.');
    expect(await storedWorkspaces()).toEqual([]);
    expect(await db().select().from(schema.member)).toEqual([]);
    expect(await harness.db.company.select().from(teams)).toEqual([]);
    expect(await harness.db.company.select().from(teamMembers)).toEqual([]);
    // The session names no workspace that is not there.
    expect((await get('/api/me', dana.headers)).body.workspace).toBeNull();

    // Once the opening works again, the same slug makes the workspace on the same database: the
    // failed opening left nothing behind to hold it. The app holds the spy, so the real opening
    // goes back behind it.
    vi.mocked(workspaceOpening.onCreated as NonNullable<typeof opening>).mockImplementation(
      opening,
    );
    expect((await makeWorkspace(dana.headers)).slug).toBe('acme');
  });
});

describe('GET /api/me/workspace/members', () => {
  const path = '/api/me/workspace/members';

  it('is 401 signed out', async () => {
    expect(await get(path)).toEqual({ status: 401, body: { error: 'signed_out' } });
  });

  it('is 409 with no workspace open', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    expect(await get(path, dana.headers)).toEqual({
      status: 409,
      body: { error: 'no_active_workspace' },
    });
  });

  it("lists the active workspace's members, with their ids and roles", async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const lee = await signIn('lee@acme.test', 'Lee Park');
    await addMember(workspace.id, lee.personId, 'member');

    const answer = await get(path, dana.headers);
    expect(answer.status).toBe(200);
    expect(answer.body.members).toMatchObject([
      {
        id: dana.personId,
        name: 'Dana Ortiz',
        email: 'dana@acme.test',
        image: null,
        role: 'owner',
      },
      { id: lee.personId, name: 'Lee Park', email: 'lee@acme.test', image: null, role: 'member' },
    ]);
  });

  it('tells an owner what they may do with each member', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const lee = await signIn('lee@acme.test', 'Lee Park');
    const sam = await signIn('sam@acme.test', 'Sam Roe');
    await addMember(workspace.id, lee.personId, 'admin');
    await addMember(workspace.id, sam.personId, 'member');

    const answer = await get(path, dana.headers);
    expect(answer.body.canInvite).toBe(true);
    expect(answer.body.inviteRoles).toEqual(['owner', 'admin', 'member']);
    expect(answer.body.members.map((m: { actions: unknown }) => m.actions)).toEqual([
      { roles: [], remove: false, leave: false },
      { roles: ['owner', 'admin', 'member'], remove: true, leave: false },
      { roles: ['owner', 'admin', 'member'], remove: true, leave: false },
    ]);
  });

  it('tells a member they may do nothing but leave', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const lee = await signIn('lee@acme.test', 'Lee Park');
    await addMember(workspace.id, lee.personId, 'member');
    await send('PUT', '/api/me/workspace', { workspaceId: workspace.id }, lee.headers);

    const answer = await get(path, lee.headers);
    expect(answer.status).toBe(200);
    expect(answer.body.canInvite).toBe(false);
    expect(answer.body.inviteRoles).toEqual([]);
    expect(answer.body.members.map((m: { actions: unknown }) => m.actions)).toEqual([
      { roles: [], remove: false, leave: false },
      { roles: [], remove: false, leave: true },
    ]);
  });

  it('lists no one for a session whose workspace the person has left', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    await db().delete(schema.member).where(eq(schema.member.organizationId, workspace.id));
    expect(await get(path, dana.headers)).toEqual({
      status: 403,
      body: { error: 'not_a_member' },
    });
  });
});

describe('changing a role, removing someone, leaving', () => {
  const MEMBER_PATH = '/api/me/workspace/members/{personId}';
  const LEAVE_PATH = '/api/me/workspace/leave';

  /** A change to one member, as a page that shows `workspaceId` sends it. */
  async function toMember(
    method: 'PATCH' | 'DELETE',
    personId: string,
    who: { headers: Headers },
    workspaceId: string,
    body?: unknown,
  ) {
    const init: RequestInit = { method, headers: fromBrowser(shows(who.headers, workspaceId)) };
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await harness.app.request(`/api/me/workspace/members/${personId}`, init);
    return answerOf(method, MEMBER_PATH, response);
  }

  const setRole = (personId: string, role: unknown, who: { headers: Headers }, ws: string) =>
    toMember('PATCH', personId, who, ws, { role });
  const remove = (personId: string, who: { headers: Headers }, ws: string) =>
    toMember('DELETE', personId, who, ws);

  async function leave(who: { headers: Headers }, workspaceId: string) {
    const response = await harness.app.request(LEAVE_PATH, {
      method: 'POST',
      headers: fromBrowser(shows(who.headers, workspaceId)),
    });
    return answerOf('POST', LEAVE_PATH, response);
  }

  /** Each member's role in the workspace, by person, as stored. */
  async function rolesIn(workspaceId: string) {
    const rows = await db()
      .select({ userId: schema.member.userId, role: schema.member.role })
      .from(schema.member)
      .where(eq(schema.member.organizationId, workspaceId));
    return Object.fromEntries(rows.map((row) => [row.userId, row.role]));
  }

  /** Puts `who` in the workspace with `role`, with it active in their session. */
  async function joins(
    workspaceId: string,
    who: { personId: string; headers: Headers },
    role: string,
  ) {
    await addMember(workspaceId, who.personId, role);
    const opened = await send('PUT', '/api/me/workspace', { workspaceId }, who.headers);
    expect(opened.status).toBe(200);
  }

  /** Dana's workspace, with Lee and Sam in it in the roles given, each with it active. */
  async function acmeWith(leeRole: string, samRole = 'member') {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const lee = await signIn('lee@acme.test', 'Lee Park');
    const sam = await signIn('sam@acme.test', 'Sam Roe');
    await joins(workspace.id, lee, leeRole);
    await joins(workspace.id, sam, samRole);
    return { dana, lee, sam, workspaceId: workspace.id };
  }

  /** A company request from `who`'s page on `workspaceId`. */
  function company(
    path: string,
    who: { headers: Headers },
    workspaceId: string,
    init: RequestInit = {},
  ) {
    return harness.app.request(path, {
      ...init,
      headers: fromBrowser(shows(who.headers, workspaceId)),
    });
  }

  it('is 401 signed out, whatever is sent', async () => {
    const anyone = { headers: new Headers() };
    expect(await setRole('someone', 'admin', anyone, 'ws')).toEqual({
      status: 401,
      body: { error: 'signed_out' },
    });
    expect(await remove('someone', anyone, 'ws')).toEqual({
      status: 401,
      body: { error: 'signed_out' },
    });
    expect(await leave(anyone, 'ws')).toEqual({ status: 401, body: { error: 'signed_out' } });
  });

  it('lets an owner make a member an admin', async () => {
    const { dana, lee, workspaceId } = await acmeWith('member');

    const answer = await setRole(lee.personId, 'admin', dana, workspaceId);
    expect(answer.status).toBe(200);
    // The members answer, as the list gives it.
    expect(answer.body).toEqual((await get('/api/me/workspace/members', dana.headers)).body);
    expect(answer.body.canInvite).toBe(true);
    expect(answer.body.members.find((m: { id: string }) => m.id === lee.personId)).toMatchObject({
      role: 'admin',
      actions: { roles: ['owner', 'admin', 'member'], remove: true },
    });
    expect((await rolesIn(workspaceId))[lee.personId]).toBe('admin');
  });

  it('never lets an admin make an owner, or change one', async () => {
    const { dana, lee, sam, workspaceId } = await acmeWith('admin');

    expect(await setRole(sam.personId, 'owner', lee, workspaceId)).toEqual({
      status: 403,
      body: { error: 'not_allowed' },
    });
    expect(await setRole(dana.personId, 'member', lee, workspaceId)).toEqual({
      status: 403,
      body: { error: 'not_allowed' },
    });
    expect(await setRole(lee.personId, 'owner', lee, workspaceId)).toEqual({
      status: 403,
      body: { error: 'not_allowed' },
    });
    expect(await remove(dana.personId, lee, workspaceId)).toEqual({
      status: 403,
      body: { error: 'not_allowed' },
    });
    expect(await rolesIn(workspaceId)).toEqual({
      [dana.personId]: 'owner',
      [lee.personId]: 'admin',
      [sam.personId]: 'member',
    });
    // Up to their own role, they may.
    expect((await setRole(sam.personId, 'admin', lee, workspaceId)).status).toBe(200);
    expect((await rolesIn(workspaceId))[sam.personId]).toBe('admin');
  });

  it('never lets a member change a role, or remove anyone', async () => {
    const { dana, lee, sam, workspaceId } = await acmeWith('member');

    for (const [personId, role] of [
      [sam.personId, 'admin'],
      [lee.personId, 'admin'],
      [dana.personId, 'member'],
    ] as const) {
      expect(await setRole(personId, role, lee, workspaceId)).toEqual({
        status: 403,
        body: { error: 'not_allowed' },
      });
    }
    expect(await remove(sam.personId, lee, workspaceId)).toEqual({
      status: 403,
      body: { error: 'not_allowed' },
    });
    expect(await rolesIn(workspaceId)).toEqual({
      [dana.personId]: 'owner',
      [lee.personId]: 'member',
      [sam.personId]: 'member',
    });
  });

  it('keeps the last owner', async () => {
    const { dana, workspaceId } = await acmeWith('admin');

    expect(await setRole(dana.personId, 'admin', dana, workspaceId)).toEqual({
      status: 409,
      body: { error: 'last_owner' },
    });
    expect(await leave(dana, workspaceId)).toEqual({ status: 409, body: { error: 'last_owner' } });
    expect((await rolesIn(workspaceId))[dana.personId]).toBe('owner');
    expect((await get('/api/me', dana.headers)).body.workspace).toMatchObject({ id: workspaceId });
  });

  it('leaves one owner when two owners demote each other at once', async () => {
    const { dana, lee, workspaceId } = await acmeWith('owner');
    // At once: each request has read who may act before either writes. PGlite runs one query at
    // a time, so two requests sent together may not overlap at all (the second then reads Lee as
    // a member, and is refused as one). So each is held as its write begins, until the other's
    // has begun too; the row locks then decide which goes first.
    const accounts = harness.db.accounts;
    const transaction = accounts.transaction.bind(accounts);
    let held = 0;
    let letGo: (() => void) | undefined;
    vi.spyOn(accounts, 'transaction').mockImplementation(async (work, config) => {
      if (held < 2) {
        held += 1;
        if (letGo) letGo();
        else await new Promise<void>((resolve) => (letGo = resolve));
      }
      return transaction(work, config);
    });

    const answers = await Promise.all([
      setRole(lee.personId, 'member', dana, workspaceId),
      setRole(dana.personId, 'member', lee, workspaceId),
    ]);
    expect(answers.map((answer) => answer.status).sort((a, b) => a - b)).toEqual([200, 409]);
    expect(answers.find((answer) => answer.status === 409)?.body).toEqual({ error: 'last_owner' });
    const roles = await rolesIn(workspaceId);
    expect([roles[dana.personId], roles[lee.personId]].sort()).toEqual(['member', 'owner']);
  });

  it("never lets an admin change or remove someone an owner made an owner since the admin's read", async () => {
    const { dana, lee, sam, workspaceId } = await acmeWith('admin');
    // Lee's change reads Sam as a member and is judged allowed; it is held as its write begins,
    // while Dana makes Sam an owner. The write then finds Sam an owner, which Lee may not change.
    const accounts = harness.db.accounts;
    const transaction = accounts.transaction.bind(accounts);
    let holding = false;
    let reached = () => {};
    let release = () => {};
    vi.spyOn(accounts, 'transaction').mockImplementation(async (work, config) => {
      if (holding) {
        holding = false;
        reached();
        await new Promise<void>((resolve) => (release = resolve));
      }
      return transaction(work, config);
    });

    for (const change of [
      () => setRole(sam.personId, 'admin', lee, workspaceId),
      () => remove(sam.personId, lee, workspaceId),
    ]) {
      const atTheWrite = new Promise<void>((resolve) => (reached = resolve));
      holding = true;
      const pending = change();
      await atTheWrite;
      expect((await setRole(sam.personId, 'owner', dana, workspaceId)).status).toBe(200);
      release();
      expect(await pending).toEqual({ status: 403, body: { error: 'not_allowed' } });
      expect((await rolesIn(workspaceId))[sam.personId]).toBe('owner');
      // Sam is made a member again for the next change.
      expect((await setRole(sam.personId, 'member', dana, workspaceId)).status).toBe(200);
    }
  });

  it('keeps a removal whose cloud sessions cannot be ended, logs it, and answers as usual', async () => {
    const { dana, lee, sam, workspaceId } = await acmeWith('member');
    const log = logged();
    // Ending Lee's cloud sessions fails: their table is not there to read.
    await harness.db.company.execute(sql`alter table cloud_session rename to cloud_session_gone`);

    const answer = await remove(lee.personId, dana, workspaceId);

    expect(answer.status).toBe(200);
    expect(answer.body.members.map((m: { id: string }) => m.id)).toEqual([
      dana.personId,
      sam.personId,
    ]);
    expect(await rolesIn(workspaceId)).toEqual({
      [dana.personId]: 'owner',
      [sam.personId]: 'member',
    });
    const refused = await company('/api/teams', lee, workspaceId);
    expect(await answerOf('GET', '/api/teams', refused)).toEqual({
      status: 403,
      body: { error: 'not_a_member' },
    });
    expect(log()).toContain('Ending the cloud sessions of someone who left a workspace failed.');
    // The failure is logged with its cause, the database's answer, and answered nowhere.
    const ending = harness.logged
      .lines()
      .find(
        (line) => line.msg === 'Ending the cloud sessions of someone who left a workspace failed.',
      );
    expect(ending).toMatchObject({ level: 'error', err: { cause: { code: '42P01' } } });
    expect(JSON.stringify(answer.body)).not.toContain('cloud_session');
  });

  it('lets an owner remove someone, and answers the members left', async () => {
    const { dana, lee, sam, workspaceId } = await acmeWith('admin');

    const answer = await remove(lee.personId, dana, workspaceId);
    expect(answer.status).toBe(200);
    expect(answer.body.members.map((m: { id: string }) => m.id)).toEqual([
      dana.personId,
      sam.personId,
    ]);
    expect(await rolesIn(workspaceId)).toEqual({
      [dana.personId]: 'owner',
      [sam.personId]: 'member',
    });
  });

  it('refuses to remove oneself, someone not in the workspace, or a page of another workspace', async () => {
    const { dana, lee, workspaceId } = await acmeWith('admin');
    const stranger = await signIn('kim@elsewhere.test', 'Kim Lund');
    const other = await makeWorkspace(stranger.headers, { name: 'Elsewhere', slug: 'elsewhere' });

    expect(await remove(dana.personId, dana, workspaceId)).toEqual({
      status: 403,
      body: { error: 'not_allowed' },
    });
    for (const personId of [stranger.personId, 'nobody']) {
      expect(await remove(personId, dana, workspaceId)).toEqual({
        status: 404,
        body: { error: 'member_not_found' },
      });
      expect(await setRole(personId, 'admin', dana, workspaceId)).toEqual({
        status: 404,
        body: { error: 'member_not_found' },
      });
    }
    // A page that shows another workspace than the session's changes nothing.
    expect(await remove(lee.personId, dana, other.id)).toEqual({
      status: 409,
      body: { error: 'workspace_switched' },
    });
    expect(await leave(lee, other.id)).toEqual({
      status: 409,
      body: { error: 'workspace_switched' },
    });
    const bare = await harness.app.request(`/api/me/workspace/members/${lee.personId}`, {
      method: 'DELETE',
      headers: fromBrowser(dana.headers),
    });
    expect(await answerOf('DELETE', MEMBER_PATH, bare)).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect((await rolesIn(workspaceId))[lee.personId]).toBe('admin');
    expect((await rolesIn(other.id))[stranger.personId]).toBe('owner');
  });

  it('refuses a role that is not one, and a body that is not JSON', async () => {
    const { dana, lee, workspaceId } = await acmeWith('member');

    for (const role of ['superuser', null, 7]) {
      expect(await setRole(lee.personId, role, dana, workspaceId)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    const headers = fromBrowser(shows(dana.headers, workspaceId));
    headers.set('content-type', 'text/plain;charset=UTF-8');
    const plain = await harness.app.request(`/api/me/workspace/members/${lee.personId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ role: 'admin' }),
    });
    expect(await answerOf('PATCH', MEMBER_PATH, plain)).toEqual({
      status: 415,
      body: { error: 'unsupported_media_type' },
    });
    expect((await rolesIn(workspaceId))[lee.personId]).toBe('member');
  });

  it('refuses a change from anywhere but the web app', async () => {
    const { dana, lee, workspaceId } = await acmeWith('member');
    const headers = fromBrowser(shows(dana.headers, workspaceId));
    headers.set('origin', 'http://localhost:3000');
    for (const [method, path] of [
      ['PATCH', `/api/me/workspace/members/${lee.personId}`],
      ['DELETE', `/api/me/workspace/members/${lee.personId}`],
      ['POST', LEAVE_PATH],
    ] as const) {
      const response = await harness.app.request(path, {
        method,
        headers,
        body: JSON.stringify({ role: 'admin' }),
      });
      const template = path === LEAVE_PATH ? LEAVE_PATH : MEMBER_PATH;
      expect(await answerOf(method, template, response)).toEqual({
        status: 403,
        body: { error: 'bad_origin' },
      });
    }
    expect((await rolesIn(workspaceId))[lee.personId]).toBe('member');
  });

  it('takes a removed person out of every team and Slack link', async () => {
    const { dana, lee, sam, workspaceId } = await acmeWith('member');
    const made = await company('/api/teams', dana, workspaceId, {
      method: 'POST',
      body: JSON.stringify({ name: 'Design' }),
    });
    expect(made.status).toBe(201);
    const listed = (await (await company('/api/teams', dana, workspaceId)).json()) as {
      teams: Array<{ id: string; name: string; memberIds: string[] }>;
    };
    for (const team of listed.teams) {
      for (const person of [lee, sam]) {
        const put = await company(
          `/api/teams/${team.id}/members/${person.personId}`,
          dana,
          workspaceId,
          {
            method: 'PUT',
          },
        );
        expect(put.status).toBe(200);
      }
    }
    await harness.db.company.insert(slackPersonLinks).values([
      {
        workspaceId,
        slackTeamId: 'T-ACME',
        slackUserId: 'U-LEE',
        personId: lee.personId,
        linkedAt: new Date(),
      },
      {
        workspaceId,
        slackTeamId: 'T-ACME',
        slackUserId: 'U-SAM',
        personId: sam.personId,
        linkedAt: new Date(),
      },
    ]);

    expect((await remove(lee.personId, dana, workspaceId)).status).toBe(200);

    const after = (await (await company('/api/teams', dana, workspaceId)).json()) as {
      teams: Array<{ name: string; memberIds: string[] }>;
    };
    expect(after.teams.map((team) => [team.name, team.memberIds])).toEqual([
      ['General', [dana.personId, sam.personId]],
      ['Design', [sam.personId]],
    ]);
    expect(
      await harness.db.company
        .select({ personId: slackPersonLinks.personId })
        .from(slackPersonLinks)
        .where(eq(slackPersonLinks.workspaceId, workspaceId)),
    ).toEqual([{ personId: sam.personId }]);
  });

  it('refuses a removed person on their next request', async () => {
    const { dana, lee, workspaceId } = await acmeWith('admin');
    expect((await company('/api/teams', lee, workspaceId)).status).toBe(200);

    expect((await remove(lee.personId, dana, workspaceId)).status).toBe(200);

    const refused = await company('/api/teams', lee, workspaceId);
    expect(await answerOf('GET', '/api/teams', refused)).toEqual({
      status: 403,
      body: { error: 'not_a_member' },
    });
    expect(await get('/api/me/workspace/members', lee.headers)).toEqual({
      status: 403,
      body: { error: 'not_a_member' },
    });
  });

  it('moves the session on when someone leaves', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const acmeWorkspace = await makeWorkspace(dana.headers);
    const sam = await signIn('sam@sprocket.test', 'Sam Roe');
    const sprocket = await makeWorkspace(sam.headers, { name: 'Sprocket', slug: 'sprocket' });
    const lee = await signIn('lee@acme.test', 'Lee Park');
    await joins(sprocket.id, lee, 'admin');
    await joins(acmeWorkspace.id, lee, 'member');

    const left = await leave(lee, acmeWorkspace.id);
    const sprocketAsLee = {
      ...sprocket,
      role: 'admin',
      icon: null,
      canManage: true,
    };
    expect(left).toEqual({ status: 200, body: { workspace: sprocketAsLee } });
    expect((await get('/api/me', lee.headers)).body.workspace).toEqual(sprocketAsLee);
    expect(await rolesIn(acmeWorkspace.id)).toEqual({ [dana.personId]: 'owner' });

    expect(await leave(lee, sprocket.id)).toEqual({ status: 200, body: { workspace: null } });
    expect((await get('/api/me', lee.headers)).body.workspace).toBeNull();
    expect((await get('/api/workspaces', lee.headers)).body).toEqual({ workspaces: [] });
  });

  it('takes someone who leaves out of every team and Slack link too', async () => {
    const { dana, lee, workspaceId } = await acmeWith('member');
    const listed = (await (await company('/api/teams', dana, workspaceId)).json()) as {
      teams: Array<{ id: string }>;
    };
    const [general] = listed.teams;
    if (!general) throw new Error('The workspace has no first team.');
    await company(`/api/teams/${general.id}/members/${lee.personId}`, dana, workspaceId, {
      method: 'PUT',
    });
    await harness.db.company.insert(slackPersonLinks).values({
      workspaceId,
      slackTeamId: 'T-ACME',
      slackUserId: 'U-LEE',
      personId: lee.personId,
      linkedAt: new Date(),
    });

    expect((await leave(lee, workspaceId)).status).toBe(200);

    expect(
      await harness.db.company
        .select({ personId: teamMembers.personId })
        .from(teamMembers)
        .where(eq(teamMembers.personId, lee.personId)),
    ).toEqual([]);
    expect(
      await harness.db.company
        .select()
        .from(slackPersonLinks)
        .where(eq(slackPersonLinks.personId, lee.personId)),
    ).toEqual([]);
  });

  it('ends the cloud sessions of someone removed, and of someone who leaves', async () => {
    const { dana, lee, sam, workspaceId } = await acmeWith('member');
    const session = (id: string, personId: string) => ({
      id,
      workspaceId,
      personId,
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      status: 'running' as const,
      runnerId: 'runner-1',
      createdAt: 1000,
    });
    await harness.db.company
      .insert(cloudSessions)
      .values([
        session('s-lee', lee.personId),
        session('s-sam', sam.personId),
        session('s-dana', dana.personId),
      ]);
    const statusOf = async (id: string) =>
      (
        await harness.db.company
          .select({ status: cloudSessions.status, endedAt: cloudSessions.endedAt })
          .from(cloudSessions)
          .where(eq(cloudSessions.id, id))
      )[0];

    expect((await remove(lee.personId, dana, workspaceId)).status).toBe(200);
    expect(await statusOf('s-lee')).toEqual({ status: 'stopped', endedAt: expect.any(Number) });
    expect(await statusOf('s-sam')).toEqual({ status: 'running', endedAt: null });

    expect((await leave(sam, workspaceId)).status).toBe(200);
    expect(await statusOf('s-sam')).toEqual({ status: 'stopped', endedAt: expect.any(Number) });
    expect(await statusOf('s-dana')).toEqual({ status: 'running', endedAt: null });
  });

  it('rolls the removal back when the company hook throws', async () => {
    const log = logged();
    // Company's side of the removal, run as the composition runs it, and then failing: the
    // removal and what the hook changed must go back together. The composition takes the ring's
    // hooks as it builds the app, so it is built again once the hook is replaced.
    const leaving = membershipChanges.onLeft;
    if (!leaving) throw new Error('The composition hands company no removal.');
    vi.spyOn(membershipChanges as Required<typeof membershipChanges>, 'onLeft').mockImplementation(
      async (tx, ids) => {
        await leaving(tx, ids);
        throw new Error('The company part could not take the person out.');
      },
    );
    await restart({});
    const { dana, lee, workspaceId } = await acmeWith('member');
    const listed = (await (await company('/api/teams', dana, workspaceId)).json()) as {
      teams: Array<{ id: string }>;
    };
    const [general] = listed.teams;
    if (!general) throw new Error('The workspace has no first team.');
    await company(`/api/teams/${general.id}/members/${lee.personId}`, dana, workspaceId, {
      method: 'PUT',
    });
    await harness.db.company.insert(slackPersonLinks).values({
      workspaceId,
      slackTeamId: 'T-ACME',
      slackUserId: 'U-LEE',
      personId: lee.personId,
      linkedAt: new Date(),
    });

    const response = await harness.app.request(`/api/me/workspace/members/${lee.personId}`, {
      method: 'DELETE',
      headers: fromBrowser(shows(dana.headers, workspaceId)),
    });

    expect(response.status).toBe(500);
    expect(log()).toContain('The company part could not take the person out.');
    expect((await rolesIn(workspaceId))[lee.personId]).toBe('member');
    expect(
      await harness.db.company
        .select({ personId: teamMembers.personId })
        .from(teamMembers)
        .where(eq(teamMembers.personId, lee.personId)),
    ).toEqual([{ personId: lee.personId }]);
    expect(
      await harness.db.company
        .select({ personId: slackPersonLinks.personId })
        .from(slackPersonLinks)
        .where(eq(slackPersonLinks.personId, lee.personId)),
    ).toEqual([{ personId: lee.personId }]);
    expect((await company('/api/teams', lee, workspaceId)).status).toBe(200);

    // Once company's side works again, the same removal goes through on the same rows: the
    // failed one left them as they were. The app holds the spy, so the real hook goes back
    // behind it.
    vi.mocked(membershipChanges.onLeft).mockImplementation(leaving);
    const again = await remove(lee.personId, dana, workspaceId);
    expect(again.status).toBe(200);
    expect((await rolesIn(workspaceId))[lee.personId]).toBeUndefined();
    expect(
      await harness.db.company
        .select({ personId: teamMembers.personId })
        .from(teamMembers)
        .where(eq(teamMembers.personId, lee.personId)),
    ).toEqual([]);
    expect(
      await harness.db.company
        .select({ personId: slackPersonLinks.personId })
        .from(slackPersonLinks)
        .where(eq(slackPersonLinks.personId, lee.personId)),
    ).toEqual([]);
  });
});

describe('invites', () => {
  const INVITES_PATH = '/api/me/workspace/invitations';
  const INVITE_PATH = '/api/me/workspace/invitations/{invitationId}';
  const WEEK = 7 * 24 * 60 * 60 * 1000;
  const LINK = /^http:\/\/localhost:5175\/#\/invite\/([A-Za-z0-9_-]{43})$/;

  type Who = { personId: string; headers: Headers };

  /** Puts `who` in the workspace with `role`, with it active in their session. */
  async function joins(workspaceId: string, who: Who, role: string) {
    await addMember(workspaceId, who.personId, role);
    const opened = await send('PUT', '/api/me/workspace', { workspaceId }, who.headers);
    expect(opened.status).toBe(200);
  }

  /** Dana's Acme, with Lee an admin and Sam a member, each with it active. */
  async function acme() {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const lee = await signIn('lee@acme.test', 'Lee Park');
    const sam = await signIn('sam@acme.test', 'Sam Roe');
    await joins(workspace.id, lee, 'admin');
    await joins(workspace.id, sam, 'member');
    return { dana, lee, sam, workspaceId: workspace.id };
  }

  /** A request from `who`'s page on `workspaceId`, answered as the contract says. */
  async function fromPage(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    template: string,
    who: Who,
    workspaceId: string,
    body?: unknown,
  ) {
    const init: RequestInit = { method, headers: fromBrowser(shows(who.headers, workspaceId)) };
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await harness.app.request(path, init);
    if (response.status === 204) {
      expect(await response.text()).toBe('');
      return { status: 204, body: undefined };
    }
    return answerOf(method, template, response);
  }

  const invite = (who: Who, workspaceId: string, body: unknown) =>
    fromPage('POST', INVITES_PATH, INVITES_PATH, who, workspaceId, body);
  const invitations = (who: Who, workspaceId: string) =>
    fromPage('GET', INVITES_PATH, INVITES_PATH, who, workspaceId);
  const resend = (id: string, who: Who, workspaceId: string) =>
    fromPage('POST', `${INVITES_PATH}/${id}/resend`, `${INVITE_PATH}/resend`, who, workspaceId);
  const newLink = (id: string, who: Who, workspaceId: string) =>
    fromPage('POST', `${INVITES_PATH}/${id}/link`, `${INVITE_PATH}/link`, who, workspaceId);
  const revoke = (id: string, who: Who, workspaceId: string) =>
    fromPage('DELETE', `${INVITES_PATH}/${id}`, INVITE_PATH, who, workspaceId);

  /** Invites someone, failing the test unless the answer is 201. */
  async function invited(who: Who, workspaceId: string, body: Record<string, unknown>) {
    const answer = await invite(who, workspaceId, body);
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    return answer.body as {
      invitation: {
        id: string;
        email: string;
        expiresAt: string;
        senderName: string;
        emailStatus: string;
      };
      link: string;
      email: string;
    };
  }

  const tokenOf = (link: string) => LINK.exec(link)?.[1] ?? '';

  /** The workspace's teams as `who` sees them. */
  async function teamsSeenBy(who: Who, workspaceId: string) {
    const response = await harness.app.request('/api/teams', {
      headers: fromBrowser(shows(who.headers, workspaceId)),
    });
    expect(response.status).toBe(200);
    return (
      (await response.json()) as {
        teams: Array<{
          id: string;
          name: string;
          first: boolean;
          memberIds: string[];
          invitationIds: string[];
        }>;
      }
    ).teams;
  }

  async function makeTeam(who: Who, workspaceId: string, name: string) {
    const response = await harness.app.request('/api/teams', {
      method: 'POST',
      headers: fromBrowser(shows(who.headers, workspaceId)),
      body: JSON.stringify({ name }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }

  async function storedInvitations() {
    return db().select().from(schema.invitation);
  }

  async function heldTeams() {
    return harness.db.company
      .select({ invitationId: invitationTeams.invitationId, teamId: invitationTeams.teamId })
      .from(invitationTeams);
  }

  /** A pending invitation written straight into the table, as an earlier invite would leave it. */
  async function seededInvitations(
    workspaceId: string,
    senderId: string,
    count: number,
    prefix = 'seeded',
  ) {
    const ids = Array.from({ length: count }, () => randomUUID());
    await db()
      .insert(schema.invitation)
      .values(
        ids.map((id, n) => ({
          id,
          organizationId: workspaceId,
          email: `${prefix}-${n}@example.test`,
          role: 'member',
          status: 'pending',
          expiresAt: new Date(Date.now() + WEEK),
          inviterId: senderId,
          tokenHash: `seeded-${id}`,
        })),
      );
    return ids;
  }

  /** `count` emails logged for the invitation within the last hour. */
  async function seededSends(
    invitationId: string,
    entry: { workspaceId: string; senderId: string; count: number },
  ) {
    await db()
      .insert(schema.invitationSends)
      .values(
        Array.from({ length: entry.count }, () => ({
          id: randomUUID(),
          organizationId: entry.workspaceId,
          invitationId,
          senderId: entry.senderId,
          sentAt: new Date(Date.now() - 60 * 60 * 1000),
        })),
      );
  }

  it('is 401 signed out, on every route', async () => {
    const anyone = { personId: 'nobody', headers: new Headers() };
    const signedOut = { status: 401, body: { error: 'signed_out' } };
    expect(await invitations(anyone, 'ws')).toEqual(signedOut);
    expect(await invite(anyone, 'ws', { email: 'cleo@example.test', role: 'member' })).toEqual(
      signedOut,
    );
    expect(await resend('inv', anyone, 'ws')).toEqual(signedOut);
    expect(await newLink('inv', anyone, 'ws')).toEqual(signedOut);
    expect(await revoke('inv', anyone, 'ws')).toEqual(signedOut);
  });

  it('invites with a role and teams, and lists the invite', async () => {
    const { dana, sam, workspaceId } = await acme();
    const platform = await makeTeam(dana, workspaceId, 'Platform');
    const added = await harness.app.request(`/api/teams/${platform}/members/${sam.personId}`, {
      method: 'PUT',
      headers: fromBrowser(shows(dana.headers, workspaceId)),
    });
    expect(added.status).toBe(200);

    const answer = await invite(dana, workspaceId, {
      email: 'cleo@example.test',
      role: 'admin',
      teamIds: [platform],
    });

    expect(answer).toEqual({
      status: 201,
      body: {
        invitation: {
          id: expect.any(String),
          email: 'cleo@example.test',
          role: 'admin',
          state: 'pending',
          senderName: 'Dana Ortiz',
          expiresAt: expect.any(String),
          emailStatus: 'off',
          canManage: true,
        },
        link: expect.stringMatching(LINK),
        email: 'off',
      },
    });
    const { invitation } = answer.body;
    const expires = Date.parse(invitation.expiresAt) - Date.now();
    expect(expires).toBeGreaterThan(WEEK - 60_000);
    expect(expires).toBeLessThanOrEqual(WEEK);

    expect(await invitations(dana, workspaceId)).toEqual({
      status: 200,
      body: { invitations: [invitation] },
    });
    // An owner sees which teams it holds; a member, in Platform, sees none of it.
    expect(
      (await teamsSeenBy(dana, workspaceId)).map((team) => [team.name, team.invitationIds]),
    ).toEqual([
      ['General', []],
      ['Platform', [invitation.id]],
    ]);
    expect((await teamsSeenBy(sam, workspaceId)).map((team) => team.invitationIds)).toEqual([[]]);
  });

  it("stores only the token's hash", async () => {
    const { dana, workspaceId } = await acme();
    const { link } = await invited(dana, workspaceId, {
      email: 'cleo@example.test',
      role: 'member',
    });
    const token = tokenOf(link);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);

    const [row] = await storedInvitations();
    expect(row?.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(await storedInvitations())).not.toContain(token);
    expect(JSON.stringify(await db().select().from(schema.invitationSends))).not.toContain(token);
  });

  it('stores the address trimmed and lowercased', async () => {
    const { dana, workspaceId } = await acme();
    const { invitation } = await invited(dana, workspaceId, {
      email: '  Cleo@Example.TEST ',
      role: 'member',
    });
    expect(invitation.email).toBe('cleo@example.test');
    expect((await storedInvitations()).map((row) => row.email)).toEqual(['cleo@example.test']);
  });

  it('refuses an address that is not one, and a body of the wrong shape', async () => {
    const { dana, workspaceId } = await acme();
    expect(await invite(dana, workspaceId, { email: 'cleo', role: 'member' })).toEqual({
      status: 400,
      body: { error: 'email_invalid' },
    });
    for (const body of [
      {},
      { email: 'cleo@example.test' },
      { email: 'cleo@example.test', role: 'boss' },
      { email: 'cleo@example.test', role: 'member', teamIds: 'Platform' },
      { email: 'cleo@example.test', role: 'member', teamIds: Array.from({ length: 51 }, String) },
    ]) {
      expect(await invite(dana, workspaceId, body), JSON.stringify(body)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    const plain = await harness.app.request(INVITES_PATH, {
      method: 'POST',
      headers: (() => {
        const headers = fromBrowser(shows(dana.headers, workspaceId));
        headers.set('content-type', 'text/plain');
        return headers;
      })(),
      body: JSON.stringify({ email: 'cleo@example.test', role: 'member' }),
    });
    expect(await answerOf('POST', INVITES_PATH, plain)).toEqual({
      status: 415,
      body: { error: 'unsupported_media_type' },
    });
    expect(await storedInvitations()).toEqual([]);
  });

  it('never lets an admin invite an owner, nor a member invite or list', async () => {
    const { lee, sam, workspaceId } = await acme();
    const notAllowed = { status: 403, body: { error: 'not_allowed' } };
    expect(await invite(lee, workspaceId, { email: 'cleo@example.test', role: 'owner' })).toEqual(
      notAllowed,
    );
    expect(await invite(sam, workspaceId, { email: 'cleo@example.test', role: 'member' })).toEqual(
      notAllowed,
    );
    expect(await invitations(sam, workspaceId)).toEqual(notAllowed);
    expect(await storedInvitations()).toEqual([]);

    expect(
      (await invite(lee, workspaceId, { email: 'cleo@example.test', role: 'admin' })).status,
    ).toBe(201);
    expect((await invitations(lee, workspaceId)).status).toBe(200);
  });

  it('refuses inviting a member, and a second invite for one address', async () => {
    const { dana, lee, workspaceId } = await acme();
    expect(await invite(dana, workspaceId, { email: 'LEE@acme.test', role: 'member' })).toEqual({
      status: 409,
      body: { error: 'already_member' },
    });

    const first = await invited(dana, workspaceId, { email: 'cleo@example.test', role: 'member' });
    expect(await invite(lee, workspaceId, { email: 'Cleo@Example.test', role: 'admin' })).toEqual({
      status: 409,
      body: { error: 'already_invited', invitation: first.invitation },
    });
    expect(await storedInvitations()).toHaveLength(1);
  });

  it('refuses a team of another workspace and keeps nothing', async () => {
    const { dana, workspaceId } = await acme();
    const sprocket = await makeWorkspace(dana.headers, { name: 'Sprocket', slug: 'sprocket' });
    const [sprocketGeneral] = await teamsSeenBy(dana, sprocket.id);
    if (!sprocketGeneral) throw new Error('Sprocket has no first team');
    await send('PUT', '/api/me/workspace', { workspaceId }, dana.headers);
    const [general] = await teamsSeenBy(dana, workspaceId);

    for (const teamIds of [[general?.id, sprocketGeneral.id], ['no-such-team']]) {
      expect(
        await invite(dana, workspaceId, { email: 'cleo@example.test', role: 'member', teamIds }),
      ).toEqual({ status: 400, body: { error: 'team_unknown' } });
    }
    expect(await storedInvitations()).toEqual([]);
    expect(await heldTeams()).toEqual([]);
  });

  it('holds a team once, whatever the list repeats', async () => {
    const { dana, workspaceId } = await acme();
    const platform = await makeTeam(dana, workspaceId, 'Platform');
    const [general] = await teamsSeenBy(dana, workspaceId);
    if (!general) throw new Error('Acme has no first team');

    const { invitation } = await invited(dana, workspaceId, {
      email: 'cleo@example.test',
      role: 'member',
      teamIds: [general.id, platform, general.id, platform],
    });

    const byTeam = (a: { teamId: string }, b: { teamId: string }) =>
      a.teamId.localeCompare(b.teamId);
    expect((await heldTeams()).sort(byTeam)).toEqual(
      [
        { invitationId: invitation.id, teamId: general.id },
        { invitationId: invitation.id, teamId: platform },
      ].sort(byTeam),
    );
    expect((await teamsSeenBy(dana, workspaceId)).map((team) => team.invitationIds)).toEqual([
      [invitation.id],
      [invitation.id],
    ]);
  });

  it('resends with a new link and a new week, and makes the presser the sender', async () => {
    const mailer = recordingMailer();
    await restart({}, mailer);
    const { dana, lee, workspaceId } = await acme();
    const first = await invited(dana, workspaceId, { email: 'cleo@example.test', role: 'member' });
    // Two days on: the invite expires in five.
    const fiveDaysOn = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
    await db()
      .update(schema.invitation)
      .set({ expiresAt: fiveDaysOn })
      .where(eq(schema.invitation.id, first.invitation.id));

    const pressed = Date.now();
    const answer = await resend(first.invitation.id, lee, workspaceId);

    expect(answer).toEqual({
      status: 200,
      body: {
        invitation: {
          ...first.invitation,
          senderName: 'Lee Park',
          expiresAt: expect.any(String),
          emailStatus: 'sent',
        },
        link: expect.stringMatching(LINK),
        email: 'sent',
      },
    });
    const expiresAt = Date.parse(answer.body.invitation.expiresAt);
    expect(expiresAt).toBeGreaterThanOrEqual(pressed + WEEK - 1000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + WEEK);
    const token = tokenOf(answer.body.link);
    expect(token).not.toBe(tokenOf(first.link));
    const [row] = await storedInvitations();
    expect(row).toMatchObject({
      inviterId: lee.personId,
      tokenHash: createHash('sha256').update(token).digest('hex'),
    });
    expect(mailer.sent.map((message) => message.subject)).toEqual([
      'Dana Ortiz invited you to Acme on Consola',
      'Lee Park invited you to Acme on Consola',
    ]);
    expect(mailer.sent[1]?.text).toContain(answer.body.link);
  });

  it('gives a new link without moving the expiry', async () => {
    const mailer = recordingMailer();
    await restart({}, mailer);
    const { dana, lee, workspaceId } = await acme();
    const first = await invited(dana, workspaceId, { email: 'cleo@example.test', role: 'member' });

    expect(first.invitation.emailStatus).toBe('sent');

    const answer = await newLink(first.invitation.id, lee, workspaceId);

    // No email carries the new link, so the invite no longer says one went.
    expect(answer).toEqual({
      status: 200,
      body: {
        invitation: { ...first.invitation, senderName: 'Lee Park', emailStatus: 'off' },
        link: expect.stringMatching(LINK),
      },
    });
    expect(tokenOf(answer.body.link)).not.toBe(tokenOf(first.link));
    const [row] = await storedInvitations();
    expect(row?.tokenHash).toBe(
      createHash('sha256').update(tokenOf(answer.body.link)).digest('hex'),
    );
    expect(row?.expiresAt.toISOString()).toBe(first.invitation.expiresAt);
    expect(row).toMatchObject({ emailStatus: 'off', emailSentAt: null });
    expect((await invitations(dana, workspaceId)).body.invitations).toEqual([
      answer.body.invitation,
    ]);
    expect(mailer.sent).toHaveLength(1);
  });

  it('refuses a new link for an expired invite, which is resent instead', async () => {
    const { dana, workspaceId } = await acme();
    const first = await invited(dana, workspaceId, { email: 'cleo@example.test', role: 'member' });
    await db()
      .update(schema.invitation)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.invitation.id, first.invitation.id));
    const [before] = await storedInvitations();

    expect(await newLink(first.invitation.id, dana, workspaceId)).toEqual({
      status: 409,
      body: { error: 'invitation_expired' },
    });

    const [after] = await storedInvitations();
    expect(after).toEqual(before);
    expect(after?.tokenHash).toBe(createHash('sha256').update(tokenOf(first.link)).digest('hex'));
  });

  it('checks the pending limit before resending an expired invite', async () => {
    const mailer = recordingMailer();
    await restart({}, mailer);
    const { dana, workspaceId } = await acme();
    const first = await invited(dana, workspaceId, { email: 'cleo@example.test', role: 'member' });
    await db()
      .update(schema.invitation)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.invitation.id, first.invitation.id));
    await seededInvitations(workspaceId, dana.personId, 200);
    const before = (await storedInvitations()).find((row) => row.id === first.invitation.id);

    expect(await resend(first.invitation.id, dana, workspaceId)).toEqual({
      status: 429,
      body: { error: 'invite_limit' },
    });

    expect(mailer.sent).toHaveLength(1);
    expect((await storedInvitations()).find((row) => row.id === first.invitation.id)).toEqual(
      before,
    );
  });

  it('revokes, and the team forgets the invite', async () => {
    const { dana, lee, workspaceId } = await acme();
    const platform = await makeTeam(dana, workspaceId, 'Platform');
    const { invitation } = await invited(dana, workspaceId, {
      email: 'cleo@example.test',
      role: 'member',
      teamIds: [platform],
    });

    expect(await revoke(invitation.id, lee, workspaceId)).toEqual({ status: 204, body: undefined });

    expect(await invitations(dana, workspaceId)).toEqual({
      status: 200,
      body: { invitations: [] },
    });
    expect((await teamsSeenBy(dana, workspaceId)).map((team) => team.invitationIds)).toEqual([
      [],
      [],
    ]);
    expect(await heldTeams()).toEqual([]);
    expect((await storedInvitations()).map((row) => row.status)).toEqual(['canceled']);
    const notFound = { status: 404, body: { error: 'invitation_not_found' } };
    expect(await revoke(invitation.id, lee, workspaceId)).toEqual(notFound);
    expect(await resend(invitation.id, lee, workspaceId)).toEqual(notFound);
    expect(await newLink(invitation.id, lee, workspaceId)).toEqual(notFound);
  });

  it("never lets an admin manage an owner's invite, nor a member any", async () => {
    const { dana, lee, sam, workspaceId } = await acme();
    const { invitation } = await invited(dana, workspaceId, {
      email: 'cleo@example.test',
      role: 'owner',
    });
    const notAllowed = { status: 403, body: { error: 'not_allowed' } };
    for (const who of [lee, sam]) {
      expect(await resend(invitation.id, who, workspaceId)).toEqual(notAllowed);
      expect(await newLink(invitation.id, who, workspaceId)).toEqual(notAllowed);
      expect(await revoke(invitation.id, who, workspaceId)).toEqual(notAllowed);
    }
    const listed = await invitations(lee, workspaceId);
    expect(listed.body.invitations).toMatchObject([{ id: invitation.id, canManage: false }]);
    expect((await storedInvitations()).map((row) => row.status)).toEqual(['pending']);
  });

  it("finds no invite of another workspace's", async () => {
    const { dana, workspaceId } = await acme();
    const { invitation } = await invited(dana, workspaceId, {
      email: 'cleo@example.test',
      role: 'member',
    });
    const sprocket = await makeWorkspace(dana.headers, { name: 'Sprocket', slug: 'sprocket' });
    const notFound = { status: 404, body: { error: 'invitation_not_found' } };
    expect(await resend(invitation.id, dana, sprocket.id)).toEqual(notFound);
    expect(await newLink(invitation.id, dana, sprocket.id)).toEqual(notFound);
    expect(await revoke(invitation.id, dana, sprocket.id)).toEqual(notFound);
    expect(await invitations(dana, sprocket.id)).toEqual({
      status: 200,
      body: { invitations: [] },
    });
  });

  it('sends through the mailer and records the outcome', async () => {
    const mailer = recordingMailer('sent');
    await restart({}, mailer);
    const { dana, workspaceId } = await acme();

    const sent = await invited(dana, workspaceId, { email: 'cleo@example.test', role: 'member' });
    expect(sent).toMatchObject({ email: 'sent', invitation: { emailStatus: 'sent' } });
    expect(mailer.sent).toEqual([
      {
        to: 'cleo@example.test',
        subject: 'Dana Ortiz invited you to Acme on Consola',
        text: expect.stringContaining(sent.link),
        html: expect.stringContaining(sent.link),
        idempotencyKey: expect.any(String),
      },
    ]);

    mailer.answer = 'failed';
    const failed = await invite(dana, workspaceId, { email: 'bo@example.test', role: 'member' });
    expect(failed).toMatchObject({
      status: 201,
      body: {
        email: 'failed',
        invitation: { emailStatus: 'failed' },
        link: expect.stringMatching(LINK),
      },
    });

    const listed = await invitations(dana, workspaceId);
    expect(
      listed.body.invitations.map((each: { email: string; emailStatus: string }) => [
        each.email,
        each.emailStatus,
      ]),
    ).toEqual([
      ['bo@example.test', 'failed'],
      ['cleo@example.test', 'sent'],
    ]);
    expect(await db().select().from(schema.invitationSends)).toHaveLength(2);
  });

  it('stops one sender at 50 emails a day across workspaces', async () => {
    const mailer = recordingMailer();
    await restart({}, mailer);
    const { dana, workspaceId } = await acme();
    const sprocket = await makeWorkspace(dana.headers, { name: 'Sprocket', slug: 'sprocket' });
    await send('PUT', '/api/me/workspace', { workspaceId }, dana.headers);
    const [elsewhere] = await seededInvitations(sprocket.id, dana.personId, 1);
    if (!elsewhere) throw new Error('nothing seeded');
    await seededSends(elsewhere, {
      workspaceId: sprocket.id,
      senderId: dana.personId,
      count: 50,
    });

    expect(await invite(dana, workspaceId, { email: 'cleo@example.test', role: 'member' })).toEqual(
      {
        status: 429,
        body: { error: 'invite_limit' },
      },
    );
    expect(mailer.sent).toEqual([]);
    expect(await storedInvitations()).toHaveLength(1);
  });

  it('stops one invite at 3 emails a day', async () => {
    const mailer = recordingMailer();
    await restart({}, mailer);
    const { dana, lee, workspaceId } = await acme();
    const { invitation } = await invited(dana, workspaceId, {
      email: 'cleo@example.test',
      role: 'member',
    });
    expect((await resend(invitation.id, dana, workspaceId)).status).toBe(200);
    expect((await resend(invitation.id, lee, workspaceId)).status).toBe(200);
    const [before] = await storedInvitations();

    expect(await resend(invitation.id, dana, workspaceId)).toEqual({
      status: 429,
      body: { error: 'invite_limit' },
    });
    expect(mailer.sent).toHaveLength(3);
    // The refused resend moved nothing: the last email's link still works.
    expect((await storedInvitations())[0]?.tokenHash).toBe(before?.tokenHash);
  });

  /**
   * Makes every request at once, with the mailer held, and lets it go only once each request is
   * either waiting on it or has answered without it: so every email reserved is still unsent
   * when the others ask.
   */
  async function atOnce(
    mailer: RecordingMailer,
    requests: Array<() => Promise<{ status: number; body: any }>>,
  ) {
    let open = () => {};
    mailer.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const before = mailer.sent.length;
    let answered = 0;
    const running = requests.map((request) =>
      request().finally(() => {
        answered += 1;
      }),
    );
    for (let waited = 0; mailer.sent.length - before + answered < requests.length; waited += 5) {
      if (waited > 30_000) {
        throw new Error('The requests never all reached the mailer or answered.');
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    open();
    mailer.gate = null;
    return Promise.all(running);
  }

  it('holds the limits for emails asked for at the same moment', async () => {
    const mailer = recordingMailer();
    await restart({}, mailer);
    const { dana, workspaceId } = await acme();

    // Five resends of one invite at once: the address may have two more emails today.
    const { invitation } = await invited(dana, workspaceId, {
      email: 'cleo@example.test',
      role: 'member',
    });
    const resent = await atOnce(
      mailer,
      Array.from({ length: 5 }, () => () => resend(invitation.id, dana, workspaceId)),
    );
    const statuses = (answers: Array<{ status: number }>) =>
      answers.map((answer) => answer.status).sort((a, b) => a - b);
    expect(statuses(resent)).toEqual([200, 200, 429, 429, 429]);
    expect(mailer.sent).toHaveLength(3);

    // Five invites from Dana at once, with 48 of her 50 emails today already sent.
    const sprocket = await makeWorkspace(dana.headers, { name: 'Sprocket', slug: 'sprocket' });
    await send('PUT', '/api/me/workspace', { workspaceId }, dana.headers);
    const [elsewhere] = await seededInvitations(sprocket.id, dana.personId, 1);
    if (!elsewhere) throw new Error('nothing seeded');
    await seededSends(elsewhere, { workspaceId: sprocket.id, senderId: dana.personId, count: 45 });
    const invites = await atOnce(
      mailer,
      ['a', 'b', 'c', 'd', 'e'].map(
        (name) => () =>
          invite(dana, workspaceId, { email: `${name}@example.test`, role: 'member' }),
      ),
    );
    expect(statuses(invites)).toEqual([201, 201, 429, 429, 429]);
    expect(mailer.sent).toHaveLength(5);
    expect((await invitations(dana, workspaceId)).body.invitations).toHaveLength(3);
  });

  it('counts the emails to one address across its invites, revoked ones too', async () => {
    const mailer = recordingMailer();
    await restart({}, mailer);
    const { dana, workspaceId } = await acme();
    for (let i = 0; i < 3; i++) {
      const { invitation } = await invited(dana, workspaceId, {
        email: 'cleo@example.test',
        role: 'member',
      });
      expect(await revoke(invitation.id, dana, workspaceId)).toEqual({
        status: 204,
        body: undefined,
      });
    }

    expect(await invite(dana, workspaceId, { email: 'cleo@example.test', role: 'member' })).toEqual(
      {
        status: 429,
        body: { error: 'invite_limit' },
      },
    );
    expect(mailer.sent).toHaveLength(3);
    expect((await storedInvitations()).map((row) => row.status)).toEqual([
      'canceled',
      'canceled',
      'canceled',
    ]);
  });

  it('stops a workspace at 200 pending invites', async () => {
    const mailer = recordingMailer();
    await restart({}, mailer);
    const { dana, workspaceId } = await acme();
    await seededInvitations(workspaceId, dana.personId, 200);

    expect(await invite(dana, workspaceId, { email: 'cleo@example.test', role: 'member' })).toEqual(
      {
        status: 429,
        body: { error: 'invite_limit' },
      },
    );
    expect(mailer.sent).toEqual([]);
    expect(await storedInvitations()).toHaveLength(200);
  });

  it('refuses an invite from a page that shows another workspace', async () => {
    const { dana, workspaceId } = await acme();
    const first = await invited(dana, workspaceId, { email: 'cleo@example.test', role: 'member' });
    // Another tab opens Sprocket, which Dana makes.
    await makeWorkspace(dana.headers, { name: 'Sprocket', slug: 'sprocket' });

    const switched = { status: 409, body: { error: 'workspace_switched' } };
    expect(await invite(dana, workspaceId, { email: 'bo@example.test', role: 'member' })).toEqual(
      switched,
    );
    expect(await invitations(dana, workspaceId)).toEqual(switched);
    expect(await resend(first.invitation.id, dana, workspaceId)).toEqual(switched);
    expect(await newLink(first.invitation.id, dana, workspaceId)).toEqual(switched);
    expect(await revoke(first.invitation.id, dana, workspaceId)).toEqual(switched);
    expect((await storedInvitations()).map((row) => [row.email, row.status])).toEqual([
      ['cleo@example.test', 'pending'],
    ]);

    // And a page that names no workspace at all.
    const bare = await harness.app.request(INVITES_PATH, {
      method: 'POST',
      headers: fromBrowser(dana.headers),
      body: JSON.stringify({ email: 'bo@example.test', role: 'member' }),
    });
    expect(await answerOf('POST', INVITES_PATH, bare)).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
  });

  it('refuses a change from anywhere but the web app', async () => {
    const { dana, workspaceId } = await acme();
    const response = await harness.app.request(INVITES_PATH, {
      method: 'POST',
      headers: (() => {
        const headers = fromBrowser(shows(dana.headers, workspaceId));
        headers.set('origin', 'http://localhost:6666');
        return headers;
      })(),
      body: JSON.stringify({ email: 'cleo@example.test', role: 'member' }),
    });
    expect(await answerOf('POST', INVITES_PATH, response)).toEqual({
      status: 403,
      body: { error: 'bad_origin' },
    });
    expect(await storedInvitations()).toEqual([]);
  });

  it("rolls the invite back when company's hold of its teams throws", async () => {
    const log = logged();
    const holding = membershipChanges.onInvited;
    if (!holding) throw new Error('The composition hands company no invite.');
    vi.spyOn(
      membershipChanges as Required<typeof membershipChanges>,
      'onInvited',
    ).mockImplementation(async (tx, held) => {
      await holding(tx, held);
      throw new Error('The company part could not hold the teams.');
    });
    await restart({});
    const { dana, workspaceId } = await acme();
    const [general] = await teamsSeenBy(dana, workspaceId);

    const response = await harness.app.request(INVITES_PATH, {
      method: 'POST',
      headers: fromBrowser(shows(dana.headers, workspaceId)),
      body: JSON.stringify({ email: 'cleo@example.test', role: 'member', teamIds: [general?.id] }),
    });

    expect(response.status).toBe(500);
    expect(log()).toContain('The company part could not hold the teams.');
    expect(await storedInvitations()).toEqual([]);
    expect(await heldTeams()).toEqual([]);
  });

  describe('accepting and declining', () => {
    const PREVIEW = '/api/invitations/{token}';
    const MINE = '/api/me/invitations';
    const MINE_ONE = '/api/me/invitations/{invitationId}';

    /** What the invite link shows, to whoever holds it (signed in or not). */
    async function preview(token: string, headers?: Headers) {
      return answerOf(
        'GET',
        PREVIEW,
        await harness.app.request(`/api/invitations/${token}`, { headers }),
      );
    }

    /** A POST the web app sends (no `x-consola-workspace`: the person is not in it yet). */
    async function answer(
      path: string,
      template: string,
      who: Who,
      headers = fromBrowser(who.headers),
    ) {
      const response = await harness.app.request(path, { method: 'POST', headers });
      if (response.status === 204) {
        expect(await response.text()).toBe('');
        return { status: 204, body: undefined };
      }
      return answerOf('POST', template, response);
    }

    const acceptLink = (token: string, who: Who) =>
      answer(`/api/invitations/${token}/accept`, `${PREVIEW}/accept`, who);
    const declineLink = (token: string, who: Who) =>
      answer(`/api/invitations/${token}/decline`, `${PREVIEW}/decline`, who);
    const acceptMine = (id: string, who: Who) =>
      answer(`${MINE}/${id}/accept`, `${MINE_ONE}/accept`, who);
    const declineMine = (id: string, who: Who) =>
      answer(`${MINE}/${id}/decline`, `${MINE_ONE}/decline`, who);
    const mine = (who: Who) => get(MINE, who.headers);

    /** An invite as the tests send it: the address, the role and the teams to hold. */
    type Invite = { email: string; role: string; teamIds?: string[] };

    /** Invites someone to the workspace as `who`, and answers the invite and its link's token. */
    async function invitedTo(
      who: Who,
      workspaceId: string,
      body: Invite = { email: 'cleo@example.test', role: 'member' },
    ) {
      const made = await invited(who, workspaceId, body);
      return { id: made.invitation.id, token: tokenOf(made.link) };
    }

    /** Each team as Dana sees it: its name, who is in it, and the invites it holds. */
    async function teamPlaces(dana: Who, workspaceId: string) {
      return (await teamsSeenBy(dana, workspaceId)).map((team) => [
        team.name,
        team.memberIds,
        team.invitationIds,
      ]);
    }

    async function membersRows(workspaceId: string) {
      return db()
        .select({ userId: schema.member.userId, role: schema.member.role })
        .from(schema.member)
        .where(eq(schema.member.organizationId, workspaceId));
    }

    const closedAs = (state: string) => ({
      status: 410,
      body: { error: 'invitation_closed', state },
    });
    const notFound = { status: 404, body: { error: 'invitation_not_found' } };
    const forAnother = {
      status: 403,
      body: { error: 'invitation_for_another_email', invitedEmail: 'c…@example.test' },
    };

    it('shows a signed-out holder what the invite is', async () => {
      const { dana, workspaceId } = await acme();
      const { token } = await invitedTo(dana, workspaceId, {
        email: 'cleo@example.test',
        role: 'admin',
      });

      expect(await preview(token)).toEqual({
        status: 200,
        body: {
          state: 'pending',
          workspace: { name: 'Acme', icon: null },
          senderName: 'Dana Ortiz',
          role: 'admin',
          invitedEmail: 'c…@example.test',
          forYou: null,
        },
      });
      // Signed in, it says whether the invite is for them.
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');
      const bob = await signIn('bob@example.test', 'Bob Diaz');
      expect((await preview(token, cleo.headers)).body.forYou).toBe(true);
      expect((await preview(token, bob.headers)).body.forYou).toBe(false);
    });

    it('answers 404 for an unknown token', async () => {
      expect(await preview('no-invite-has-this-token')).toEqual(notFound);
      const bob = await signIn('bob@example.test', 'Bob Diaz');
      expect(await acceptLink('no-invite-has-this-token', bob)).toEqual(notFound);
      expect(await declineLink('no-invite-has-this-token', bob)).toEqual(notFound);
      expect(await acceptMine('no-such-invite', bob)).toEqual(notFound);
      expect(await declineMine('no-such-invite', bob)).toEqual(notFound);
    });

    it('is 401 signed out, and refuses another site, on every change', async () => {
      const anyone = { personId: 'nobody', headers: new Headers() };
      const signedOut = { status: 401, body: { error: 'signed_out' } };
      expect(await acceptLink('token', anyone)).toEqual(signedOut);
      expect(await declineLink('token', anyone)).toEqual(signedOut);
      expect(await acceptMine('inv', anyone)).toEqual(signedOut);
      expect(await declineMine('inv', anyone)).toEqual(signedOut);
      expect(await mine(anyone)).toEqual(signedOut);

      const { dana, workspaceId } = await acme();
      const { token, id } = await invitedTo(dana, workspaceId);
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');
      const elsewhere = fromBrowser(cleo.headers);
      elsewhere.set('origin', 'http://localhost:6666');
      const badOrigin = { status: 403, body: { error: 'bad_origin' } };
      expect(
        await answer(`/api/invitations/${token}/accept`, `${PREVIEW}/accept`, cleo, elsewhere),
      ).toEqual(badOrigin);
      expect(await answer(`${MINE}/${id}/decline`, `${MINE_ONE}/decline`, cleo, elsewhere)).toEqual(
        badOrigin,
      );
      expect((await storedInvitations()).map((row) => row.status)).toEqual(['pending']);
    });

    it('lands a first-time invitee in the workspace with the invited role and teams', async () => {
      const { dana, lee, sam, workspaceId } = await acme();
      const platform = await makeTeam(dana, workspaceId, 'Platform');
      await makeTeam(dana, workspaceId, 'Design');
      const { id, token } = await invitedTo(dana, workspaceId, {
        email: 'cleo@example.test',
        role: 'admin',
        teamIds: [platform],
      });
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');
      expect((await get('/api/me', cleo.headers)).body.workspace).toBeNull();

      const accepted = await acceptLink(token, cleo);

      const acmeAsCleo = {
        id: workspaceId,
        name: 'Acme',
        slug: 'acme',
        region: 'eu',
        role: 'admin',
        icon: null,
        canManage: true,
      };
      expect(accepted).toEqual({ status: 200, body: { workspace: acmeAsCleo } });
      expect((await get('/api/me', cleo.headers)).body.workspace).toEqual(acmeAsCleo);
      const members = (await get('/api/me/workspace/members', cleo.headers)).body.members.map(
        (member: { id: string; role: string }) => [member.id, member.role],
      );
      // Who joined first is a second's matter here (`addMember` writes Lee and Sam a second on).
      expect(members).toHaveLength(4);
      expect(members).toEqual(
        expect.arrayContaining([
          [dana.personId, 'owner'],
          [lee.personId, 'admin'],
          [sam.personId, 'member'],
          [cleo.personId, 'admin'],
        ]),
      );
      expect(await teamPlaces(dana, workspaceId)).toEqual([
        ['General', [dana.personId, cleo.personId], []],
        ['Design', [], []],
        ['Platform', [cleo.personId], []],
      ]);
      expect(await heldTeams()).toEqual([]);
      expect((await storedInvitations()).find((row) => row.id === id)?.status).toBe('accepted');
      expect((await invitations(dana, workspaceId)).body.invitations).toEqual([]);
      // Her page now works in the workspace: company's routes take her as a member.
      expect((await teamsSeenBy({ ...cleo }, workspaceId)).map((team) => team.name)).toEqual([
        'General',
        'Design',
        'Platform',
      ]);
    });

    it('accepts whatever the case of the address', async () => {
      const { dana, workspaceId } = await acme();
      const { token } = await invitedTo(dana, workspaceId, {
        email: 'Cleo@Acme.Example',
        role: 'member',
      });
      const cleo = await signIn('cleo@acme.example', 'Cleo Wu');

      expect((await preview(token, cleo.headers)).body.forYou).toBe(true);
      expect(await acceptLink(token, cleo)).toMatchObject({
        status: 200,
        body: { workspace: { id: workspaceId, role: 'member' } },
      });
    });

    it('refuses another address and an unverified one, and writes nothing', async () => {
      const { dana, workspaceId } = await acme();
      const platform = await makeTeam(dana, workspaceId, 'Platform');
      const { id, token } = await invitedTo(dana, workspaceId, {
        email: 'cleo@example.test',
        role: 'member',
        teamIds: [platform],
      });
      const bob = await signIn('bob@example.test', 'Bob Diaz');
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');
      await db()
        .update(schema.user)
        .set({ emailVerified: false })
        .where(eq(schema.user.id, cleo.personId));
      const members = await membersRows(workspaceId);
      const stored = await storedInvitations();

      for (const who of [bob, cleo]) {
        expect(await acceptLink(token, who)).toEqual(forAnother);
        expect(await declineLink(token, who)).toEqual(forAnother);
        expect(await acceptMine(id, who)).toEqual(forAnother);
        expect(await declineMine(id, who)).toEqual(forAnother);
        expect((await get('/api/me', who.headers)).body.workspace).toBeNull();
      }
      expect((await preview(token, cleo.headers)).body.forYou).toBe(false);
      expect(await membersRows(workspaceId)).toEqual(members);
      expect(await storedInvitations()).toEqual(stored);
      expect(await heldTeams()).toEqual([{ invitationId: id, teamId: platform }]);
    });

    it('refuses a revoked, declined or expired invite', async () => {
      const { dana, workspaceId } = await acme();
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');

      const revoked = await invitedTo(dana, workspaceId);
      expect((await revoke(revoked.id, dana, workspaceId)).status).toBe(204);
      expect(await acceptLink(revoked.token, cleo)).toEqual(closedAs('revoked'));
      expect(await declineLink(revoked.token, cleo)).toEqual(closedAs('revoked'));
      expect((await preview(revoked.token)).body.state).toBe('revoked');

      const declined = await invitedTo(dana, workspaceId);
      expect(await declineLink(declined.token, cleo)).toEqual({ status: 204, body: undefined });
      expect(await acceptLink(declined.token, cleo)).toEqual(closedAs('declined'));
      expect(await acceptMine(declined.id, cleo)).toEqual(closedAs('declined'));

      const expired = await invitedTo(dana, workspaceId);
      await db()
        .update(schema.invitation)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.invitation.id, expired.id));
      expect(await acceptLink(expired.token, cleo)).toEqual(closedAs('expired'));
      expect(await declineMine(expired.id, cleo)).toEqual(closedAs('expired'));
      expect((await preview(expired.token)).body.state).toBe('expired');

      expect((await membersRows(workspaceId)).map((row) => row.userId)).not.toContain(
        cleo.personId,
      );
      expect((await get('/api/me', cleo.headers)).body.workspace).toBeNull();
    });

    it('stops the earlier link once a new one is made', async () => {
      const { dana, workspaceId } = await acme();
      const first = await invitedTo(dana, workspaceId);
      const linked = await newLink(first.id, dana, workspaceId);
      expect(linked.status).toBe(200);
      const second = tokenOf(linked.body.link);
      const resent = await resend(first.id, dana, workspaceId);
      expect(resent.status).toBe(200);
      const third = tokenOf(resent.body.link);
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');

      for (const earlier of [first.token, second]) {
        expect(await preview(earlier)).toEqual(notFound);
        expect(await acceptLink(earlier, cleo)).toEqual(notFound);
        expect(await declineLink(earlier, cleo)).toEqual(notFound);
      }
      expect((await storedInvitations()).map((row) => row.status)).toEqual(['pending']);
      expect((await acceptLink(third, cleo)).status).toBe(200);
    });

    it('refuses an invite whose sender was removed until an admin resends it', async () => {
      const { dana, lee, workspaceId } = await acme();
      const fromLee = await invitedTo(lee, workspaceId);
      const removed = await fromPage(
        'DELETE',
        `/api/me/workspace/members/${lee.personId}`,
        '/api/me/workspace/members/{personId}',
        dana,
        workspaceId,
      );
      expect(removed.status).toBe(200);
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');

      expect((await preview(fromLee.token)).body.state).toBe('sender_cannot_grant');
      expect(await acceptLink(fromLee.token, cleo)).toEqual(closedAs('sender_cannot_grant'));
      expect((await mine(cleo)).body.invitations).toEqual([]);

      const resent = await resend(fromLee.id, dana, workspaceId);
      expect(resent.status).toBe(200);
      expect(await acceptLink(tokenOf(resent.body.link), cleo)).toMatchObject({
        status: 200,
        body: { workspace: { id: workspaceId, role: 'member' } },
      });
    });

    it('keeps a removed person out when they use the invite they accepted', async () => {
      const { dana, workspaceId } = await acme();
      const invite = await invitedTo(dana, workspaceId);
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');
      expect((await acceptLink(invite.token, cleo)).status).toBe(200);
      const removed = await fromPage(
        'DELETE',
        `/api/me/workspace/members/${cleo.personId}`,
        '/api/me/workspace/members/{personId}',
        dana,
        workspaceId,
      );
      expect(removed.status).toBe(200);
      const again = { personId: cleo.personId, headers: await signInAgain(cleo.personId) };

      expect(await acceptLink(invite.token, again)).toEqual(closedAs('accepted'));
      expect(await acceptMine(invite.id, again)).toEqual(closedAs('accepted'));
      expect((await membersRows(workspaceId)).map((row) => row.userId)).not.toContain(
        cleo.personId,
      );
    });

    it('joins once when accepted twice at the same moment', async () => {
      const { dana, workspaceId } = await acme();
      const { token } = await invitedTo(dana, workspaceId);
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');
      const otherTab = { personId: cleo.personId, headers: cleo.headers };

      const [one, two] = await Promise.all([acceptLink(token, cleo), acceptLink(token, otherTab)]);

      expect(one.status).toBe(200);
      expect(two).toEqual(one);
      expect(
        (await membersRows(workspaceId)).filter((row) => row.userId === cleo.personId),
      ).toEqual([{ userId: cleo.personId, role: 'member' }]);
      const [general] = await teamPlaces(dana, workspaceId);
      expect(general).toEqual(['General', [dana.personId, cleo.personId], []]);
    });

    it('gives a returning person only their new places', async () => {
      const { dana, workspaceId } = await acme();
      const platform = await makeTeam(dana, workspaceId, 'Platform');
      const design = await makeTeam(dana, workspaceId, 'Design');
      const ops = await makeTeam(dana, workspaceId, 'Ops');
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');
      const first = await invitedTo(dana, workspaceId, {
        email: 'cleo@example.test',
        role: 'member',
        teamIds: [platform],
      });
      expect((await acceptLink(first.token, cleo)).status).toBe(200);
      const removed = await fromPage(
        'DELETE',
        `/api/me/workspace/members/${cleo.personId}`,
        '/api/me/workspace/members/{personId}',
        dana,
        workspaceId,
      );
      expect(removed.status).toBe(200);
      // Left over from before, as a place written as she was removed could be.
      await harness.db.company
        .insert(teamMembers)
        .values({ workspaceId, teamId: design, personId: cleo.personId });
      await harness.db.company.insert(slackPersonLinks).values({
        workspaceId,
        slackTeamId: 'T-ACME',
        slackUserId: 'U-CLEO',
        personId: cleo.personId,
        linkedAt: new Date(),
      });

      const again = await invitedTo(dana, workspaceId, {
        email: 'cleo@example.test',
        role: 'admin',
        teamIds: [ops],
      });
      expect((await acceptLink(again.token, cleo)).body.workspace.role).toBe('admin');

      expect(await teamPlaces(dana, workspaceId)).toEqual([
        ['General', [dana.personId, cleo.personId], []],
        ['Design', [], []],
        ['Ops', [cleo.personId], []],
        ['Platform', [], []],
      ]);
      expect(
        await harness.db.company
          .select({ personId: slackPersonLinks.personId })
          .from(slackPersonLinks)
          .where(eq(slackPersonLinks.workspaceId, workspaceId)),
      ).toEqual([]);
    });

    it('lists my invites and accepts and declines them by id', async () => {
      const { dana, workspaceId } = await acme();
      const pat = await signIn('pat@sprocket.test', 'Pat Lee');
      const sprocket = await makeWorkspace(pat.headers, { name: 'Sprocket', slug: 'sprocket' });
      const toAcme = await invitedTo(dana, workspaceId, {
        email: 'cleo@example.test',
        role: 'admin',
      });
      const toSprocket = await invitedTo(pat, sprocket.id);
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');

      const listed = await mine(cleo);
      expect(listed.status).toBe(200);
      expect(
        listed.body.invitations.map((each: { expiresAt: string }) => ({
          ...each,
          expiresAt: typeof each.expiresAt,
        })),
      ).toEqual([
        {
          id: toSprocket.id,
          workspace: { name: 'Sprocket', icon: null },
          senderName: 'Pat Lee',
          role: 'member',
          expiresAt: 'string',
        },
        {
          id: toAcme.id,
          workspace: { name: 'Acme', icon: null },
          senderName: 'Dana Ortiz',
          role: 'admin',
          expiresAt: 'string',
        },
      ]);
      // Nobody else sees them.
      expect((await mine(dana)).body.invitations).toEqual([]);

      expect(await acceptMine(toAcme.id, cleo)).toMatchObject({
        status: 200,
        body: { workspace: { id: workspaceId, role: 'admin' } },
      });
      expect(await declineMine(toSprocket.id, cleo)).toEqual({ status: 204, body: undefined });
      expect(await mine(cleo)).toEqual({ status: 200, body: { invitations: [] } });
      expect((await get('/api/me', cleo.headers)).body.workspace.id).toBe(workspaceId);
      const statuses = (await storedInvitations()).map((row) => [row.id, row.status]);
      expect(statuses).toHaveLength(2);
      expect(statuses).toEqual(
        expect.arrayContaining([
          [toAcme.id, 'accepted'],
          [toSprocket.id, 'rejected'],
        ]),
      );
    });

    it("refuses someone else's invite by id", async () => {
      const { dana, workspaceId } = await acme();
      const { id } = await invitedTo(dana, workspaceId);
      const bob = await signIn('bob@example.test', 'Bob Diaz');

      expect(await acceptMine(id, bob)).toEqual(forAnother);
      expect(await declineMine(id, bob)).toEqual(forAnother);
      expect((await storedInvitations()).map((row) => row.status)).toEqual(['pending']);
    });

    it('declines, and the team forgets the invite', async () => {
      const { dana, workspaceId } = await acme();
      const platform = await makeTeam(dana, workspaceId, 'Platform');
      const { id, token } = await invitedTo(dana, workspaceId, {
        email: 'cleo@example.test',
        role: 'member',
        teamIds: [platform],
      });
      expect(await teamPlaces(dana, workspaceId)).toEqual([
        ['General', [dana.personId], []],
        ['Platform', [], [id]],
      ]);
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');

      expect(await declineLink(token, cleo)).toEqual({ status: 204, body: undefined });

      expect(await teamPlaces(dana, workspaceId)).toEqual([
        ['General', [dana.personId], []],
        ['Platform', [], []],
      ]);
      expect(await heldTeams()).toEqual([]);
      expect((await storedInvitations()).map((row) => row.status)).toEqual(['rejected']);
      expect(await invitations(dana, workspaceId)).toEqual({
        status: 200,
        body: { invitations: [] },
      });
      expect((await preview(token)).body.state).toBe('declined');
      expect((await get('/api/me', cleo.headers)).body.workspace).toBeNull();
    });

    it("rolls the acceptance back when company's side throws", async () => {
      const log = logged();
      const joining = membershipChanges.onJoined;
      if (!joining) throw new Error('The composition hands company no joining.');
      vi.spyOn(
        membershipChanges as Required<typeof membershipChanges>,
        'onJoined',
      ).mockImplementation(async (tx, ids) => {
        await joining(tx, ids);
        throw new Error('The company part could not take them in.');
      });
      await restart({});
      const { dana, workspaceId } = await acme();
      const platform = await makeTeam(dana, workspaceId, 'Platform');
      const { id, token } = await invitedTo(dana, workspaceId, {
        email: 'cleo@example.test',
        role: 'member',
        teamIds: [platform],
      });
      const cleo = await signIn('cleo@example.test', 'Cleo Wu');

      const response = await harness.app.request(`/api/invitations/${token}/accept`, {
        method: 'POST',
        headers: fromBrowser(cleo.headers),
      });

      expect(response.status).toBe(500);
      expect(log()).toContain('The company part could not take them in.');
      expect((await membersRows(workspaceId)).map((row) => row.userId)).not.toContain(
        cleo.personId,
      );
      expect((await storedInvitations()).map((row) => row.status)).toEqual(['pending']);
      expect(await heldTeams()).toEqual([{ invitationId: id, teamId: platform }]);
      expect((await get('/api/me', cleo.headers)).body.workspace).toBeNull();
    });
  });
});

describe('PUT /api/me/workspace/icon', () => {
  const path = '/api/me/workspace/icon';

  it('is 401 signed out', async () => {
    expect(await send('PUT', path, { icon: 'rocket' })).toEqual({
      status: 401,
      body: { error: 'signed_out' },
    });
  });

  it('is 409 with no workspace open', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    expect(await send('PUT', path, { icon: 'rocket' }, shows(dana.headers, 'w1'))).toEqual({
      status: 409,
      body: { error: 'no_active_workspace' },
    });
  });

  it("sets the active workspace's icon for its owner, and every answer then wears it", async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const page = shows(dana.headers, workspace.id);
    expect(workspace).toMatchObject({ icon: null, canManage: true });

    const set = await send('PUT', path, { icon: 'emoji-fox' }, page);
    expect(set).toEqual({ status: 200, body: { ...workspace, icon: 'emoji-fox' } });
    expect((await get('/api/me', dana.headers)).body.workspace).toEqual(set.body);
    expect((await get('/api/workspaces', dana.headers)).body.workspaces).toEqual([set.body]);
    expect(await storedWorkspaces()).toEqual([
      { id: workspace.id, name: 'Acme', slug: 'acme', region: 'eu' },
    ]);
  });

  it('takes the icon off with null', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const page = shows(dana.headers, workspace.id);
    await send('PUT', path, { icon: 'rocket' }, page);
    expect(await send('PUT', path, { icon: null }, page)).toEqual({
      status: 200,
      body: { ...workspace, icon: null },
    });
  });

  it('refuses an icon outside the set, and a body of the wrong shape', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const page = shows(dana.headers, workspace.id);
    for (const icon of ['', 'unicorn', 'https://example.test/logo.png']) {
      expect(await send('PUT', path, { icon }, page)).toEqual({
        status: 400,
        body: { error: 'icon_unknown' },
      });
    }
    for (const body of [{}, { icon: 7 }]) {
      expect(await send('PUT', path, body, page)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
  });

  it('refuses an icon change from a page that shows another workspace', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const a = await makeWorkspace(dana.headers);
    const b = await makeWorkspace(dana.headers, { name: 'Sprocket', slug: 'sprocket' });
    // The session is now active on B; the page still shows A.
    expect(await send('PUT', path, { icon: 'rocket' }, shows(dana.headers, a.id))).toEqual({
      status: 409,
      body: { error: 'workspace_switched' },
    });
    const mine = (await get('/api/workspaces', dana.headers)).body.workspaces;
    expect(mine.map((w: { id: string; icon: unknown }) => [w.id, w.icon])).toEqual([
      [a.id, null],
      [b.id, null],
    ]);
  });

  it('refuses an icon change without the workspace header', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    await makeWorkspace(dana.headers);
    expect(await send('PUT', path, { icon: 'rocket' }, dana.headers)).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
  });

  it('is 403 for a member, who may see the icon but not change it', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const page = shows(dana.headers, workspace.id);
    await send('PUT', path, { icon: 'leaf' }, page);
    const lee = await signIn('lee@acme.test', 'Lee Park');
    await addMember(workspace.id, lee.personId, 'member');
    await send('PUT', '/api/me/workspace', { workspaceId: workspace.id }, lee.headers);

    expect((await get('/api/me', lee.headers)).body.workspace).toMatchObject({
      icon: 'leaf',
      role: 'member',
      canManage: false,
    });
    expect(await send('PUT', path, { icon: 'moon' }, shows(lee.headers, workspace.id))).toEqual({
      status: 403,
      body: { error: 'not_allowed' },
    });
    expect((await get('/api/me', dana.headers)).body.workspace.icon).toBe('leaf');
  });

  it('is 403 for a session whose workspace the person has left', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const page = shows(dana.headers, workspace.id);
    await db().delete(schema.member).where(eq(schema.member.organizationId, workspace.id));
    expect(await send('PUT', path, { icon: 'moon' }, page)).toEqual({
      status: 403,
      body: { error: 'not_a_member' },
    });
  });

  it('reads a logo it did not write as no icon', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    await db()
      .update(schema.organization)
      .set({ logo: 'https://example.test/logo.png' })
      .where(eq(schema.organization.id, workspace.id));
    expect((await get('/api/me', dana.headers)).body.workspace.icon).toBeNull();
  });
});

describe('a person’s preferences', () => {
  const path = '/api/me/preferences';
  const themePath = '/api/me/preferences/theme';

  it('are 401 signed out, read or changed', async () => {
    expect(await get(path)).toEqual({ status: 401, body: { error: 'signed_out' } });
    expect(await send('PUT', themePath, { theme: 'dark' })).toEqual({
      status: 401,
      body: { error: 'signed_out' },
    });
  });

  it('follow the computer until the person chooses, with no workspace open', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    expect(await get(path, dana.headers)).toEqual({ status: 200, body: { theme: 'system' } });
  });

  it('keep the theme chosen on the account, for every session of the person’s alone', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const lee = await signIn('lee@sprocket.test', 'Lee Park');
    expect(await send('PUT', themePath, { theme: 'dark' }, dana.headers)).toEqual({
      status: 200,
      body: { theme: 'dark' },
    });
    expect(await send('PUT', themePath, { theme: 'light' }, dana.headers)).toEqual({
      status: 200,
      body: { theme: 'light' },
    });
    // Another browser of hers follows; someone else's account does not.
    expect((await get(path, await signInAgain(dana.personId))).body).toEqual({ theme: 'light' });
    expect((await get(path, lee.headers)).body).toEqual({ theme: 'system' });
  });

  it('are the person’s in every workspace, and take no workspace header', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const acmeWorkspace = await makeWorkspace(dana.headers);
    await makeWorkspace(dana.headers, { name: 'Sprocket', slug: 'sprocket' });
    // A page still showing Acme, which another tab switched away from, changes the theme alike.
    expect(
      await send('PUT', themePath, { theme: 'dark' }, shows(dana.headers, acmeWorkspace.id)),
    ).toEqual({ status: 200, body: { theme: 'dark' } });
    expect((await get(path, dana.headers)).body).toEqual({ theme: 'dark' });
  });

  it('refuse a theme outside the three, and a body of the wrong shape, keeping what was', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    await send('PUT', themePath, { theme: 'dark' }, dana.headers);
    for (const theme of ['', 'Dark', 'sepia']) {
      expect(await send('PUT', themePath, { theme }, dana.headers)).toEqual({
        status: 400,
        body: { error: 'theme_unknown' },
      });
    }
    for (const body of [{}, { theme: 7 }, { theme: null }]) {
      expect(await send('PUT', themePath, body, dana.headers)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    expect((await get(path, dana.headers)).body).toEqual({ theme: 'dark' });
  });

  it('refuse a change from anywhere but the web app', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const headers = fromBrowser(dana.headers);
    headers.set('origin', 'http://localhost:3000');
    const response = await harness.app.request(themePath, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ theme: 'dark' }),
    });
    expect(await answerOf('PUT', themePath, response)).toEqual({
      status: 403,
      body: { error: 'bad_origin' },
    });
    expect((await get(path, dana.headers)).body).toEqual({ theme: 'system' });
  });
});

describe('the front door', () => {
  it('answers 404 for a path no route serves, whoever asks', async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    for (const headers of [undefined, dana.headers]) {
      expect((await harness.app.request('/api/nowhere', { headers })).status).toBe(404);
    }
    const sent = await harness.app.request('/api/nowhere', {
      method: 'POST',
      headers: fromBrowser(dana.headers),
      body: '{}',
    });
    expect(sent.status).toBe(404);
  });

  it('refuses a change from another origin before it reaches any route, a missing one too', async () => {
    for (const origin of ['http://localhost:3000', 'https://sprocket.test', null]) {
      const headers = fromBrowser();
      if (origin === null) headers.delete('origin');
      else headers.set('origin', origin);
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const response = await harness.app.request('/api/nowhere', { method, headers });
        expect(response.status, `${method} from ${origin}`).toBe(403);
        expect(await response.json()).toEqual({ error: 'bad_origin' });
      }
    }
    // A read is no change, from anywhere.
    const read = await harness.app.request('/api/health', {
      headers: { origin: 'http://localhost:3000' },
    });
    expect(read.status).toBe(200);
  });

  it('refuses a cross-site change to a company route, though it carries a valid session', async () => {
    const owner = await harness.member('owner');
    for (const origin of ['http://localhost:3000', 'null', null]) {
      const headers = new Headers(owner.headers);
      if (origin === null) headers.delete('origin');
      else headers.set('origin', origin);
      for (const path of ['/api/teams', '/api/factories', '/api/cloud-sessions']) {
        const response = await harness.app.request(path, {
          method: 'POST',
          headers,
          body: JSON.stringify({ name: 'Design' }),
        });
        expect(await answerOf('POST', path, response), `POST ${path} from ${origin}`).toEqual({
          status: 403,
          body: { error: 'bad_origin' },
        });
      }
    }
    // Nothing was made: the workspace still has its first team alone.
    const listed = await get('/api/teams', owner.headers);
    expect(listed.body.teams.map((team: { name: string }) => team.name)).toEqual(['General']);
    // From the web app, the same change goes through.
    const made = await harness.app.request('/api/teams', {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({ name: 'Design' }),
    });
    expect(made.status).toBe(201);
  });

  it("leaves every route under /api/auth/ to Better Auth's own origin check", async () => {
    // Better Auth's check is its own, and off while NODE_ENV is test (its default), so what it
    // does with these is not this suite's to see: only that Consola's never answers for it.
    for (const origin of ['http://localhost:3000', null]) {
      const headers = fromBrowser();
      if (origin === null) headers.delete('origin');
      else headers.set('origin', origin);
      const started = await harness.app.request('/api/auth/sign-in/social', {
        method: 'POST',
        headers,
        body: JSON.stringify({ provider: 'google', callbackURL: '/', errorCallbackURL: '/' }),
      });
      expect(started.status, `from ${origin}`).toBe(200);
      expect(await started.json()).toMatchObject({ url: expect.any(String) });
    }
    // A path that only starts like it is no route of Better Auth's, and is guarded.
    const lookalike = fromBrowser();
    lookalike.set('origin', 'http://localhost:3000');
    const refused = await harness.app.request('/api/authority', {
      method: 'POST',
      headers: lookalike,
      body: '{}',
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'bad_origin' });
  });

  it('serves none of the routes that connected the two apps', async () => {
    for (const [method, path] of [
      ['POST', '/api/cell-token'],
      ['GET', '/api/cell-token/keys'],
      ['POST', '/api/github/tokens'],
      ['POST', '/api/github/events'],
      ['POST', '/api/outbox'],
    ] as const) {
      const response = await harness.app.request(path, {
        method,
        headers: fromBrowser(),
        ...(method === 'POST' ? { body: '{}' } : {}),
      });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
  });
});

describe('routes', () => {
  it('are these, and no other', () => {
    // A route with middleware or a body schema is one entry per handler in its chain.
    expect([
      ...new Set(harness.app.routes.map((route) => `${route.method} ${route.path}`)),
    ]).toEqual([
      'ALL /api/*',
      'ALL /api/auth/*',
      'GET /api/sign-in/methods',
      'GET /api/me',
      'PUT /api/me/workspace',
      'PUT /api/me/workspace/icon',
      'GET /api/me/preferences',
      'PUT /api/me/preferences/theme',
      'GET /api/me/workspace/members',
      'PATCH /api/me/workspace/members/:personId',
      'DELETE /api/me/workspace/members/:personId',
      'POST /api/me/workspace/leave',
      'GET /api/me/workspace/invitations',
      'POST /api/me/workspace/invitations',
      'POST /api/me/workspace/invitations/:invitationId/resend',
      'POST /api/me/workspace/invitations/:invitationId/link',
      'DELETE /api/me/workspace/invitations/:invitationId',
      'GET /api/invitations/:token',
      'POST /api/invitations/:token/accept',
      'POST /api/invitations/:token/decline',
      'GET /api/me/invitations',
      'POST /api/me/invitations/:invitationId/accept',
      'POST /api/me/invitations/:invitationId/decline',
      'GET /api/workspaces',
      'POST /api/workspaces',
      'GET /api/teams',
      'POST /api/teams',
      'PATCH /api/teams/:teamId',
      'DELETE /api/teams/:teamId',
      'PUT /api/teams/:teamId/members/:personId',
      'DELETE /api/teams/:teamId/members/:personId',
      'GET /api/factories',
      'POST /api/factories',
      'GET /api/factories/:factoryId',
      'PATCH /api/factories/:factoryId',
      'PUT /api/factories/:factoryId/star',
      'DELETE /api/factories/:factoryId/star',
      'GET /api/factories/:factoryId/versions/:version',
      'POST /api/factories/:factoryId/versions',
      'GET /api/factory-templates',
      'GET /api/runs',
      'GET /api/runs/:runId',
      'GET /api/cloud-sessions/options',
      'POST /api/cloud-sessions',
      'GET /api/cloud-sessions',
      'GET /api/cloud-sessions/:sessionId',
      'GET /api/cloud-sessions/:sessionId/record',
      'POST /api/cloud-sessions/:sessionId/stop',
      'POST /api/cloud-sessions/:sessionId/pass',
      'POST /api/cloud-sessions/:sessionId/app-documents/:attachmentId/address',
      'GET /api/cloud-sessions/:sessionId/links',
      'PUT /api/cloud-sessions/:sessionId/links/:port/scope',
      'POST /api/cloud-sessions/:sessionId/links/:port/address',
      'POST /api/factories/:factoryId/sessions',
      'GET /api/connections',
      'POST /api/connections/github/install',
      'GET /api/github/callback',
      'GET /api/connections/github/choice',
      'POST /api/connections/github/choice',
      'DELETE /api/connections/github/installations/:installationId',
      'POST /api/github/webhooks',
      'GET /api/factories/:factoryId/slack',
      'PUT /api/factories/:factoryId/slack/credentials',
      'POST /api/factories/:factoryId/slack/install',
      'DELETE /api/factories/:factoryId/slack',
      'GET /api/slack/oauth/callback',
      'GET /api/slack/link-requests/:token',
      'POST /api/slack/link-requests/:token',
      'GET /api/slack/links',
      'DELETE /api/slack/links/:linkId',
      'POST /api/slack/events/:factoryId',
      'GET /api/mcp-connections',
      'POST /api/mcp-connections',
      'PATCH /api/mcp-connections/:connectionId',
      'PUT /api/mcp-connections/:connectionId/credentials',
      'PUT /api/mcp-connections/:connectionId/grants',
      'POST /api/mcp-connections/:connectionId/check',
      'DELETE /api/mcp-connections/:connectionId',
      'GET /api/factories/:factoryId/mcp-connections',
      'POST /api/mcp-connections/sign-in-options',
      'POST /api/mcp-connections/:connectionId/sign-in',
      'GET /api/mcp-connections/oauth/callback',
      'GET /api/mcp-connections/oauth/client-metadata.json',
      'GET /api/plugins',
      'GET /api/plugins/available',
      'POST /api/plugin-links',
      'GET /api/plugin-sources/:sourceId',
      'POST /api/plugin-sources/:sourceId/sync',
      'DELETE /api/plugin-sources/:sourceId',
      'POST /api/plugin-sources/:sourceId/plugins/:name/read',
      'GET /api/plugin-sources/:sourceId/plugins/:name',
      'POST /api/plugin-sources/:sourceId/plugins/:name/install',
      'GET /api/plugins/:installId',
      'GET /api/plugins/:installId/update',
      'POST /api/plugins/:installId/update',
      'DELETE /api/plugins/:installId',
      'GET /api/model-keys',
      'PUT /api/model-keys/:harness',
      'DELETE /api/model-keys/:harness',
      'GET /api/gateway/sessions/:sessionId/route',
      'GET /api/gateway/sessions/:sessionId/app-documents/:attachmentId',
      'GET /api/gateway/sessions/:sessionId/links/:port',
      'POST /api/gateway/sockets/check',
      'POST /api/relay/resolve',
      'POST /api/relay/calls',
      'GET /api/runner/work',
      'POST /api/runner/sessions/:sessionId/claim',
      'POST /api/runner/sessions/:sessionId/renew',
      'POST /api/runner/sessions/:sessionId/update',
      'POST /api/runner/sessions/:sessionId/record/batches',
      'POST /api/runner/sessions/:sessionId/record/seal',
      'POST /api/runner/sessions/:sessionId/release',
      'POST /api/runner/sessions/:sessionId/give-up',
      'GET /api/health',
    ]);
  });

  it("Better Auth's routes that would hand a session its provider tokens are closed", async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    expect(PROVIDER_TOKEN_PATHS).toEqual(['/get-access-token', '/refresh-token', '/account-info']);

    for (const path of PROVIDER_TOKEN_PATHS) {
      for (const method of ['GET', 'POST']) {
        const response = await harness.app.request(`/api/auth${path}`, {
          method,
          headers: fromBrowser(dana.headers),
          body: method === 'POST' ? JSON.stringify({ providerId: 'google' }) : null,
        });
        expect(response.status, `${method} ${path}`).toBe(404);
      }
    }
  });

  it("every one of Better Auth's organisation routes is closed", async () => {
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers);
    const paths = closedPaths(organization());
    // Among them the routes that would make, change, delete, switch or join a workspace.
    expect(paths).toEqual(
      expect.arrayContaining([
        '/organization/create',
        '/organization/update',
        '/organization/delete',
        '/organization/set-active',
        '/organization/list',
        '/organization/invite-member',
        '/organization/accept-invitation',
      ]),
    );

    for (const path of paths) {
      for (const method of ['GET', 'POST']) {
        const response = await harness.app.request(`/api/auth${path}`, {
          method,
          headers: fromBrowser(dana.headers),
          ...(method === 'POST'
            ? { body: JSON.stringify({ organizationId: workspace.id, data: { region: 'us' } }) }
            : {}),
        });
        expect(response.status, `${method} ${path}`).toBe(404);
      }
    }
    expect(await storedWorkspaces()).toEqual([
      { id: workspace.id, name: 'Acme', slug: 'acme', region: 'eu' },
    ]);
  });
});

describe('regions', () => {
  it('a workspace is in the region it was made in, and no route moves it', async () => {
    await restart({ REGION: 'us' });
    const dana = await signIn('dana@acme.test', 'Dana Ortiz');
    const workspace = await makeWorkspace(dana.headers, acme);
    expect(workspace.region).toBe('us');

    // Every route that takes a body, given a region: none of them moves the workspace.
    await send('POST', '/api/workspaces', { ...acme, region: 'eu' }, dana.headers);
    await send(
      'PUT',
      '/api/me/workspace',
      { workspaceId: workspace.id, region: 'eu' },
      dana.headers,
    );
    await send(
      'PUT',
      '/api/me/workspace/icon',
      { icon: 'emoji-rocket', region: 'eu', name: 'Moved', slug: 'moved' },
      shows(dana.headers, workspace.id),
    );
    await harness.app.request('/api/auth/update-session', {
      method: 'POST',
      headers: fromBrowser(dana.headers),
      body: JSON.stringify({ activeOrganizationId: 'elsewhere', region: 'eu' }),
    });

    expect(await storedWorkspaces()).toEqual([
      { id: workspace.id, name: 'Acme', slug: 'acme', region: 'us' },
    ]);
    expect((await get('/api/me', dana.headers)).body.workspace).toEqual({
      ...workspace,
      icon: 'emoji-rocket',
    });
  });
});

// A workspace whose rows were written straight into the tables, as the one organisation from
// before workspaces was, and as a member is added until a route adds one (project 3).
describe('a workspace written straight into the tables', () => {
  async function writtenWorkspace() {
    const dana = await test.saveUser(
      test.createUser({ email: 'dana@sprocket.test', name: 'Dana Ortiz', emailVerified: true }),
    );
    const lee = await test.saveUser(
      test.createUser({ email: 'lee@sprocket.test', name: 'Lee Park', emailVerified: true }),
    );
    await db()
      .insert(schema.organization)
      .values({
        id: 'sprocket-org',
        name: 'Sprocket',
        slug: 'sprocket',
        region: 'eu',
        createdAt: new Date('2026-11-21'),
      });
    await db()
      .insert(schema.member)
      .values([
        {
          id: 'm-dana',
          organizationId: 'sprocket-org',
          userId: dana.id,
          role: 'owner',
          createdAt: new Date('2026-11-21T10:00:00Z'),
        },
        {
          id: 'm-lee',
          organizationId: 'sprocket-org',
          userId: lee.id,
          role: 'member',
          createdAt: new Date('2026-11-21T11:00:00Z'),
        },
      ]);
    return { dana, lee };
  }

  const sprocket = { id: 'sprocket-org', name: 'Sprocket', slug: 'sprocket', region: 'eu' };

  it('is an ordinary workspace, with its members and their roles', async () => {
    const { dana, lee } = await writtenWorkspace();
    const danaSession = await signInAgain(dana.id);
    const leeSession = await signInAgain(lee.id);

    expect((await get('/api/me', danaSession)).body.workspace).toEqual({
      ...sprocket,
      role: 'owner',
      icon: null,
      canManage: true,
    });
    expect((await get('/api/workspaces', leeSession)).body).toEqual({
      workspaces: [{ ...sprocket, role: 'member', icon: null, canManage: false }],
    });
    expect((await get('/api/me', leeSession)).body.workspace).toEqual({
      ...sprocket,
      role: 'member',
      icon: null,
      canManage: false,
    });
    expect(await storedWorkspaces()).toEqual([sprocket]);
  });

  it('keeps its slug, and nobody new joins it by signing in', async () => {
    await writtenWorkspace();
    const sam = await signIn('sam@sprocket.test', 'Sam Reyes');

    expect(await get('/api/me', sam.headers)).toMatchObject({ body: { workspace: null } });
    expect((await get('/api/workspaces', sam.headers)).body).toEqual({ workspaces: [] });
    expect(
      await send('POST', '/api/workspaces', { name: 'Sprocket', slug: 'sprocket' }, sam.headers),
    ).toEqual({ status: 409, body: { error: 'slug_taken' } });
    expect(await db().select().from(schema.member)).toHaveLength(2);
  });

  it('a member who makes a workspace of their own is in both', async () => {
    const { lee } = await writtenWorkspace();
    const session = await signInAgain(lee.id);
    const own = await makeWorkspace(session, acme);

    expect((await get('/api/workspaces', session)).body).toEqual({
      workspaces: [{ ...sprocket, role: 'member', icon: null, canManage: false }, own],
    });
  });
});

/** The tokens stored for the account a person signs in with through `providerId`, as stored. */
async function storedTokens(providerId: string) {
  const rows = await db()
    .select({
      accessToken: schema.account.accessToken,
      refreshToken: schema.account.refreshToken,
      idToken: schema.account.idToken,
    })
    .from(schema.account)
    .where(eq(schema.account.providerId, providerId));
  expect(rows).toHaveLength(1);
  return rows[0];
}

/** What an account keeps of the tokens its provider handed over: none. */
const NO_TOKENS = { accessToken: null, refreshToken: null, idToken: null };

/** Tokens as an earlier build stored them: in plain text. */
const PLAIN_TOKENS = {
  accessToken: 'ya29.sprocket-plain-access-token',
  refreshToken: '1//sprocket-plain-refresh-token',
  idToken: 'eyJhbGciOiJub25lIn0.sprocket-plain-id-token.',
};

describe('Google sign-in', () => {
  it('starting Google sign-in points Google back at the web origin', async () => {
    const response = await startGoogleSignIn();
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    const google = new URL(url);
    expect(google.hostname).toBe('accounts.google.com');
    expect(google.searchParams.get('redirect_uri')).toBe(`${webOrigin()}/api/auth/callback/google`);
    expect(google.searchParams.get('prompt')).toBe('select_account');
  });

  it('a verified Google email signs a new person in, in no workspace', async () => {
    stubGoogleToken({
      sub: 'google-dana',
      email: 'dana@sprocket.test',
      email_verified: true,
      name: 'Dana Ortiz',
    });
    const back = await returnFromGoogle(await beginGoogleSignIn());

    expect(back.status).toBe(302);
    expect(back.location?.origin).toBe(webOrigin());
    expect(back.location?.searchParams.get('error')).toBeNull();
    const cookie = back.setCookies.map((setCookie) => setCookie.split(';')[0]).join('; ');
    expect(await get('/api/me', new Headers({ cookie }))).toEqual({
      status: 200,
      body: {
        user: {
          id: expect.any(String),
          name: 'Dana Ortiz',
          email: 'dana@sprocket.test',
          image: null,
        },
        workspace: null,
      },
    });
    expect(await db().select().from(schema.member)).toEqual([]);
  });

  it('an unverified Google email goes back to the web app with an error', async () => {
    const signIn = await beginGoogleSignIn();
    stubGoogleToken({
      sub: 'google-sam',
      email: 'sam@sprocket.test',
      email_verified: false,
      name: 'Sam Reyes',
    });

    const { status, location } = await returnFromGoogle(signIn);

    expect(status).toBe(302);
    expect(location?.origin).toBe(webOrigin());
    expect(location?.pathname).toBe('/');
    expect(location?.searchParams.get('error')).toBe('email_not_verified');
    expect(location?.searchParams.get('error_description')).toBe(
      'A verified email address is required.',
    );
    expect(await db().select().from(schema.user)).toEqual([]);
  });

  it('a returning person whose email is no longer verified goes back with an error', async () => {
    const dana = { sub: 'google-dana', email: 'dana@sprocket.test', name: 'Dana Ortiz' };
    stubGoogleToken({ ...dana, email_verified: true });
    const first = await returnFromGoogle(await beginGoogleSignIn());
    expect(first.status).toBe(302);
    expect(first.location?.searchParams.get('error')).toBeNull();
    await db()
      .update(schema.user)
      .set({ emailVerified: false })
      .where(eq(schema.user.email, dana.email));

    stubGoogleToken({ ...dana, email_verified: false });
    const again = await returnFromGoogle(await beginGoogleSignIn());

    expect(again.status).toBe(302);
    expect(again.location?.origin).toBe(webOrigin());
    expect(again.location?.searchParams.get('error')).toBe('email_not_verified');
    expect(await db().select().from(schema.session)).toHaveLength(1);
  });

  describe('during early access', () => {
    beforeEach(async () => {
      await restart({ ALLOWED_EMAIL_DOMAINS: 'sprocket.test' });
    });

    it('signs in an address at an allowed domain', async () => {
      stubGoogleToken({
        sub: 'google-dana',
        email: 'dana@sprocket.test',
        email_verified: true,
        name: 'Dana Ortiz',
      });
      const back = await returnFromGoogle(await beginGoogleSignIn());

      expect(back.status).toBe(302);
      expect(back.location?.searchParams.get('error')).toBeNull();
      expect(await db().select().from(schema.session)).toHaveLength(1);
    });

    it('sends any other domain back to the web app saying why, and makes no account', async () => {
      const signIn = await beginGoogleSignIn();
      stubGoogleToken({
        sub: 'google-sam',
        email: 'sam@example.test',
        email_verified: true,
        name: 'Sam Reyes',
      });

      const { status, location } = await returnFromGoogle(signIn);

      expect(status).toBe(302);
      expect(location?.origin).toBe(webOrigin());
      expect(location?.searchParams.get('error')).toBe('early_access_only');
      expect(await db().select().from(schema.user)).toEqual([]);
      expect(await db().select().from(schema.session)).toEqual([]);
    });

    it('gives an account made before the rule no new session', async () => {
      // Written past Better Auth's hooks, as an account made while every domain was allowed.
      await db().insert(schema.user).values({
        id: 'sam',
        name: 'Sam Reyes',
        email: 'sam@example.test',
        emailVerified: true,
      });
      await expect(test.login({ userId: 'sam' })).rejects.toThrow(
        'Consola Cloud is in early access',
      );
      expect(await db().select().from(schema.session)).toEqual([]);
    });

    it('lets a session open at a domain no longer allowed reach nothing', async () => {
      const dana = await signIn('dana@sprocket.test', 'Dana Ortiz');
      await makeWorkspace(dana.headers);
      expect((await get('/api/me', dana.headers)).status).toBe(200);

      await db()
        .update(schema.user)
        .set({ email: 'dana@example.test' })
        .where(eq(schema.user.id, dana.personId));

      const signedOut = { status: 401, body: { error: 'signed_out' } };
      expect(await get('/api/me', dana.headers)).toEqual(signedOut);
      expect(await get('/api/workspaces', dana.headers)).toEqual(signedOut);
    });
  });

  it('replaying a finished Google sign-in goes back to the web app with an error', async () => {
    stubGoogleToken({
      sub: 'google-dana',
      email: 'dana@sprocket.test',
      email_verified: true,
      name: 'Dana Ortiz',
    });
    const signIn = await beginGoogleSignIn();
    expect((await returnFromGoogle(signIn)).location?.searchParams.get('error')).toBeNull();
    const stateLogged = expectStateLogged();

    const { status, location } = await returnFromGoogle(signIn);

    expect(status).toBe(302);
    expect(location?.origin).toBe(webOrigin());
    expect(location?.pathname).toBe('/');
    expect(location?.searchParams.get('error')).toBe('state_mismatch');
    stateLogged();
  });

  it('an unknown sign-in state goes back to the web app with an error', async () => {
    stubGoogleToken({ sub: 'google-dana', email: 'dana@sprocket.test', email_verified: true });
    const stateLogged = expectStateLogged();

    const { status, location } = await returnFromGoogle({ state: 'not-a-state', cookie: '' });

    expect(status).toBe(302);
    expect(location?.origin).toBe(webOrigin());
    expect(location?.pathname).toBe('/');
    expect(location?.searchParams.get('error')).toBe('state_mismatch');
    expect(await db().select().from(schema.user)).toEqual([]);
    stateLogged();
  });

  it('keeps none of the tokens Google hands over at sign-in', async () => {
    stubGoogleToken({
      sub: 'google-dana',
      email: 'dana@sprocket.test',
      email_verified: true,
      name: 'Dana Ortiz',
    });
    const back = await returnFromGoogle(await beginGoogleSignIn());
    expect(back.location?.searchParams.get('error')).toBeNull();

    expect(await storedTokens('google')).toEqual(NO_TOKENS);
  });

  it('signs a person in again over tokens stored in plain text, or cleared, and keeps none', async () => {
    stubGoogleToken({
      sub: 'google-dana',
      email: 'dana@sprocket.test',
      email_verified: true,
      name: 'Dana Ortiz',
    });
    const first = await returnFromGoogle(await beginGoogleSignIn());
    const me = await get('/api/me', new Headers({ cookie: cookiesOf(first.setCookies) }));

    // As a build before encryption left them, and as the migration that clears them does.
    const empty = { accessToken: null, refreshToken: null, idToken: null };
    for (const before of [PLAIN_TOKENS, empty]) {
      await db().update(schema.account).set(before);
      clientIp = nextClient();

      const again = await returnFromGoogle(await beginGoogleSignIn());

      expect(again.status).toBe(302);
      expect(again.location?.searchParams.get('error')).toBeNull();
      const signedIn = await get('/api/me', new Headers({ cookie: cookiesOf(again.setCookies) }));
      expect(signedIn.body.user.id).toBe(me.body.user.id);
      expect(await storedTokens('google')).toEqual(NO_TOKENS);
    }
    expect(await db().select().from(schema.user)).toHaveLength(1);
  });

  it("Better Auth's own error page sends people to the web app", async () => {
    const response = await harness.app.request('/api/auth/error?error=state_mismatch');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${webOrigin()}/?error=state_mismatch`);
  });
});

/** Every cookie a response set, as `name=value` pairs a browser would send back. */
const cookiesOf = (setCookies: string[]) =>
  setCookies.map((setCookie) => setCookie.split(';')[0]).join('; ');

/** The `Set-Cookie` line for `name` among `setCookies`, or undefined. */
const setCookieNamed = (setCookies: string[], name: string) =>
  setCookies.find((setCookie) => setCookie.startsWith(`${name}=`));

/** The cookie that remembers how a browser last signed in. */
const LAST_SIGN_IN = 'better-auth.last_used_login_method';

/** A client address of its own, so a test that signs in several times is not rate-limited. */
function nextClient(): string {
  clients += 1;
  return `203.0.113.${clients % 250}`;
}

/** A request to Better Auth as the web app's proxy forwards it, from `client`. */
function toAuth(path: string, body: unknown, options: { client?: string; headers?: Headers } = {}) {
  const headers = fromBrowser(options.headers);
  headers.set('x-forwarded-for', options.client ?? nextClient());
  return harness.app.request(`/api/auth${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

/** Stand-ins for GitHub's sign-in app, never real credentials. */
const GITHUB_SIGN_IN = {
  GITHUB_SIGN_IN_CLIENT_ID: 'Ov23liSprocketSignIn',
  GITHUB_SIGN_IN_CLIENT_SECRET: 'sprocket-github-sign-in-secret-0123456789',
};

describe('the ways to sign in', () => {
  it('are Google alone with neither GitHub nor email set up', async () => {
    expect(await get('/api/sign-in/methods')).toEqual({
      status: 200,
      body: { methods: ['google'] },
    });
  });

  it('add GitHub with its sign-in app, and an emailed code with a mailer, in that order', async () => {
    await restart(GITHUB_SIGN_IN, recordingMailer());
    expect(await get('/api/sign-in/methods')).toEqual({
      status: 200,
      body: { methods: ['google', 'github', 'email'] },
    });
    await restart({}, recordingMailer());
    expect((await get('/api/sign-in/methods')).body).toEqual({ methods: ['google', 'email'] });
  });

  it('offers no GitHub sign-in without its sign-in app', async () => {
    const response = await toAuth('/sign-in/social', {
      provider: 'github',
      callbackURL: '/',
      errorCallbackURL: '/',
    });
    expect(response.status).not.toBe(200);
  });

  it('offers no emailed code without a mailer', async () => {
    const response = await toAuth('/email-otp/send-verification-otp', {
      email: 'dana@sprocket.test',
      type: 'sign-in',
    });
    expect(response.status).toBe(404);
  });
});

describe('GitHub sign-in', () => {
  beforeEach(async () => {
    await restart(GITHUB_SIGN_IN);
  });

  type GitHubSignIn = { state: string; cookie: string; client: string };

  /** Starts GitHub sign-in the way the web app does, keeping what the browser brings back. */
  async function beginGitHubSignIn(): Promise<GitHubSignIn> {
    const client = nextClient();
    const started = await toAuth(
      '/sign-in/social',
      { provider: 'github', callbackURL: '/', errorCallbackURL: '/' },
      { client },
    );
    expect(started.status).toBe(200);
    const { url } = (await started.json()) as { url: string };
    return {
      state: new URL(url).searchParams.get('state') ?? '',
      cookie: cookiesOf(started.headers.getSetCookie()),
      client,
    };
  }

  /**
   * GitHub's token endpoint and API, answering for a person with `profile` and `emails`. Anything
   * else the test reaches fails it.
   */
  function stubGitHub(
    profile: Record<string, unknown>,
    emails: Array<{ email: string; primary: boolean; verified: boolean }>,
  ) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith('https://github.com/login/oauth/access_token')) {
        return Response.json({
          access_token: 'sprocket-github-access-token',
          token_type: 'bearer',
          scope: 'read:user,user:email',
        });
      }
      if (url === 'https://api.github.com/user') return Response.json(profile);
      if (url === 'https://api.github.com/user/emails') return Response.json(emails);
      throw new Error(`The test made an unexpected request to ${url}`);
    });
  }

  /** GitHub sending the browser back to the callback: where the browser is sent next. */
  async function returnFromGitHub(signIn: GitHubSignIn) {
    const response = await harness.app.request(
      `/api/auth/callback/github?code=sprocket-code&state=${encodeURIComponent(signIn.state)}`,
      { headers: { cookie: signIn.cookie, 'x-forwarded-for': signIn.client } },
    );
    const location = response.headers.get('location');
    return {
      status: response.status,
      location: location ? new URL(location, webOrigin()) : null,
      setCookies: response.headers.getSetCookie(),
    };
  }

  const dana = {
    id: 4242,
    login: 'dana-ortiz',
    name: 'Dana Ortiz',
    email: null,
    avatar_url: 'https://avatars.githubusercontent.com/u/4242',
  };
  const verified = [{ email: 'dana@sprocket.test', primary: true, verified: true }];

  it('starting GitHub sign-in points GitHub back at the web origin, asking which account', async () => {
    const started = await toAuth('/sign-in/social', {
      provider: 'github',
      callbackURL: '/',
      errorCallbackURL: '/',
    });
    const { url } = (await started.json()) as { url: string };
    const github = new URL(url);
    expect(github.origin).toBe('https://github.com');
    expect(github.pathname).toBe('/login/oauth/authorize');
    expect(github.searchParams.get('client_id')).toBe(GITHUB_SIGN_IN.GITHUB_SIGN_IN_CLIENT_ID);
    expect(github.searchParams.get('redirect_uri')).toBe(`${webOrigin()}/api/auth/callback/github`);
    expect(github.searchParams.get('prompt')).toBe('select_account');
    expect(github.searchParams.get('scope')).toBe('read:user user:email');
  });

  it('a verified primary email signs a new person in, named as on GitHub, in no workspace', async () => {
    stubGitHub(dana, verified);
    const back = await returnFromGitHub(await beginGitHubSignIn());

    expect(back.status).toBe(302);
    expect(back.location?.origin).toBe(webOrigin());
    expect(back.location?.searchParams.get('error')).toBeNull();
    expect(await get('/api/me', new Headers({ cookie: cookiesOf(back.setCookies) }))).toEqual({
      status: 200,
      body: {
        user: {
          id: expect.any(String),
          name: 'Dana Ortiz',
          email: 'dana@sprocket.test',
          image: dana.avatar_url,
        },
        workspace: null,
      },
    });
    expect(await db().select().from(schema.member)).toEqual([]);
  });

  it('remembers that this browser signed in with GitHub, where the page can read it', async () => {
    stubGitHub(dana, verified);
    const back = await returnFromGitHub(await beginGitHubSignIn());
    const remembered = setCookieNamed(back.setCookies, LAST_SIGN_IN) ?? '';
    expect(remembered).toMatch(new RegExp(`^${LAST_SIGN_IN}=github;`));
    expect(remembered.toLowerCase()).not.toContain('httponly');
    expect(remembered.toLowerCase()).toContain('samesite=lax');
    expect(remembered).toContain('Path=/');
  });

  it('a person with no name on GitHub is named by their login', async () => {
    stubGitHub({ ...dana, name: null }, verified);
    const back = await returnFromGitHub(await beginGitHubSignIn());
    const me = await get('/api/me', new Headers({ cookie: cookiesOf(back.setCookies) }));
    expect(me.body.user.name).toBe('dana-ortiz');
  });

  it('an unverified email goes back to the web app with an error, and makes no account', async () => {
    const signIn = await beginGitHubSignIn();
    stubGitHub(dana, [{ email: 'dana@sprocket.test', primary: true, verified: false }]);

    const { status, location, setCookies } = await returnFromGitHub(signIn);

    expect(status).toBe(302);
    expect(location?.origin).toBe(webOrigin());
    expect(location?.searchParams.get('error')).toBe('email_not_verified');
    expect(await db().select().from(schema.user)).toEqual([]);
    expect(setCookieNamed(setCookies, LAST_SIGN_IN)).toBeUndefined();
  });

  it('the same verified address as a Google account is the same person', async () => {
    stubGoogleToken({
      sub: 'google-dana',
      email: 'dana@sprocket.test',
      email_verified: true,
      name: 'Dana Ortiz',
    });
    const fromGoogle = await returnFromGoogle(await beginGoogleSignIn());
    const first = await get('/api/me', new Headers({ cookie: cookiesOf(fromGoogle.setCookies) }));
    vi.restoreAllMocks();

    stubGitHub(dana, verified);
    const fromGitHub = await returnFromGitHub(await beginGitHubSignIn());
    const again = await get('/api/me', new Headers({ cookie: cookiesOf(fromGitHub.setCookies) }));

    expect(again.body.user.id).toBe(first.body.user.id);
    expect(await db().select().from(schema.user)).toHaveLength(1);
    expect(
      (await db().select().from(schema.account)).map((account) => account.providerId).sort(),
    ).toEqual(['github', 'google']);
  });

  it('links GitHub to a person whose Google tokens are in plain text, keeping none of GitHub’s', async () => {
    stubGoogleToken({
      sub: 'google-dana',
      email: 'dana@sprocket.test',
      email_verified: true,
      name: 'Dana Ortiz',
    });
    const fromGoogle = await returnFromGoogle(await beginGoogleSignIn());
    const first = await get('/api/me', new Headers({ cookie: cookiesOf(fromGoogle.setCookies) }));
    vi.restoreAllMocks();
    await db()
      .update(schema.account)
      .set(PLAIN_TOKENS)
      .where(eq(schema.account.providerId, 'google'));

    stubGitHub(dana, verified);
    const fromGitHub = await returnFromGitHub(await beginGitHubSignIn());

    expect(fromGitHub.location?.searchParams.get('error')).toBeNull();
    const again = await get('/api/me', new Headers({ cookie: cookiesOf(fromGitHub.setCookies) }));
    expect(again.body.user.id).toBe(first.body.user.id);
    expect(await storedTokens('github')).toEqual(NO_TOKENS);
  });

  it('never logs the sign-in app’s secret or what GitHub answered', async () => {
    const log = logged();
    stubGitHub(dana, verified);
    await returnFromGitHub(await beginGitHubSignIn());
    const lines = log();
    for (const secret of [
      GITHUB_SIGN_IN.GITHUB_SIGN_IN_CLIENT_SECRET,
      'sprocket-github-access-token',
    ]) {
      expect(lines).not.toContain(secret);
    }
  });
});

describe('signing in with an emailed code', () => {
  let mailer: RecordingMailer;

  beforeEach(async () => {
    mailer = recordingMailer();
    await restart({}, mailer);
  });

  function sendCode(email: string, type = 'sign-in') {
    return toAuth('/email-otp/send-verification-otp', { email, type });
  }

  function signInWithCode(email: string, otp: string, name?: string) {
    return toAuth('/sign-in/email-otp', name === undefined ? { email, otp } : { email, otp, name });
  }

  /** The six digits of the last code emailed. */
  function lastCode(): string {
    const text = mailer.sent.at(-1)?.text ?? '';
    const code = /\b(\d{6})\b/.exec(text)?.[1];
    expect(code, 'a code was emailed').toBeDefined();
    return code ?? '';
  }

  /** Signs in with the last code emailed to `email`, and answers who `/api/me` says it is. */
  async function signedInAs(email: string, name?: string) {
    const response = await signInWithCode(email, lastCode(), name);
    expect(response.status).toBe(200);
    const setCookies = response.headers.getSetCookie();
    return {
      me: await get('/api/me', new Headers({ cookie: cookiesOf(setCookies) })),
      setCookies,
    };
  }

  it('emails a six-digit code, leading the subject, naming where to enter it', async () => {
    expect((await sendCode('dana@sprocket.test')).status).toBe(200);

    expect(mailer.sent).toHaveLength(1);
    const [message] = mailer.sent;
    const code = lastCode();
    expect(message?.to).toBe('dana@sprocket.test');
    expect(message?.subject).toBe(`${code} is your Consola Cloud sign-in code`);
    expect(message?.text).toContain('localhost:5175');
    expect(message?.text).toContain('10 minutes');
    expect(message?.html).toContain(code);
  });

  it('during early access, emails no code to another domain, and says why', async () => {
    await restart({ ALLOWED_EMAIL_DOMAINS: 'sprocket.test' }, mailer);

    const refused = await sendCode('sam@example.test');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'early_access_only' });
    expect(mailer.sent).toEqual([]);
    expect(await db().select().from(schema.verification)).toEqual([]);

    expect((await sendCode('Dana@Sprocket.test')).status).toBe(200);
    expect((await signedInAs('dana@sprocket.test', 'Dana Ortiz')).me.status).toBe(200);
  });

  it('keeps no code as it was sent', async () => {
    await sendCode('dana@sprocket.test');
    const stored = await db().select().from(schema.verification);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.value).not.toContain(lastCode());
  });

  it('makes the account the first time, with the name typed, and remembers the way', async () => {
    await sendCode('Dana@Sprocket.test');
    const { me, setCookies } = await signedInAs('dana@sprocket.test', '  Dana   Ortiz ');

    expect(me).toEqual({
      status: 200,
      body: {
        user: {
          id: expect.any(String),
          name: 'Dana Ortiz',
          email: 'dana@sprocket.test',
          image: null,
        },
        workspace: null,
      },
    });
    const remembered = setCookieNamed(setCookies, LAST_SIGN_IN) ?? '';
    expect(remembered).toMatch(new RegExp(`^${LAST_SIGN_IN}=email;`));
    expect(remembered.toLowerCase()).not.toContain('httponly');
  });

  it('names an account made with no name by its address', async () => {
    await sendCode('dana.ortiz@sprocket.test');
    const { me } = await signedInAs('dana.ortiz@sprocket.test');
    expect(me.body.user.name).toBe('dana.ortiz');
  });

  it('signs in a person who has an account already, keeping their name', async () => {
    const dana = await harness.signIn('dana@sprocket.test', 'Dana Ortiz');
    await sendCode('dana@sprocket.test');
    const { me } = await signedInAs('dana@sprocket.test', 'Someone Else');
    expect(me.body.user).toMatchObject({ id: dana.personId, name: 'Dana Ortiz' });
    expect(await db().select().from(schema.user)).toHaveLength(1);
  });

  it('a wrong code signs nobody in, and three wrong tries end the code', async () => {
    await sendCode('dana@sprocket.test');
    const code = lastCode();
    const wrong = code === '000000' ? '111111' : '000000';

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await signInWithCode('dana@sprocket.test', wrong);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'INVALID_OTP' });
    }
    const late = await signInWithCode('dana@sprocket.test', code);
    expect(late.status).toBe(403);
    expect(await late.json()).toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
    expect(await db().select().from(schema.user)).toEqual([]);
    expect(await db().select().from(schema.session)).toEqual([]);
  });

  it('a code works once', async () => {
    await sendCode('dana@sprocket.test');
    const code = lastCode();
    expect((await signInWithCode('dana@sprocket.test', code)).status).toBe(200);
    const again = await signInWithCode('dana@sprocket.test', code);
    expect(again.status).toBe(400);
    expect(await db().select().from(schema.session)).toHaveLength(1);
  });

  it('a code for one address does not sign in another', async () => {
    await sendCode('dana@sprocket.test');
    const response = await signInWithCode('sam@sprocket.test', lastCode());
    expect(response.status).toBe(400);
    expect(await db().select().from(schema.user)).toEqual([]);
  });

  it('sends nothing for any other kind of code', async () => {
    await harness.signIn('dana@sprocket.test', 'Dana Ortiz');
    for (const type of ['email-verification', 'forget-password']) {
      await sendCode('dana@sprocket.test', type);
    }
    expect(mailer.sent).toEqual([]);
  });

  it('closes every other route the emailed code brings', async () => {
    const dana = await signIn('dana@sprocket.test', 'Dana Ortiz');
    for (const path of [
      '/email-otp/check-verification-otp',
      '/email-otp/verify-email',
      '/email-otp/request-password-reset',
      '/forget-password/email-otp',
      '/email-otp/reset-password',
      '/email-otp/request-email-change',
      '/email-otp/change-email',
    ]) {
      const response = await toAuth(
        path,
        { email: 'dana@sprocket.test', otp: '123456', type: 'sign-in', password: 'x'.repeat(12) },
        { headers: dana.headers },
      );
      expect(response.status, path).toBe(404);
    }
  });

  it('a send that fails is reported, naming neither the address nor the code', async () => {
    mailer.answer = 'failed';
    const log = logged();
    expect((await sendCode('dana@sprocket.test')).status).toBe(200);
    const lines = log();
    expect(lines).toContain('A sign-in code’s email did not go.');
    expect(lines).not.toContain('dana@sprocket.test');
    expect(lines).not.toContain(lastCode());
  });
});

describe('rate limiting', () => {
  it('is on, whatever NODE_ENV says', async () => {
    expect((await harness.auth.$context).rateLimit.enabled).toBe(true);
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      statuses.push((await startGoogleSignIn()).status);
    }
    // Better Auth allows three sign-in attempts per address every ten seconds.
    expect(statuses).toEqual([200, 200, 200, 429]);
  });
});

describe('the session cookie', () => {
  it('the session cookie is httpOnly and SameSite=Lax', async () => {
    const { attributes } = (await harness.auth.$context).authCookies.sessionToken;
    expect(attributes).toMatchObject({ httpOnly: true, sameSite: 'lax' });
    expect(attributes.secure).toBeFalsy();
  });

  it('the session cookie is Secure when PUBLIC_URL is https', async () => {
    await restart({ PUBLIC_URL: 'https://cloud.sprocket.test' });
    const { attributes } = (await harness.auth.$context).authCookies.sessionToken;
    expect(attributes).toMatchObject({ httpOnly: true, sameSite: 'lax', secure: true });
  });
});

/**
 * A browser's cookies, as it keeps them: each one a response sets, until its `Max-Age` (or else
 * its `Expires`) runs out by the clock, a later one of the same name replacing it.
 */
function cookieJar() {
  const kept = new Map<string, { pair: string; until: number }>();
  const attribute = (attributes: string[], name: string) =>
    attributes.find((part) => part.toLowerCase().startsWith(`${name}=`))?.slice(name.length + 1);
  return {
    keep(setCookies: string[]) {
      for (const setCookie of setCookies) {
        const [pair = '', ...attributes] = setCookie.split(';').map((part) => part.trim());
        const name = pair.slice(0, pair.indexOf('='));
        const maxAge = attribute(attributes, 'max-age');
        const expires = attribute(attributes, 'expires');
        let until = Number.POSITIVE_INFINITY;
        if (maxAge !== undefined) until = Date.now() + Number(maxAge) * 1000;
        else if (expires !== undefined) until = Date.parse(expires);
        if (until <= Date.now()) kept.delete(name);
        else kept.set(name, { pair, until });
      }
    },
    /** The `Cookie` header it sends now: every cookie whose time has not run out. */
    cookie(): string {
      return [...kept.values()]
        .flatMap((each) => (each.until > Date.now() ? [each.pair] : []))
        .join('; ');
    },
  };
}

const DAY = 24 * 60 * 60 * 1000;

describe('a session in use', () => {
  let signedInAt: number;
  let browser: ReturnType<typeof cookieJar>;

  /** The clock, `days` after signing in. */
  const onDay = (days: number) => vi.setSystemTime(signedInAt + days * DAY);

  /** `path` asked as the browser asks it now, which keeps what the answer sets. */
  async function visit(path: string) {
    const response = await harness.app.request(path, { headers: { cookie: browser.cookie() } });
    browser.keep(response.headers.getSetCookie());
    return response;
  }

  beforeEach(async () => {
    // Only `Date` is faked, so the days go by in a moment while every timer runs as ever.
    vi.useFakeTimers({ toFake: ['Date'] });
    signedInAt = Date.parse('2026-12-01T09:00:00Z');
    vi.setSystemTime(signedInAt);
    // Signed in for real, with an emailed code, so the browser holds the cookie sign-in sets.
    const mailer = recordingMailer();
    await restart({}, mailer);
    const email = 'dana@sprocket.test';
    await toAuth('/email-otp/send-verification-otp', { email, type: 'sign-in' });
    const otp = /\b(\d{6})\b/.exec(mailer.sent.at(-1)?.text ?? '')?.[1] ?? '';
    const signedIn = await toAuth('/sign-in/email-otp', { email, otp });
    expect(signedIn.status).toBe(200);
    browser = cookieJar();
    browser.keep(signedIn.headers.getSetCookie());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('outlives its first 7 days while it is used every day', async () => {
    const statuses: number[] = [];
    for (let day = 1; day <= 14; day += 1) {
      onDay(day);
      statuses.push((await visit('/api/me')).status);
    }
    expect(statuses).toEqual(Array.from({ length: 14 }, () => 200));
  });

  it('used on day 6, still works on day 10', async () => {
    onDay(6);
    expect((await visit('/api/me')).status).toBe(200);
    onDay(10);
    expect((await visit('/api/me')).status).toBe(200);
  });

  it('sends the renewed cookie, with its new expiry, on the answer that extends it', async () => {
    const context = await harness.auth.$context;
    const { name } = context.authCookies.sessionToken;
    const { expiresIn } = context.sessionConfig;
    const before = browser.cookie();

    onDay(2);
    const response = await visit('/api/me');
    expect(response.status).toBe(200);
    // The session's cookie alone, for 7 days from now.
    const setCookies = response.headers.getSetCookie();
    expect(setCookies.map((setCookie) => setCookie.slice(0, setCookie.indexOf('=')))).toEqual([
      name,
    ]);
    expect(setCookieNamed(setCookies, name)).toContain(`Max-Age=${expiresIn}`);
    // The same session, extended: the cookie holds the same token, and the row lasts as long.
    expect(browser.cookie()).toBe(before);
    const stored = await db().select({ expiresAt: schema.session.expiresAt }).from(schema.session);
    expect(stored).toEqual([{ expiresAt: new Date(Date.now() + expiresIn * 1000) }]);
  });

  it('sends no cookie on an answer that extends nothing', async () => {
    // Better Auth extends a session in use about once a day.
    onDay(0.5);
    const unchanged = await visit('/api/me');
    expect(unchanged.status).toBe(200);
    expect(unchanged.headers.getSetCookie()).toEqual([]);

    // Nor when the session has ended: its cookie is left to run out.
    onDay(2);
    await db().delete(schema.session);
    const ended = await visit('/api/me');
    expect(ended.status).toBe(401);
    expect(ended.headers.getSetCookie()).toEqual([]);

    // Nor to someone with no cookie at all.
    expect((await harness.app.request('/api/me')).headers.getSetCookie()).toEqual([]);
  });
});

describe('health', () => {
  it('health answers ok, with no session', async () => {
    expect(await get('/api/health')).toEqual({ status: 200, body: { ok: true } });
  });

  it('health answers 503 when the database is closed', async () => {
    await closeDatabase();
    expect(await get('/api/health')).toEqual({ status: 503, body: { ok: false } });
  });
});

describe('what is logged', () => {
  it('never holds a secret, a session or what Google answered', async () => {
    const log = logged();
    const idToken = stubGoogleToken({
      sub: 'google-dana',
      email: 'dana@sprocket.test',
      email_verified: true,
      name: 'Dana Ortiz',
    });
    const back = await returnFromGoogle(await beginGoogleSignIn());
    const session = new Headers({
      cookie: back.setCookies.map((setCookie) => setCookie.split(';')[0]).join('; '),
    });
    await returnFromGoogle({ state: 'not-a-state', cookie: '' });
    await makeWorkspace(session);
    await send('POST', '/api/workspaces', 'not json', session);
    await send('PUT', '/api/me/workspace/icon', { icon: 'unicorn' }, session);
    await get('/api/me/workspace/members', session);
    const elsewhere = fromBrowser(session);
    elsewhere.set('origin', 'http://localhost:3000');
    await harness.app.request('/api/workspaces', {
      method: 'POST',
      headers: elsewhere,
      body: '{}',
    });

    const lines = log();
    const sessionToken = (session.get('cookie') ?? '').split('=')[1] ?? '';
    for (const secret of [
      harness.config.authSecret,
      harness.config.google.clientSecret,
      'sprocket-access-token',
      idToken,
      sessionToken,
    ]) {
      expect(secret).not.toBe('');
      expect(lines).not.toContain(secret);
    }
  });
});
