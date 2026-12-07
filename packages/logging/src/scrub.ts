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

/**
 * The credentials Consola handles, each by its literal prefix, wherever a run of token characters
 * starts: a JWT (a pass, a grant), GitHub's tokens (a stateless installation token's dots
 * included), Anthropic's keys, an OpenAI key of credible length, Slack's tokens and E2B's keys. A
 * runtime error quotes them in its first line (V8's `JSON.parse` the start of its input, undici's
 * `Headers.append` the whole value), which `secrets` may not hold yet. The lookbehind starts a
 * match only where a run starts (after a character of none, or a JSON escape such as `\n`), so a
 * run of prefixes is read once, never once per prefix.
 */
const TOKEN_SHAPES = [
  String.raw`eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*`,
  'gh[pousr]_[A-Za-z0-9_.-]{6,}',
  'github_pat_[A-Za-z0-9_]{6,}',
  'sk-ant-[A-Za-z0-9_-]{3,}',
  'sk-[A-Za-z0-9_-]{32,}',
  'xox[abpors]-[0-9][A-Za-z0-9-]{4,}',
  'e2b_[A-Za-z0-9]{20,}',
];
const RUN_START = String.raw`(?:(?<![A-Za-z0-9_-])|(?<=\\[nrtbf]))`;
const TOKEN_SHAPE = new RegExp(`${RUN_START}(?:${TOKEN_SHAPES.join('|')})`, 'g');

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
 * The text with every secret, URL query string, credential query parameter, URL user info,
 * `Bearer`/`Basic` credential and token of a known shape replaced by `[redacted]`.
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
    .replaceAll(AUTH_SCHEME, `$1 ${REDACTED}`)
    .replaceAll(TOKEN_SHAPE, REDACTED);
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
