/**
 * Who a connection's agents act as: a service account, by an API key or by a client ID and secret,
 * or a person, by their sign-in. Both are always offered; one the server can't do is off. An API
 * key can always be tried, since a server does not say whether it takes one.
 */

export type ActAs = 'service_account' | 'person';

/** How a service account proves who it is. */
export type ServiceMethod = 'api_key' | 'client_credentials';

/** Whether a server can do something: it can, it can't, or it is still being asked. */
export type Way = { kind: 'yes' } | { kind: 'no' } | { kind: 'asking' };

/** What a server takes beside an API key. */
export type Ways = { signIn: Way; clientSecret: Way };

export function actAsOf(auth: ServiceMethod | 'oauth'): ActAs {
  return auth === 'oauth' ? 'person' : 'service_account';
}

/**
 * Which is chosen: what the person chose, while it can be used, else the only one that can. Null
 * while both can, or while that is not known: nothing is chosen for them.
 */
export function actAsNow(chosen: ActAs | null, ways: Ways): ActAs | null {
  if (chosen === 'service_account' || ways.signIn.kind === 'no') return 'service_account';
  return ways.signIn.kind === 'yes' ? chosen : null;
}

/** A service account's two ways, in the order shown: the one the service recommends first. */
export function methodsOf(recommended: ServiceMethod | null): ServiceMethod[] {
  return recommended === 'client_credentials'
    ? ['client_credentials', 'api_key']
    : ['api_key', 'client_credentials'];
}

/** Which of them is chosen: the person's choice or the recommended one, where the server takes it. */
export function methodNow(
  chosen: ServiceMethod | null,
  ways: Ways,
  recommended: ServiceMethod | null,
): ServiceMethod {
  const wanted = chosen ?? recommended ?? 'api_key';
  return wanted === 'client_credentials' && ways.clientSecret.kind !== 'yes' ? 'api_key' : wanted;
}

/** What a person types for a service account. `scope` may stay empty: it then asks for none by name. */
export type Secrets = { apiKey: string; clientId: string; clientSecret: string; scope: string };

export const NO_SECRETS: Secrets = { apiKey: '', clientId: '', clientSecret: '', scope: '' };

const MAX_KEY_CHARS = 4096;
const MAX_CLIENT_ID_CHARS = 512;
const MAX_SCOPE_CHARS = 1000;
/** What a key may hold, as the relay sends it: visible ASCII, space and tab. */
const KEY_CHARACTERS = /^[\t\x20-\x7e]*$/;
/** What a client ID and secret are written with: visible ASCII (a space is pasted by mistake). */
const VISIBLE = /^[\x21-\x7e]+$/;
/** Scopes as one text: words separated by one space. */
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/;

/** What is wrong with a key that was typed, as the API's rules would say, or null. */
export function keyProblem(key: string): string | null {
  if (/[\r\n]/.test(key)) return 'A key is one line: remove the line break.';
  if (!KEY_CHARACTERS.test(key)) {
    return 'A key holds letters, digits, symbols and spaces only: remove the character you pasted with it.';
  }
  return key.length > MAX_KEY_CHARS ? `Use a key of at most ${MAX_KEY_CHARS} characters.` : null;
}

function credentialProblem(name: string, value: string, max: number): string | null {
  if (value === '') return `Enter the ${name}.`;
  if (!VISIBLE.test(value)) {
    return `A ${name} holds letters, digits and symbols only: remove the space or character you pasted with it.`;
  }
  return value.length > max ? `Use a ${name} of at most ${max} characters.` : null;
}

export type SecretProblems = Partial<Record<keyof Secrets, string>>;

/** What is wrong with what was typed, for the way it is sent, as the API's rules would say. */
export function secretProblems(method: ServiceMethod, secrets: Secrets): SecretProblems {
  const { apiKey, clientId, clientSecret, scope } = secrets;
  const found: Record<keyof Secrets, string | null> =
    method === 'api_key'
      ? {
          apiKey: apiKey === '' ? 'Enter the API key.' : keyProblem(apiKey),
          clientId: null,
          clientSecret: null,
          scope: null,
        }
      : {
          apiKey: null,
          clientId: credentialProblem('client ID', clientId, MAX_CLIENT_ID_CHARS),
          clientSecret: credentialProblem('client secret', clientSecret, MAX_KEY_CHARS),
          scope:
            scope !== '' && (scope.length > MAX_SCOPE_CHARS || !SCOPE.test(scope))
              ? `Write scopes separated by one space, at most ${MAX_SCOPE_CHARS} characters.`
              : null,
        };
  const problems: SecretProblems = {};
  for (const field of ['apiKey', 'clientId', 'clientSecret', 'scope'] as const) {
    const problem = found[field];
    if (problem !== null) problems[field] = problem;
  }
  return problems;
}

/** Whether anything of a service account was typed. */
export function keysGiven(secrets: Secrets): boolean {
  return Object.values(secrets).some((value) => value !== '');
}
