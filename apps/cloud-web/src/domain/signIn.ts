import type { components } from './apiContract';

/*
 * How a person signs in, and signs up: each way does both, since the first sign-in makes the
 * account. The API says which ways this deployment offers (`GET /api/sign-in/methods`), and a
 * cookie its sign-in sets says which one this browser last used, so the page can mark it.
 */

/** A way to sign in, as the API names it. */
export type SignInMethod = components['schemas']['SignInMethods']['methods'][number];

/**
 * Every way the page knows, in the order it offers them: exactly the contract's
 * (`signIn.test.ts`), so a way the API gains fails the typecheck until the page names it.
 */
export const SIGN_IN_METHODS = [
  'google',
  'github',
  'email',
] as const satisfies readonly SignInMethod[];

/** The ways that send the person to another site to sign in. */
export type Provider = Exclude<SignInMethod, 'email'>;

/** A provider's name, as its button says it. */
export const PROVIDER_NAMES: Record<Provider, string> = { google: 'Google', github: 'GitHub' };

/** What the page offers when the API could not say: Google, which every deployment has. */
export const FALLBACK_METHODS: readonly SignInMethod[] = ['google'];

export function isSignInMethod(value: unknown): value is SignInMethod {
  return typeof value === 'string' && (SIGN_IN_METHODS as readonly string[]).includes(value);
}

/**
 * The ways to offer, from the API's answer: the ones the page knows, each once, in the page's
 * order; Google alone when none is left.
 */
export function offeredMethods(answer: readonly unknown[]): SignInMethod[] {
  const known = SIGN_IN_METHODS.filter((method) => answer.includes(method));
  return known.length > 0 ? known : [...FALLBACK_METHODS];
}

/** The providers among the ways offered, in order. */
export function providersOf(methods: readonly SignInMethod[]): Provider[] {
  return methods.filter((method): method is Provider => method !== 'email');
}

/**
 * The way to mark "Last used": the one this browser last signed in with, as its cookie holds it,
 * when it is still offered here. Null for none, or for anything else the cookie holds.
 */
export function lastUsedOf(
  remembered: string | null,
  offered: readonly SignInMethod[],
): SignInMethod | null {
  return isSignInMethod(remembered) && offered.includes(remembered) ? remembered : null;
}

/** Whether the person is signing in, or making an account: only the words and a name differ. */
export type SignInMode = 'sign-in' | 'sign-up';

/** What the screen says for each mode, unless the page that shows it gives its own. */
export const MODE_WORDS: Record<
  SignInMode,
  { title: string; hint: string; question: string; action: string }
> = {
  'sign-in': {
    title: 'Sign in to Consola Cloud',
    hint: 'Open your workspaces, or create your first one.',
    question: 'New to Consola Cloud?',
    action: 'Create an account',
  },
  'sign-up': {
    title: 'Create your Consola Cloud account',
    hint: 'You’ll create a workspace or join one next.',
    question: 'Have an account?',
    action: 'Sign in',
  },
};

/** How many digits an emailed code has: the API's (`SIGN_IN_CODE_LENGTH`). */
export const CODE_LENGTH = 6;

/** How long an emailed code works, in minutes: the API's (`SIGN_IN_CODE_MINUTES`). */
export const CODE_MINUTES = 10;

/**
 * How long, in seconds, before another code may be asked for. The API sends at most three a
 * minute to one client, so waiting this long between them never meets that limit.
 */
export const RESEND_WAIT_SECONDS = 30;

/** The code's digits in what was typed or pasted ("482 915", "482-915"), at most `CODE_LENGTH`. */
export function codeDigits(input: string): string {
  return input.replaceAll(/\D/g, '').slice(0, CODE_LENGTH);
}

/** Whether `code` is whole: every digit there. */
export function isWholeCode(code: string): boolean {
  return code.length === CODE_LENGTH && /^\d+$/.test(code);
}

/** The longest address the API takes. */
const EMAIL_MAX = 254;

/** An address as it is sent: trimmed. The API lowercases it. */
export function normalEmail(input: string): string {
  return input.trim();
}

/**
 * What is wrong with an address before a code is sent to it, or null. It checks the shape only
 * (something, an `@`, a dotted domain): whether mail reaches it is the code's to find out.
 */
export function emailProblem(input: string): string | null {
  const email = normalEmail(input);
  if (email === '') return 'Enter your email address.';
  if (email.length > EMAIL_MAX || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return 'Enter an email address like name@company.com.';
  }
  return null;
}

/** What is wrong with the name typed to sign up, or null. */
export function nameProblem(input: string): string | null {
  return input.trim() === '' ? 'Enter your name.' : null;
}

/** Why an emailed code did not sign the person in. */
export type CodeRefusal =
  | 'wrong'
  | 'expired'
  | 'too-many-tries'
  | 'too-many-requests'
  | 'unavailable';

/** What asking for a code answered. */
export type SendCodeAnswer =
  | { kind: 'sent' }
  | {
      kind: 'refused';
      reason: 'invalid-email' | 'early-access-only' | 'too-many-requests' | 'unavailable';
    };

/** What signing in with a code answered. */
export type CodeAnswer = { kind: 'signed-in' } | { kind: 'refused'; reason: CodeRefusal };

/** "0:24": the seconds left before another code may be asked for. */
export function waitWords(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
