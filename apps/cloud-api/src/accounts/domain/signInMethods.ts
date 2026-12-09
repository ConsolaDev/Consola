/**
 * The ways a person signs in, in the order the sign-in page offers them: Google, GitHub, and a
 * code sent to their email. Each signs in and signs up alike: the first sign-in with a verified
 * address makes the account (`joinRefusal`).
 */
export const SIGN_IN_METHODS = ['google', 'github', 'email'] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

/** What the deployment is set up for, beside Google, which it always is. */
export type SignInSetup = {
  /** A GitHub OAuth app to sign in with (`GITHUB_SIGN_IN_CLIENT_ID` and its secret). */
  github: boolean;
  /** A mailer to send the codes with (`RESEND_API_KEY`, `EMAIL_FROM`). */
  email: boolean;
};

/** The ways this deployment offers, in `SIGN_IN_METHODS`' order: Google always, the rest when set up. */
export function offeredSignInMethods(setup: SignInSetup): SignInMethod[] {
  return SIGN_IN_METHODS.filter((method) => method === 'google' || setup[method]);
}

/** How many digits an emailed sign-in code has. */
export const SIGN_IN_CODE_LENGTH = 6;

/** How long an emailed sign-in code works, in minutes, once. */
export const SIGN_IN_CODE_MINUTES = 10;

/** How many wrong tries a code takes before it stops working, and a new one is needed. */
export const SIGN_IN_CODE_ATTEMPTS = 3;
