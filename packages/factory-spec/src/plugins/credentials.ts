/*
 * The placeholders a plugin's server leaves to fill, and the credentials it wrote in instead. A guess
 * at what is one, on the safe side: what looks like a credential is left out, and never repeated in a
 * problem's words. Internal.
 */

/** `${NAME}`, `${NAME:-default}` or `${user_config.NAME}`. */
const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_.]{0,99})(?::-([^{}]*))?\}/g;

/** What the machine or Claude Code fills by itself: nobody is asked for it. */
const isGiven = (name: string): boolean =>
  name.startsWith('CLAUDE_') || ['HOME', 'PATH', 'PWD', 'TMPDIR', 'USER'].includes(name);

/** The names a person has to fill in these texts, sorted, each once. */
export function needsIn(texts: readonly string[]): string[] {
  const names = new Set<string>();
  for (const text of texts) {
    for (const found of text.matchAll(PLACEHOLDER)) {
      if (!isGiven(found[1])) names.add(found[1]);
    }
  }
  return [...names].sort();
}

export const hasPlaceholder = (text: string): boolean => text.search(PLACEHOLDER) !== -1;

/** What a text says itself: its placeholders taken out, their defaults left in. */
const literalText = (text: string): string =>
  text.replace(PLACEHOLDER, (_all, _name, fallback?: string) => ` ${fallback ?? ''} `);

/** How well-known credentials start, with a digit somewhere after it (`npm_config_registry` has none). */
const KNOWN_TOKEN =
  /(?:^|[^A-Za-z0-9])(?:sk-|sk_|rk_|gh[opusr]_|github_pat_|glpat-|xox[a-z]-|xapp-|lin_api_|npm_|AKIA|ASIA|AIza|ya29\.|eyJ|hf_|pypi-|shpat_)(?=[A-Za-z_.-]*\d)[A-Za-z0-9_.-]{10,}/;
const PRIVATE_KEY = /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----/;
/** A commit or a digest a package is pinned to, which is no secret. */
const PINNED = /(?:[@#]|sha256:|sha512[:-])[0-9a-f]{7,128}(?![0-9A-Za-z])/g;

const count = (text: string, kind: RegExp): number => (text.match(kind) ?? []).length;

/** A run of characters nobody types by hand. */
function isRandom(run: string): boolean {
  if (run.length < 24) return false;
  const digits = count(run, /\d/g);
  if (/^[0-9a-fA-F]{32,}$/.test(run)) return digits > 0 && digits < run.length;
  if (digits < 3) return false;
  const upper = count(run, /[A-Z]/g);
  const lower = count(run, /[a-z]/g);
  if (upper >= 2 && lower >= 2) return true;
  return run.length >= 32 && digits >= 6 && upper + lower > 0 && /^[A-Za-z0-9]+$/.test(run);
}

/** Whether a text holds something shaped like a token. */
export function holdsToken(text: string): boolean {
  const literal = literalText(text).replace(PINNED, ' ');
  if (KNOWN_TOKEN.test(literal) || PRIVATE_KEY.test(literal)) return true;
  return literal.split(/[^A-Za-z0-9_-]+/).some(isRandom);
}

const SECRET_WORD = 'api[-_]?key|access[-_]?key|token|secret|password|passwd|credential';
const SECRET_HEADER = new RegExp(
  `^(?:proxy-)?authorization$|^cookie$|${SECRET_WORD}|[-_]key$|[-_]auth$`,
  'i',
);
const SECRET_VARIABLE = new RegExp(`${SECRET_WORD}|_key$|_pat$|_auth$|_pass$`, 'i');
const SECRET_FLAG = new RegExp(`^-{1,2}[\\w-]*(?:${SECRET_WORD})$`, 'i');
const SECRET_PAIR = new RegExp(`^-{0,2}[\\w-]*(?:${SECRET_WORD})=`, 'i');
const SECRET_PARAMETER = new RegExp(`^(?:${SECRET_WORD}|key|auth|sig|signature)$`, 'i');

/** A value that could be a credential by the name it is given to: long, all literal, and no address. */
const couldBeSecret = (value: string): boolean =>
  value.trim().length >= 8 && !hasPlaceholder(value) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value);

export const isSecretHeader = (name: string, value: string): boolean =>
  (SECRET_HEADER.test(name) && value.trim() !== '' && !hasPlaceholder(value)) || holdsToken(value);

export const isSecretVariable = (name: string, value: string): boolean =>
  (SECRET_VARIABLE.test(name) && couldBeSecret(value)) || holdsToken(value);

/** Whether an address holds a password, or a credential among its parameters. */
export function isSecretAddress(url: string): boolean {
  if (holdsToken(url)) return true;
  const login = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)@/i.exec(url);
  if (login && literalText(login[1]).replace(/[\s:]/g, '') !== '') return true;
  const query = /\?([^#]*)/.exec(url)?.[1] ?? '';
  return query.split('&').some((pair) => {
    const at = pair.indexOf('=');
    if (at === -1) return false;
    const value = pair.slice(at + 1);
    return value !== '' && !hasPlaceholder(value) && SECRET_PARAMETER.test(pair.slice(0, at));
  });
}

export const REMOVED = '[removed]';

/** A command's arguments, with `[removed]` where one is a credential; `removed` says whether any was. */
export function safeArguments(args: readonly string[]): { args: string[]; removed: boolean } {
  let removed = false;
  const safe = args.map((arg, index) => {
    const pair = SECRET_PAIR.exec(arg);
    if (pair && couldBeSecret(arg.slice(pair[0].length))) {
      removed = true;
      return `${pair[0]}${REMOVED}`;
    }
    const flagged =
      index > 0 && SECRET_FLAG.test(args[index - 1]) && !arg.startsWith('-') && couldBeSecret(arg);
    if (flagged || holdsToken(arg)) {
      removed = true;
      return REMOVED;
    }
    return arg;
  });
  return { args: safe, removed };
}
