import { randomUUID } from 'node:crypto';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { APIError, betterAuth } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import type { BetterAuthOptions, BetterAuthPlugin } from 'better-auth';
import { emailOTP, lastLoginMethod, organization } from 'better-auth/plugins';
import type { LastLoginMethodOptions } from 'better-auth/plugins';
import type {
  InvitationMailer,
  MembershipStore,
  PeopleStore,
  SessionStore,
} from '../../application/ports.js';
import { accountToCreate, sendSignInCode, sessionRefusal } from '../../application/signIn.js';
import { workspaceForNewSession } from '../../application/workspaces.js';
import type { CloudConfig } from '../../../config.js';
import { LOOPBACK_PROXIES } from '../../domain/clientAddress.js';
import { domainMayJoin } from '../../domain/joinRule.js';
import type { AllowedDomains, JoinRefusal } from '../../domain/joinRule.js';
import { personAsking } from '../../domain/person.js';
import type { PersonAsking, SignedIn } from '../../domain/person.js';
import {
  SIGN_IN_CODE_ATTEMPTS,
  SIGN_IN_CODE_LENGTH,
  SIGN_IN_CODE_MINUTES,
} from '../../domain/signInMethods.js';
import type { SignInMethod } from '../../domain/signInMethods.js';
import type { Database } from '../persistence/database.js';
import { schema } from '../persistence/schema.js';
import type { Log } from '../../application/ports.js';

const REFUSAL_MESSAGES: Record<JoinRefusal, string> = {
  email_not_verified: 'A verified email address is required.',
  early_access_only: 'Consola Cloud is in early access, open to a few companies for now.',
};

// The code is what Google's or GitHub's callback sends the web app as `?error=`, and what an
// emailed code's routes answer; without one the callback answers the error as JSON instead of
// redirecting.
const notAllowedToJoin = (reason: JoinRefusal) =>
  new APIError('FORBIDDEN', { code: reason, message: REFUSAL_MESSAGES[reason] });

/**
 * Refuses to email a code to an address whose domain may not sign in (`domainMayJoin`), before
 * one is made, so the page can say why at once rather than wait for a code that would only be
 * refused. It says only what the deployment allows, never whether the address has an account.
 */
function codesOnlyForAllowedDomains(allowed: AllowedDomains) {
  return createAuthMiddleware(async (context) => {
    if (context.path !== '/email-otp/send-verification-otp') return;
    const body: unknown = context.body;
    const email =
      typeof body === 'object' && body !== null && 'email' in body ? body.email : undefined;
    if (typeof email === 'string' && !domainMayJoin(email.trim(), allowed)) {
      throw notAllowedToJoin('early_access_only');
    }
  });
}

/**
 * Better Auth's organisation plugin, for its tables only: `organization`, `member`,
 * `invitation` and the session's `active_organization_id`. Workspaces are Consola's own routes
 * (`adapters/http`), so every route the plugin brings is closed (`closedPaths`).
 */
function workspaceTables() {
  return organization({
    allowUserToCreateOrganization: false,
    disableOrganizationDeletion: true,
    // A workspace's region is fixed once set: `input: false` keeps it out of anything Better
    // Auth would accept from a request.
    schema: {
      organization: {
        additionalFields: { region: { type: 'string', required: true, input: false } },
      },
      // What an invitation holds beyond Better Auth's: only the token's hash (the token is in the
      // email's link alone), how its email went, and when. None comes from a request.
      invitation: {
        additionalFields: {
          tokenHash: { type: 'string', required: true, input: false, unique: true },
          emailStatus: { type: 'string', required: true, input: false, defaultValue: 'off' },
          emailSentAt: { type: 'date', required: false, input: false },
        },
      },
    },
  });
}

/**
 * Every path a plugin serves, so none of them is: read from the plugin itself, so a route a
 * Better Auth upgrade adds is closed too. Server-only endpoints have no path.
 */
