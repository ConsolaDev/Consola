/*
 * The placeholders a plugin leaves to fill, and the credentials it wrote in instead. What looks like
 * a credential is taken out, and no problem repeats it. Every check runs on the very text that is
 * kept, already cleaned by its caller.
 *
 * This is a best effort, over text its author already published in their repository, and where it
 * errs it removes too much. It is never the wall: the wall is that Consola runs no command of a
 * plugin's and fills in no value from one. Internal.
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

/** What a text says itself: its placeholders taken out, and their defaults left in. */
const literalText = (text: string): string =>
  text.replace(PLACEHOLDER, (_all, _name, fallback?: string) => ` ${fallback ?? ''} `);

/** A shell's own placeholders: `$NAME`, `$(command)`, a command in backticks, `%NAME%`. */
const SHELL_VALUE = /\$\([^()]*\)|\$[A-Za-z_]\w*|`[^`]*`|%[A-Za-z_]\w*%/g;

/** The word before a credential, which says how to sign in and is none itself. */
const SCHEME =
  /^\s*(?:(?:bearer|basic|token|api-?key|key|oauth|bot|digest|negotiate)(?![A-Za-z0-9])[\s:=]*){1,2}/i;

/** What a value holds beyond its placeholders and a scheme's word: a credential written in. */
function leftover(value: string, inShell: boolean): string {
  const literal = literalText(value);
  return (inShell ? literal.replace(SHELL_VALUE, ' ') : literal)
    .replace(/["'`\\]/g, ' ')
    .replace(SCHEME, '')
    .replace(/[\s:=,;-]+/g, '');
}

/** How well-known credentials start, with a digit somewhere after it (`npm_config_registry` has none). */
const KNOWN_TOKEN =
  /(^|[^A-Za-z0-9])(?:sk-|sk_|rk_|gh[opusr]_|github_pat_|glpat-|xox[a-z]-|xapp-|lin_api_|npm_|AKIA|ASIA|AIza|ya29\.|eyJ|hf_|pypi-|shpat_)(?=[A-Za-z_.-]{0,100}\d)[A-Za-z0-9_.-]{10,}/g;
