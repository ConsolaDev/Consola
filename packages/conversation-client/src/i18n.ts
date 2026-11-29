/**
 * The sentences the client words, in English.
 *
 * t3's client marks every sentence it shows with gt-i18n's `msg`, which keeps the sentence and its
 * values for a translator to read later (`mFallback`, or the page's own `m`). Consola shows its
 * conversations in English, and a browser bundle of this package carries no translation library
 * (gt-i18n reaches General Translation's SDK), so `msg` with values formats the sentence at once,
 * as gt-i18n formats an English source: ICU MessageFormat's simple arguments (`{host}`), `plural`
 * (exact `=n` forms, then English's `one` and `other`, `#` for the number) and `select`
 * (`other` when no case matches), nested to any depth, with `'{'` quoting a brace. A plural's `#`
 * and a `{name, number}` argument are written with English digit grouping (`1,234`), as
 * gt-i18n's ICU formatter writes them; a simple argument is the value as written. A sentence
 * marked with no values stays as written, a template its reader fills in later
 * (`resolve(sentence, values)`, as t3's tool sentences are read). A resolver then formats only
 * what comes with values: `mFallback` hands a formatted sentence back unchanged, so the code that
 * still takes a `resolve` (`MFunctionType`) keeps its shape, and a view that translates later
 * passes its own.
 */

/** A sentence's values: what its `{name}` arguments, plurals and selects read. */
export type MessageValues = Readonly<Record<string, string | number | boolean | null | undefined>>;

/**
 * What turns a marked sentence into the text shown: a sentence `msg` formatted is shown as it is,
 * and a sentence with its values (t3's tool sentences, `resolve(sentence, values)`) is formatted.
 */
export type MFunctionType = (message: string, values?: MessageValues) => string;

/**
 * A sentence in English with its values filled in (ICU MessageFormat, English plural rules), or,
 * with no values, the sentence as written, for a reader to fill in.
 */
export function msg(message: string, values?: MessageValues): string {
  return values === undefined ? message : formatMessage(message, values, undefined);
}

/** The English text of a marked sentence: `msg` already formatted it, unless values come with it. */
export const mFallback: MFunctionType = (message, values) =>
  values === undefined ? message : msg(message, values);

/** English digit grouping, as ICU writes a plural's `#` and a `number` argument. */
const NUMBER_FORMAT = new Intl.NumberFormat('en');

const numberText = (value: number): string =>
  Number.isFinite(value) ? NUMBER_FORMAT.format(value) : String(value);

const valueText = (value: MessageValues[string]): string =>
  value === undefined || value === null ? '' : String(value);

/** The index of the brace that closes the one opened at `openAt`, quotes and nesting counted. */
function closingBrace(text: string, openAt: number): number {
  let depth = 0;
  for (let index = openAt; index < text.length; index += 1) {
    const char = text[index];
    if (char === "'" && (text[index + 1] === '{' || text[index + 1] === '}')) {
      const end = text.indexOf("'", index + 1);
      index = end === -1 ? text.length : end;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** A plural's or a select's cases, `key {message}` each, in the order written. */
function casesOf(text: string): ReadonlyArray<readonly [string, string]> {
  const cases: Array<readonly [string, string]> = [];
  let index = 0;
  while (index < text.length) {
    const openAt = text.indexOf('{', index);
    if (openAt === -1) break;
    const key = text.slice(index, openAt).trim();
    const close = closingBrace(text, openAt);
    if (close === -1) break;
    cases.push([key, text.slice(openAt + 1, close)]);
    index = close + 1;
  }
  return cases;
}

function formatArgument(body: string, values: MessageValues, pound: number | undefined): string {
  const first = body.indexOf(',');
  const name = (first === -1 ? body : body.slice(0, first)).trim();
  if (first === -1) return valueText(values[name]);
  const rest = body.slice(first + 1);
  const second = rest.indexOf(',');
  const kind = (second === -1 ? rest : rest.slice(0, second)).trim();
  const cases = casesOf(second === -1 ? '' : rest.slice(second + 1));
  const pick = (key: string) => cases.find(([caseKey]) => caseKey === key)?.[1];
  if (kind === 'plural' || kind === 'selectordinal') {
    const count = Number(values[name]);
    const chosen = pick(`=${count}`) ?? (count === 1 ? pick('one') : undefined) ?? pick('other');
    return chosen === undefined ? valueText(values[name]) : formatMessage(chosen, values, count);
  }
  if (kind === 'select') {
    const chosen = pick(valueText(values[name])) ?? pick('other');
    return chosen === undefined ? '' : formatMessage(chosen, values, pound);
  }
  if (kind === 'number') {
    const value = values[name];
    return typeof value === 'number' ? numberText(value) : valueText(value);
  }
  // `date` and the other formatted kinds: the value as written.
  return valueText(values[name]);
}

function formatMessage(message: string, values: MessageValues, pound: number | undefined): string {
  let out = '';
  for (let index = 0; index < message.length; index += 1) {
    const char = message[index] ?? '';
    if (char === "'" && message[index + 1] === "'") {
      out += "'";
      index += 1;
    } else if (char === "'" && (message[index + 1] === '{' || message[index + 1] === '}')) {
      const end = message.indexOf("'", index + 1);
      out += message.slice(index + 1, end === -1 ? message.length : end);
      index = end === -1 ? message.length : end;
    } else if (char === '{') {
      const close = closingBrace(message, index);
      if (close === -1) {
        out += message.slice(index);
        break;
      }
      out += formatArgument(message.slice(index + 1, close), values, pound);
      index = close;
    } else if (char === '#' && pound !== undefined) {
      out += numberText(pound);
    } else {
      out += char;
    }
  }
  return out;
}