export function closedPaths(plugin: BetterAuthPlugin): string[] {
  return Object.values(plugin.endpoints ?? {}).flatMap((endpoint) =>
    typeof endpoint.path === 'string' ? [endpoint.path] : [],
  );
}

/**
 * The two routes of the emailed code that stay open: sending a code to sign in with, and signing
 * in with it. Everything else the plugin brings (verifying an address, a password reset, changing
 * an address) is closed: there are no passwords here, and an address is verified by signing in.
 */
export const EMAIL_CODE_PATHS = ['/email-otp/send-verification-otp', '/sign-in/email-otp'];

/**
 * Better Auth's own routes that hand a session the provider tokens stored for its person, refresh
 * them, or call the provider with them. Closed: no token is stored (`NO_PROVIDER_TOKENS`), and a
 * stolen session must never yield a Google or GitHub token.
 */
export const PROVIDER_TOKEN_PATHS = ['/get-access-token', '/refresh-token', '/account-info'];

/**
 * What an `account` row keeps of the tokens Google and GitHub hand over at sign-in: none. Nothing
 * here calls either as the person, a kept token works for anyone with a copy of the database, and
 * Google's ID token signs its person in here until it expires. A feature that needs to act as the
 * person asks the provider again.
 */
const NO_PROVIDER_TOKENS = { accessToken: null, refreshToken: null, idToken: null };

/**
 * Codes sent to an address to sign in with: six digits, kept hashed, each working once, for ten
 * minutes and three wrong tries. Signing in with one makes the account the first time
 * (`accountToCreate`), with the name typed beside it if any. A code is sent only to sign in: a
 * request for any other kind sends nothing. A send that fails is logged in a line that names
 * neither the address nor the code, and the page is told nothing of it (the plugin answers every
 * request alike), so it offers a new code.
 */
function emailedCodes(ports: { mailer: InvitationMailer; publicUrl: string; log: Log }) {
  return emailOTP({
    otpLength: SIGN_IN_CODE_LENGTH,
    expiresIn: SIGN_IN_CODE_MINUTES * 60,
    allowedAttempts: SIGN_IN_CODE_ATTEMPTS,
    storeOTP: 'hashed',
    async sendVerificationOTP({ email, otp, type }) {
      if (type !== 'sign-in') return;
      const sent = await sendSignInCode(ports, {
        email,
        code: otp,
        idempotencyKey: `sign-in-code-${randomUUID()}`,
      });
      if (sent === 'failed') ports.log.warn('A sign-in code’s email did not go.');
    },
  });
}

/** The paths a plugin serves but `keep`. */
function closedPathsBut(plugin: BetterAuthPlugin, keep: readonly string[]): string[] {
  return closedPaths(plugin).filter((path) => !keep.includes(path));
}

/** The cookie that remembers how this browser last signed in: the sign-in page reads it. */
export const LAST_SIGN_IN_COOKIE = 'better-auth.last_used_login_method';

type ResolveContext = Parameters<NonNullable<LastLoginMethodOptions['customResolveMethod']>>[0];

/**
 * The way a request signs in, by Better Auth's path, in the page's words (`SignInMethod`): a
 * provider's callback is that provider, and signing in with an emailed code is `email`. Null for
 * any other request.
 */
export function signInMethodOf(
  context: Pick<ResolveContext, 'path' | 'params'>,
): SignInMethod | null {
  const path = context.path ?? '';
  if (path === '/sign-in/email-otp') return 'email';
  if (!path.startsWith('/callback/')) return null;
  const id: unknown = context.params?.id;
  const provider = typeof id === 'string' ? id : path.split('/').pop();
  return provider === 'google' || provider === 'github' ? provider : null;
}

/**
 * The "Last used" mark on the sign-in page: once a sign-in sets the session's cookie, Better
 * Auth's plugin sets another beside it, readable by the page (not httpOnly, the session's other
 * attributes, 30 days), holding only the way it was (`signInMethodOf`). Nothing is written to the
 * database. Signing out leaves it, so the page still knows next time.
 */