const PRIVATE_KEY = /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*/g;
/** A long run of characters, and the mark of a commit or a digest before it, which is no secret. */
const LONG_RUN = /(@|#|sha256:|sha512:)?([A-Za-z0-9_-]{24,})/g;

const count = (text: string, kind: RegExp): number => (text.match(kind) ?? []).length;

/** A run of characters nobody types by hand. */
function isRandom(run: string): boolean {
  const digits = count(run, /\d/g);
  if (/^[0-9a-fA-F]{32,}$/.test(run)) return digits > 0 && digits < run.length;
  if (digits < 3) return false;
  const upper = count(run, /[A-Z]/g);
  const lower = count(run, /[a-z]/g);
  if (upper >= 2 && lower >= 2) return true;
  return run.length >= 32 && digits >= 6 && upper + lower > 0 && /^[A-Za-z0-9]+$/.test(run);
}

const SECRET_WORD = 'api[-_]?key|access[-_]?key|token|secret|password|passwd|credentials?';
const SECRET_HEADER = new RegExp(
  `^(?:proxy-)?authorization$|^cookie$|${SECRET_WORD}|[-_]key$|[-_]auth$`,
  'i',
);
/** A whole word of a variable's name, so `MAX_TOKENS` is none. */
const SECRET_VARIABLE = new RegExp(
  `(?:^|_)(?:${SECRET_WORD}|apikey|key|pat|auth|pass)(?:_|$)`,
  'i',
);
const SECRET_FLAG = new RegExp(`^-{1,2}[\\w-]*(?:${SECRET_WORD})$`, 'i');
const SECRET_PARAMETER = new RegExp(`(?:${SECRET_WORD})$|^(?:key|auth|sig|signature)$`, 'i');

/** A value that is a setting whatever its name: a short number, a yes or a no. */
const SETTING = /^\s*(?:\d{1,6}|true|false|yes|no|on|off|none|null)\s*$/i;

/** A value up to where it ends in a command line: quoted, or a run with its placeholders whole. */
const VALUE = `("[^"]*"|'[^']*'|(?:\\$\\{[^{}]*\\}|\\$\\([^()]*\\)|[^\\s"'&;|,)}])+)`;
/** `API_KEY=…`, `--token=…`, `?api_key=…`. */
const PAIR = new RegExp(`((?:^|[^\\w-])[\\w-]*(?:${SECRET_WORD})["']?=)${VALUE}`, 'gi');
/** `--token …`. */
const FLAG = new RegExp(
  `((?:^|\\s)-{1,2}[\\w-]*(?:${SECRET_WORD})\\s+)(?!--[a-z][a-z-]*(?:[=\\s]|$)|-[cdefhinpqtuvy](?:\\s|$))${VALUE}`,
  'gi',
);
/** `Authorization: Bearer …`, `"x-api-key": "…"`. */
const HEADER = new RegExp(
  `((?:^|[^\\w-])(?:(?:proxy-)?authorization|[\\w-]*[-_](?:key|token|secret|password|auth))["']?\\s*[:=]\\s*["']?)((?:(?:bearer|basic|token|digest)\\s+)?)${VALUE}`,
  'gi',
);
/** `curl -u name:password`. */
const LOGIN_FLAG = new RegExp(`((?:^|\\s)(?:-u|--user)[\\s=]+)${VALUE}`, 'gi');
/** `https://name:password@host`. */
const LOGIN = /(\/\/)([^\s/?#"']{1,500})@/g;

export const REMOVED = '[removed]';

export type Redacted = { text: string; removed: boolean };

/**
 * A text with `[removed]` in place of each credential it holds. `inShell` takes a shell's variables
 * (`$NAME`) for placeholders too.
 */
export function redacted(text: string, inShell = false): Redacted {
  let removed = false;
  const gone = (): string => {
    removed = true;
    return REMOVED;
  };
  const isWritten = (value: string): boolean =>
    leftover(value, inShell) !== '' && !SETTING.test(value) && !value.startsWith(REMOVED);
  const named = (all: string, before: string, value: string): string =>
    isWritten(value) && !/^["']?https?:\/\//i.test(value) ? `${before}${gone()}` : all;

  const safe = text
    .replace(PRIVATE_KEY, gone)
    .replace(LOGIN, (all: string, before: string, login: string) =>
      login !== 'git' && isWritten(login) ? `${before}${gone()}@` : all,
    )
    .replace(LOGIN_FLAG, (all: string, before: string, value: string) =>
      value.includes(':') && !/^["']?\d+:\d+["']?$/.test(value) && isWritten(value)
        ? `${before}${gone()}`
        : all,
    )
    .replace(HEADER, (all: string, before: string, scheme: string, value: string) =>
      isWritten(value) ? `${before}${scheme}${gone()}` : all,
    )
    .replace(PAIR, named)
    .replace(FLAG, named)
    .replace(KNOWN_TOKEN, (_all: string, before: string) => `${before}${gone()}`)
    .replace(LONG_RUN, (all: string, mark: string | undefined, run: string) => {
      if (mark !== undefined && /^[0-9a-f]{7,128}$/.test(run)) return all;
      return isRandom(run) ? `${mark ?? ''}${gone()}` : all;
    });
  return { text: safe, removed };
}

/** A header's value that signs in by itself (`Bearer abc`), whatever the header is called. */
const SIGNS_IN = /^\s*(?:basic|bearer|token)\s/i;

export const isSecretHeader = (name: string, value: string): boolean =>
  redacted(value).removed ||
  ((SECRET_HEADER.test(name) || SIGNS_IN.test(value)) && leftover(value, false) !== '');

/** Whether an address holds a password, or a credential among its parameters. */
export function isSecretAddress(address: string): boolean {
  if (redacted(address).removed) return true;
  const [, ...parameters] = address.split(/[?#&;]/);
  return parameters.some((parameter) => {
    const at = parameter.indexOf('=');
    if (at === -1) return false;
    const value = parameter.slice(at + 1);
    return (
      SECRET_PARAMETER.test(decoded(parameter.slice(0, at))) &&
      leftover(value, false) !== '' &&
      !SETTING.test(value)
    );
  });
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function isSecretVariable(name: string, value: string): boolean {
  if (redacted(value).removed) return true;
  if (!SECRET_VARIABLE.test(name) || SETTING.test(literalText(value))) return false;
  if (/^https?:\/\//i.test(value)) return isSecretAddress(value);
  return leftover(value, false) !== '';
}

/** Another flag, clearly: `--word`, `--word=…`, or a short one that commands commonly take. */
const ANOTHER_FLAG = /^(?:--[a-z][a-z-]*(?:=|$)|-[cdefhinpqtuvy]$)/i;
/** `name=` or `--name=` at the start of an argument. */
const ARGUMENT_NAME = /^-{0,2}([\w.-]{1,100})=/;
const NAME_ENDS_SECRET = new RegExp(`(?:${SECRET_WORD})$`, 'i');
const LOGIN_ARGUMENT = /^(?:-u|--user)$/;

const isWrittenIn = (value: string): boolean =>
  leftover(value, false) !== '' && !SETTING.test(value);

/** `name:password`, and not the numbers of a user and a group. */
const isLogin = (value: string): boolean =>
  /^[^:]+:[\s\S]/.test(value) && !/^\d+:\d+$/.test(value) && isWrittenIn(value);

/** An argument that is `name=value` with a secret's name: all of its value is the secret. */
function safePair(arg: string): string | undefined {
  const found = ARGUMENT_NAME.exec(arg);
  if (!found) return undefined;
  const [start, name] = found;
  const value = arg.slice(start.length);
  const isSecret =
    (NAME_ENDS_SECRET.test(name) && isWrittenIn(value)) ||
    isSecretVariable(name.replace(/[-.]/g, '_'), value) ||
    (/^--?u(?:ser)?=/.test(start) && isLogin(value));
  return isSecret ? `${start}${REMOVED}` : undefined;
}

/** Whether an argument is the value of the flag before it, and a secret for that. */
function followsSecretFlag(before: string | undefined, arg: string): boolean {
  if (before === undefined) return false;
  if (LOGIN_ARGUMENT.test(before)) return isLogin(arg);
  return SECRET_FLAG.test(before) && !ANOTHER_FLAG.test(arg) && isWrittenIn(arg);
}

/** A command's arguments, with `[removed]` in place of each credential. */
export function safeArguments(args: readonly string[]): { args: string[]; removed: boolean } {
  let removed = false;
  const safe = args.map((arg, index) => {
    const pair = safePair(arg);
    const whole = pair ?? (followsSecretFlag(args[index - 1], arg) ? REMOVED : undefined);
    const one: Redacted = whole === undefined ? redacted(arg) : { text: whole, removed: true };
    removed = removed || one.removed;
    return one.text;
  });
  return { args: safe, removed };
}
