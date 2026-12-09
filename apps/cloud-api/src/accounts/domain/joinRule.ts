/**
 * The domains whose addresses may sign in during early access (`ALLOWED_EMAIL_DOMAINS`),
 * lowercase. Null lets every verified address in. A domain matches exactly: `eu.sprocket.test` is
 * not `sprocket.test`.
 */
export type AllowedDomains = readonly string[] | null;

/** Why a person may not sign in here. Each is also the code the web app is sent back with. */
export type JoinRefusal = 'email_not_verified' | 'early_access_only';

/** Whether an address's domain may sign in here, whether or not the address is verified yet. */
export function domainMayJoin(email: string, allowed: AllowedDomains): boolean {
  if (allowed === null) return true;
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  return allowed.includes(domain);
}

/**
 * Why this person may not sign in here, or null when they may: their address must be verified,
 * and at an allowed domain. It is asked before an account is created and before every new
 * session, so every way to sign in meets it. A session already open stays open when the address
 * stops being verified, but not once its domain is no longer allowed (`currentSessionOf`).
 */
export function joinRefusal(
  person: { email: string; emailVerified: boolean },
  allowed: AllowedDomains,
): JoinRefusal | null {
  if (!person.emailVerified) return 'email_not_verified';
  if (!domainMayJoin(person.email, allowed)) return 'early_access_only';
  return null;
}
