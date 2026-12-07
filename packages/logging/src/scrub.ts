export const REDACTED = '[redacted]';

const REDACT_KEYS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'headers',
  'hostHeaders',
  'token',
  'accessToken',
  'refreshToken',
  'idToken',
  'userToken',
  'botToken',
  'gitToken',
  'gitTokens',
  'writeGitToken',
  'newToken',
  'secret',
  'secrets',
  'clientSecret',
  'signingSecret',
  'authSecret',
  'githubWebhookSecret',
  'sessionSecrets',
  'password',
  'apiKey',
  'resendApiKey',
  'modelKey',
  'modelKeys',
  'privateKey',
  'passPrivateKey',
  'connectionSecretsKey',
  'sessionSecretsKey',
  'pass',
  'grant',
  'ticket',
  'credential',
  'credentials',
];

/** Each key at the top level, one level deep and two levels deep, in pino's path syntax. */
export const REDACT_PATHS: readonly string[] = REDACT_KEYS.flatMap((key) => {
  const step = /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `["${key}"]`;
  return [step.replace(/^\./, ''), `*${step}`, `*.*${step}`];
});

const CREDENTIAL_PARAMS = [
  'grant',
  'consola_link_grant',
  'wsTicket',
  'ticket',
  'pass',
  'token',
  'access_token',
  'code',
  'state',
  'key',
  'sig',
  'signature',
  'secret',
  'password',
];

// A run of characters inside a JSON string: an escaped quote or whitespace ends it, as a raw one
// does, so a replacement never leaves an escape half done.
const escaped = String.raw`\\(?:u[0-9a-fA-F]{4}|[\\/bf])`;
const run = (stop: string) => `(?:[^\\s"\\\\${stop}]|${escaped})*`;
// At most 32 characters, so a long run of letters with no `://` costs each position a few steps,
// not the rest of the run: unbounded, a 32 KiB word took a second and 512 KiB minutes.
const SCHEME = '[a-zA-Z][a-zA-Z0-9+.-]{0,31}://';

const USER_INFO = new RegExp(`(${SCHEME})[^\\s"\\\\/?#@]+@`, 'g');
// Every URL matches, its query string or not, so none is read again from a later position.
const URL_WITH_QUERY = new RegExp(`(${SCHEME}${run('?#')})(\\?${run('')})?`, 'g');
const CREDENTIAL_PARAM = new RegExp(`([?&](?:${CREDENTIAL_PARAMS.join('|')})=)${run('&#')}`, 'gi');
const AUTH_SCHEME = /\b([Bb]earer|Basic)\s+[A-Za-z0-9._~+/-]+=*/g;

/** The forms a secret takes in a written line: raw, URL-encoded and JSON-escaped. */
function formsOf(secrets: Iterable<string>): string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (secret === '') continue;
    forms.add(secret);
    forms.add(encodeURIComponent(secret));
    forms.add(JSON.stringify(secret).slice(1, -1));
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

/**
 * The text with every secret, URL query string, credential query parameter, URL user info and
 * `Bearer`/`Basic` credential replaced by `[redacted]`.
 */
export function scrub(text: string, secrets: Iterable<string>): string {
  let out = text;
  for (const form of formsOf(secrets)) out = out.split(form).join(REDACTED);
  return out
    .replaceAll(USER_INFO, `$1${REDACTED}@`)
    .replaceAll(URL_WITH_QUERY, (url, beforeQuery: string, query?: string) =>
      query === undefined ? url : `${beforeQuery}?${REDACTED}`,
    )
    .replaceAll(CREDENTIAL_PARAM, `$1${REDACTED}`)
    .replaceAll(AUTH_SCHEME, `$1 ${REDACTED}`);
}

const secretSources = new Set<() => Iterable<string>>();

/** Remembers a logger's secrets, so spans are scrubbed of them too. */
export function rememberSecrets(source: () => Iterable<string>): void {
  secretSources.add(source);
}

/** Every secret a logger of this process holds now. */
export function knownSecrets(): string[] {
  return [...secretSources].flatMap((source) => [...source()]);
}