function rememberedSignIn() {
  return lastLoginMethod({
    cookieName: LAST_SIGN_IN_COOKIE,
    // An empty answer is no method: the plugin then sets nothing.
    customResolveMethod: (context) => signInMethodOf(context) ?? '',
  });
}

/**
 * What Better Auth needs of the configuration: where the web app is, the secret, Google,
 * GitHub's sign-in app if there is one, and the proxies in front of the API.
 */
export type AuthSettings = Pick<
  CloudConfig,
  'publicUrl' | 'authSecret' | 'google' | 'githubSignIn' | 'trustedProxies' | 'allowedEmailDomains'
>;

/**
 * Better Auth for this deployment, which owns sign-in and sessions and nothing else. People sign in
 * with Google, with GitHub when its sign-in app is configured (`githubSignIn`), and with a code
 * emailed to them when there is a mailer (`emailedCodes`); each makes the account the first time.
 * A person whose verified address is the same on two of them is one account: Better Auth links a
 * provider's account to theirs when the provider says the address is verified. `joinRefusal` is
 * asked before an account is created (`accountToCreate`, which also names it) and before every new
 * session (`sessionRefusal`), and no code is emailed to an address at a domain it would turn away
 * (`codesOnlyForAllowedDomains`). How a browser last signed in is remembered in a cookie the page
 * reads (`rememberedSignIn`). A new session starts in the workspace
 * `workspaceForNewSession` picks, or in none. Signing in joins no workspace. Every error Better
 * Auth would show on a page of its own goes to the web app instead, as `?error=<code>`. The
 * hooks only call use cases; the queries are the stores'.
 *
 * Cookies keep Better Auth's defaults, httpOnly and SameSite=Lax, which it marks Secure exactly
 * when `baseURL` is https. Its cookie cache stays off, so every request reads its session from
 * the database, where `SessionStore` writes the active workspace. Its origin check keeps its
 * default. Rate limiting is turned on here, since Better Auth's default is on only when
 * NODE_ENV is production. It counts per client address, read from the right end of
 * `x-forwarded-for`, where the connection's own address always is (`addClientAddress`, in
 * `adapters/http`), past the proxies on this machine (`LOOPBACK_PROXIES`) and the deployment's
 * (`trustedProxies`): so each of those must add to the header or set it, and a caller that is none
 * of them is the client, whatever it wrote there. A request whose every hop is trusted (a browser
 * on this machine, in development) has no client, and all of those share one limit. A session's
 * `ip_address` is read the same way; nothing else here reads one.
 */
