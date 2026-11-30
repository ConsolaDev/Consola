const FAMILY_PREFIXES = ['Claude ', 'GPT-', 'GPT ', 'Gemini ', 'Muse ', 'Grok '] as const;

// Words that describe a variant within a family rather than name a model. Off the
// family's native provider there is no icon saying which family "4 Pro" belongs to.
const VARIANT_WORDS = new Set([
  'pro',
  'flash',
  'mini',
  'max',
  'lite',
  'nano',
  'ultra',
  'plus',
  'fast',
  'turbo',
  'preview',
  'latest',
  'thinking',
  'reasoning',
  'build',
  'code',
  'image',
  'vision',
  'audio',
  'live',
  'custom',
  'tools',
  'exp',
  'experimental',
  'chat',
  'tts',
  'stt',
  'non',
  'transcribe',
]);

const VERSION = /^v?\d+(?:\.\d+)*[a-z]?$/i;

const VENDOR_PREFIX = /^[A-Z][\w.&\- ]{0,24}: (?=\S)/;

export function modelShortName(
  name: string,
  nativeFamilies: readonly string[],
): string | undefined {
  const unprefixed = name.replace(VENDOR_PREFIX, '');
  const short =
    withoutFamily(unprefixed, nativeFamilies) ?? (namesModel(unprefixed) ? unprefixed : name);
  return short === name ? undefined : short;
}

function withoutFamily(name: string, nativeFamilies: readonly string[]): string | undefined {
  const prefix = FAMILY_PREFIXES.find((candidate) => name.startsWith(candidate));
  if (!prefix) return undefined;
  const rest = name.slice(prefix.length).trim();
  const keep = nativeFamilies.includes(prefix)
    ? nonVersionWords(rest).length > 0
    : namesModel(rest);
  if (!keep) return undefined;
  return /\s/.test(rest) ? rest : rest.replaceAll('-', ' ');
}

const isLineTerminator = (char: string): boolean =>
  char === '\n' || char === '\r' || char === '\u2028' || char === '\u2029';

/**
 * `text` with each parenthetical, from `(` to the first `)` on its line, as a space:
 * `text.replaceAll(/\(.*?\)/g, ' ')`, without its time in the square of many unclosed `(`.
 */
function withoutParentheticals(text: string): string {
  let result = '';
  let copied = 0;
  // The first `)` and the first line terminator after the `(` last looked at, kept while ahead.
  let close = -1;
  let lineEnd = -1;
  let open = text.indexOf('(');
  while (open !== -1) {
    if (close <= open) close = text.indexOf(')', open + 1);
    if (close === -1) break;
    if (lineEnd <= open) {
      lineEnd = open + 1;
      while (lineEnd < text.length && !isLineTerminator(text.charAt(lineEnd))) lineEnd += 1;
    }
    if (lineEnd < close) {
      open = text.indexOf('(', open + 1);
      continue;
    }
    result += `${text.slice(copied, open)} `;
    copied = close + 1;
    open = text.indexOf('(', copied);
  }
  return result + text.slice(copied);
}

function nonVersionWords(text: string): readonly string[] {
  return withoutParentheticals(text)
    .split(/[\s-]+/)
    .filter((word) => word.length > 0 && !VERSION.test(word));
}

function namesModel(text: string): boolean {
  return nonVersionWords(text).some((word) => !VARIANT_WORDS.has(word.toLowerCase()));
}
