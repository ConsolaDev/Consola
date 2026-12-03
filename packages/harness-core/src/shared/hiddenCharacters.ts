/**
 * Characters that draw nothing, or turn the text around them, so that what is
 * drawn is not all there is: control characters, every character Unicode says to ignore by
 * default (zero-width ones, variation selectors, fillers, tags) and every format character (the
 * marks that turn a text's direction among them), and half of a character (a lone surrogate).
 *
 * Two kinds are part of ordinary writing, and are none of these:
 *
 * - an emoji's own joiner, variation selector and tags, inside an emoji;
 * - a joiner or a non-joiner (U+200D, U+200C) between letters of a script that is written with
 *   them, such as Persian or Hindi.
 */

const UNSEEN = String.raw`\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Cs}`;

const PICTURE = String.raw`\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?`;
/** Scripts written with joiners and non-joiners. */
const JOINED = [
  ...['Arabic', 'Syriac', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil'],
  ...['Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Khmer', 'Myanmar', 'Tibetan'],
]
  .map((script) => String.raw`\p{Script=${script}}`)
  .join('');

/** What ordinary writing holds of them. */
const ORDINARY = [
  String.raw`[\t\n\r]`,
  // The three flags that are spelled with tags: England's, Scotland's and Wales's.
  String.raw`\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}`,
  String.raw`${PICTURE}(?:\u200d${PICTURE})*`,
  String.raw`[0-9#*]\ufe0f\u20e3`,
  String.raw`(?<=[${JOINED}])[\u200c\u200d](?=[${JOINED}])`,
  // Format characters that are drawn: the Arabic and other signs that span the digits after them.
  String.raw`[\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2\u{110bd}\u{110cd}]`,
];

/** One piece of ordinary writing, or one character that does not show. */
const PIECES = new RegExp(`(${ORDINARY.join('|')})|[${UNSEEN}]`, 'gu');

/** Whether a text holds characters that do not show. */
export function holdsHiddenCharacters(text: string): boolean {
  for (const [, ordinary] of text.matchAll(PIECES)) {
    if (ordinary === undefined) return true;
  }
  return false;
}

/**
 * A text without the characters that do not show. All in one pass, each judged by the text as it
 * was, half characters (lone surrogates) among them: taking one thing out and then another could
 * join what was either side of it into a hidden character.
 */
export const withoutHiddenCharacters = (text: string): string =>
  text.replaceAll(PIECES, (_piece, ordinary: string | undefined) => ordinary ?? '');

/**
 * A label as it is drawn: on one line, with no character that does not show, and no half of one.
 * What an agent or a program wrote can then neither hide words in a label nor turn it round.
 */
export const cleanLabel = (text: string): string =>
  withoutHiddenCharacters(text.replaceAll(/\s+/gu, ' ')).replaceAll(/ {2,}/gu, ' ').trim();