export function createAuth(
  deps: {
    db: Database;
    config: AuthSettings;
    people: PeopleStore;
    memberships: MembershipStore;
    sessions: SessionStore;
    /** Sends the sign-in codes; with none, nobody signs in with an emailed code. */
    mailer: InvitationMailer | null;
    /** Hears, in lines holding nothing of a person, what went wrong out of a request's sight. */
    log: Log;
  },
  extraPlugins: BetterAuthPlugin[] = [],
) {
  const { db, config, people, memberships, sessions, mailer, log } = deps;
  const tables = workspaceTables();
  const codes = mailer ? emailedCodes({ mailer, publicUrl: config.publicUrl, log }) : null;
  const socialProviders: NonNullable<BetterAuthOptions['socialProviders']> = {
    google: {
      clientId: config.google.clientId,
      clientSecret: config.google.clientSecret,
      prompt: 'select_account',
      overrideUserInfoOnSignIn: true,
    },
  };
  if (config.githubSignIn) {
    socialProviders.github = {
      clientId: config.githubSignIn.clientId,
      clientSecret: config.githubSignIn.clientSecret,
      prompt: 'select_account',
    };
  }
  const disabledPaths = [...closedPaths(tables), ...PROVIDER_TOKEN_PATHS];
  if (codes) disabledPaths.push(...closedPathsBut(codes, EMAIL_CODE_PATHS));
  return betterAuth({
    baseURL: config.publicUrl,
    secret: config.authSecret,
    trustedOrigins: [config.publicUrl],
    rateLimit: { enabled: true },
    advanced: {
      ipAddress: { trustedProxies: [...LOOPBACK_PROXIES, ...config.trustedProxies] },
    },
    onAPIError: { errorURL: config.publicUrl },
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    disabledPaths,
    socialProviders,
    hooks: { before: codesOnlyForAllowedDomains(config.allowedEmailDomains) },
    plugins: [tables, rememberedSignIn(), ...(codes ? [codes] : []), ...extraPlugins],
    databaseHooks: {
      account: {
        create: { before: async (account) => ({ data: { ...account, ...NO_PROVIDER_TOKENS } }) },
        update: { before: async (account) => ({ data: { ...account, ...NO_PROVIDER_TOKENS } }) },
      },
      user: {
        create: {
          before: async (user) => {
            const answer = accountToCreate(user, config.allowedEmailDomains);
            if (answer.kind === 'refused') throw notAllowedToJoin(answer.reason);
            return { data: answer.account };
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const refusal = await sessionRefusal(
              people,
              config.allowedEmailDomains,
              session.userId,
            );
            if (refusal !== null) throw notAllowedToJoin(refusal);
            const activeOrganizationId = await workspaceForNewSession(
              { memberships, sessions },
              session.userId,
            );
            return { data: { ...session, activeOrganizationId } };
          },
        },
      },
    },
  });
}

export type CloudAuth = ReturnType<typeof createAuth>;

/**
 * Reads a request's session from its `headers`. Reading a session in use extends it in the
 * database about once a day (Better Auth's `updateAge`), and Better Auth renews its cookie then:
 * each `Set-Cookie` line of that goes to `setCookie`, for the answer to carry, or the browser's
 * cookie would still run out 7 days after sign-in. A read that finds no live session sets
 * nothing, not even the clearing of a dead cookie: the answer to a request sent before a new
 * sign-in would clear the new one, and a dead cookie runs out on its own.
 */
export type SessionReader<Session> = (
  headers: Headers,
  setCookie: (line: string) => void,
) => Promise<Session | null>;

/**
 * A request's session as `SignedIn`, or null when it has none (`SessionReader`), or when its
 * person's domain may no longer sign in (`domainMayJoin`): a session opened before the domain was
 * taken off the list reaches nothing from then on, every company route included, as if signed
 * out, and its cookie is not renewed. One whose address stopped being verified stays, as invites
 * expect (`judgeAcceptance`).
 */
export function currentSessionOf(
  auth: CloudAuth,
  allowed: AllowedDomains,
): SessionReader<SignedIn> {
  return async (headers, setCookie) => {
    const { headers: answer, response: signedIn } = await auth.api.getSession({
      headers,
      returnHeaders: true,
    });
    if (!signedIn) return null;
    const { user, session } = signedIn;
    if (!domainMayJoin(user.email, allowed)) return null;
    for (const line of answer?.getSetCookie() ?? []) setCookie(line);
    return {
      sessionId: session.id,
      person: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
      activeWorkspaceId: session.activeOrganizationId ?? null,
    };
  };
}

/**
 * Who a request's session says is asking, as the company part takes it (its `WhoIsAsking`): the
 * person's id, the session's id and its active workspace, read from the database like every
 * session, and nothing else of the account. Null when the request has no session. The cookie a
 * read renews goes to `setCookie`, as `currentSessionOf`'s does.
 */
export function whoIsAskingOf(
  auth: CloudAuth,
  allowed: AllowedDomains,
): SessionReader<PersonAsking> {
  const currentSession = currentSessionOf(auth, allowed);
  return async (headers, setCookie) => personAsking(await currentSession(headers, setCookie));
}
