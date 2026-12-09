import { createAuthClient } from 'better-auth/react';
import { emailOTPClient, lastLoginMethodClient } from 'better-auth/client/plugins';
import { messageForActionFailure } from '../domain/messages';
import { normalEmail } from '../domain/signIn';
import type { CodeAnswer, CodeRefusal, Provider, SendCodeAnswer } from '../domain/signIn';

// No baseURL: the page and the API share one origin, through the dev server's /api proxy. The
// cookie that remembers the last way in is the API's (`LAST_SIGN_IN_COOKIE`), Better Auth's name.
const client = createAuthClient({ plugins: [emailOTPClient(), lastLoginMethodClient()] });

/** Resolves to null when the call went through, else the sentence to show. Never rejects. */
async function attempt(call: () => Promise<{ error: unknown }>): Promise<string | null> {
  try {
    const { error } = await call();
    return error ? messageForActionFailure(error) : null;
  } catch (thrown) {
    return messageForActionFailure(thrown);
  }
}

/** A failed call's status and Better Auth's code for it, read leniently. */
function failureOf(error: unknown) {
  if (typeof error !== 'object' || error === null) return { status: null, code: null };
  const status = 'status' in error && typeof error.status === 'number' ? error.status : null;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : null;
  return { status, code };
}

/**
 * Signs in with `provider`, coming back to `returnTo`, a path of this page's own (`/`, or a
 * one-time link's `/#/slack/link/<token>`), whether sign-in finished or failed. On success the
 * browser is on its way to the provider; the sentence to show otherwise.
 */
export function signInWith(provider: Provider, returnTo = '/'): Promise<string | null> {
  return attempt(() =>
    client.signIn.social({ provider, callbackURL: returnTo, errorCallbackURL: returnTo }),
  );
}

/**
 * Emails a code to sign in with to `email`. The API answers alike whether or not the address has
 * an account, and whether or not the email went, so `sent` means only that it was asked for.
 */
export async function sendSignInCode(email: string): Promise<SendCodeAnswer> {
  try {
    const { error } = await client.emailOtp.sendVerificationOtp({
      email: normalEmail(email),
      type: 'sign-in',
    });
    if (!error) return { kind: 'sent' };
    const { status, code } = failureOf(error);
    if (status === 429) return { kind: 'refused', reason: 'too-many-requests' };
    if (status === 400 && code === 'INVALID_EMAIL') {
      return { kind: 'refused', reason: 'invalid-email' };
    }
    // The API's own code: no code goes to an address whose domain may not sign in yet.
    if (status === 403 && code === 'early_access_only') {
      return { kind: 'refused', reason: 'early-access-only' };
    }
    return { kind: 'refused', reason: 'unavailable' };
  } catch {
    return { kind: 'refused', reason: 'unavailable' };
  }
}

/** Better Auth's codes for a code refused, in the page's words. */
const CODE_REFUSALS = new Map<string, CodeRefusal>([
  ['INVALID_OTP', 'wrong'],
  ['OTP_EXPIRED', 'expired'],
  ['TOO_MANY_ATTEMPTS', 'too-many-tries'],
]);

/**
 * Signs in with the code emailed to `email`. The first sign-in makes the account, named `name`
 * when one was typed. Signed in, the session's cookie is set; the page then reloads
 * (`enterAfterSignIn`).
 */
export async function signInWithCode(
  email: string,
  code: string,
  name?: string,
): Promise<CodeAnswer> {
  try {
    const request: Parameters<typeof client.signIn.emailOtp>[0] = {
      email: normalEmail(email),
      otp: code,
    };
    const typedName = name?.trim();
    if (typedName) request.name = typedName;
    const { error } = await client.signIn.emailOtp(request);
    if (!error) return { kind: 'signed-in' };
    const failure = failureOf(error);
    if (failure.status === 429) return { kind: 'refused', reason: 'too-many-requests' };
    const known = failure.code === null ? undefined : CODE_REFUSALS.get(failure.code);
    return { kind: 'refused', reason: known ?? 'unavailable' };
  } catch {
    return { kind: 'refused', reason: 'unavailable' };
  }
}

/** Opens the page again once signed in with a code, so it loads as the person signed in. */
export function enterAfterSignIn(): void {
  window.location.reload();
}

/**
 * How this browser last signed in, as the API's cookie holds it (`google`, `github`, `email`), or
 * null. It is a hint for the page alone: the domain decides whether to show it (`lastUsedOf`).
 */
export function lastSignInMethod(): string | null {
  try {
    return client.getLastUsedLoginMethod();
  } catch {
    return null;
  }
}

/** Reloads only once signed out; otherwise resolves to the sentence to show. */
export async function signOut(): Promise<string | null> {
  const failure = await attempt(() => client.signOut());
  if (failure === null) window.location.reload();
  return failure;
}

/**
 * For a person signed in as the wrong account: signs out and reloads, so the page offers every way
 * to sign in again. Resolves to the sentence to show when signing out failed.
 */
export function signInWithAnotherAccount(): Promise<string | null> {
  return signOut();
}
