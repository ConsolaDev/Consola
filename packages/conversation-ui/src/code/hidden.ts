/**
 * Whether code holds characters that draw nothing, or turn the text around them, so that what is
 * drawn is not all that is copied: control characters, every character Unicode says to ignore by
 * default (zero-width ones, variation selectors, fillers, tags) and every format character (the
 * marks that turn a text's direction among them).
 *
 * Two kinds are part of ordinary writing, and are none of these:
 *
 * - an emoji's own joiner, variation selector and tags, inside an emoji;
 * - a joiner or a non-joiner (U+200D, U+200C) between letters of a script that is written with
 *   them, such as Persian or Hindi.
 */

const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/u;

const PICTURE = String.raw`\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?`;
/** Scripts written with joiners and non-joiners. */
const JOINED = [
  ...['Arabic', 'Syriac', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil'],
  ...['Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Khmer', 'Myanmar', 'Tibetan'],
]
  .map((script) => String.raw`\p{Script=${script}}`)
  .join('');

/** What ordinary writing holds, taken out before the code is looked at. */
const ORDINARY = [
  /[\t\n\r]/gu,
  // The three flags that are spelled with tags: England's, Scotland's and Wales's.
  /\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}/gu,
  new RegExp(`${PICTURE}(?:\u200d${PICTURE})*|[0-9#*]\ufe0f\u20e3`, 'gu'),
  new RegExp(`(?<=[${JOINED}])[\u200c\u200d](?=[${JOINED}])`, 'gu'),
  // Format characters that are drawn: the Arabic and other signs that span the digits after them.
  /[\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2\u{110bd}\u{110cd}]/gu,
];

export function holdsHiddenCharacters(code: string): boolean {
  if (!UNSEEN.test(code.replaceAll(ORDINARY[0] ?? '', ''))) return false;
  let rest = code;
  for (const ordinary of ORDINARY) rest = rest.replaceAll(ordinary, '');
  return UNSEEN.test(rest);
}
