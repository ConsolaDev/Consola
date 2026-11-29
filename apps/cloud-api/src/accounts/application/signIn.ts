import { mayJoin } from '../domain/joinRule.js';
import { nameForNewAccount } from '../domain/person.js';
import { signInCodeEmail } from '../domain/signInCodeEmail.js';
import type { InvitationMailer, PeopleStore } from './ports.js';

/** Whether an account may be created for this person: `mayJoin`, before the account exists. */
export function mayCreateAccount(person: { emailVerified: boolean }): boolean {
  return mayJoin(person);
}

/**
 * The account to make for someone signing in for the first time, whichever way they signed in,
 * or null when `mayJoin` turns them away: what their sign-in gave, with the name
 * `nameForNewAccount` makes of it (an emailed code may come with none).
 */
export function accountToCreate<
  Account extends { emailVerified: boolean; name?: string | null; email: string },
>(account: Account): Account | null {
  if (!mayCreateAccount(account)) return null;
  return { ...account, name: nameForNewAccount(account) };
}

/**
 * Emails a sign-in code to `email`, in `signInCodeEmail`'s words, naming the web app's host
 * (`publicUrl`'s). `failed` covers every way it did not go; nothing throws.
 */
export function sendSignInCode(
  ports: { mailer: InvitationMailer; publicUrl: string },
  message: { email: string; code: string; idempotencyKey: string },
): Promise<'sent' | 'failed'> {
  const words = signInCodeEmail({ code: message.code, webHost: new URL(ports.publicUrl).host });
  return ports.mailer.send({
    to: message.email,
    ...words,
    idempotencyKey: message.idempotencyKey,
  });
}

/**
 * Whether a person may get a new session: `mayJoin` again, on what is stored now, so someone
 * whose email is no longer verified is turned away. A person who does not exist may not.
 */
export async function mayStartSession(people: PeopleStore, userId: string): Promise<boolean> {
  const emailVerified = await people.emailVerified(userId);
  if (emailVerified === null) return false;
  return mayJoin({ emailVerified });
}
