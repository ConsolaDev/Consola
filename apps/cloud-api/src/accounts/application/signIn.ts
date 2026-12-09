import { joinRefusal } from '../domain/joinRule.js';
import type { AllowedDomains, JoinRefusal } from '../domain/joinRule.js';
import { nameForNewAccount } from '../domain/person.js';
import { signInCodeEmail } from '../domain/signInCodeEmail.js';
import type { InvitationMailer, PeopleStore } from './ports.js';

/**
 * The account to make for someone signing in for the first time, whichever way they signed in,
 * or why `joinRefusal` turns them away: what their sign-in gave, with the name
 * `nameForNewAccount` makes of it (an emailed code may come with none).
 */
export function accountToCreate<
  Account extends { emailVerified: boolean; name?: string | null; email: string },
>(
  account: Account,
  allowed: AllowedDomains,
): { kind: 'create'; account: Account } | { kind: 'refused'; reason: JoinRefusal } {
  const reason = joinRefusal(account, allowed);
  if (reason !== null) return { kind: 'refused', reason };
  return { kind: 'create', account: { ...account, name: nameForNewAccount(account) } };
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
 * Why a person may not get a new session, or null when they may: `joinRefusal` again, on what is
 * stored now, so someone whose email is no longer verified, or whose domain is no longer allowed,
 * is turned away. A person who does not exist has no verified address.
 */
export async function sessionRefusal(
  people: PeopleStore,
  allowed: AllowedDomains,
  userId: string,
): Promise<JoinRefusal | null> {
  const address = await people.addressOf(userId);
  if (address === null) return 'email_not_verified';
  return joinRefusal(address, allowed);
}
