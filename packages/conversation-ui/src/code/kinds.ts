/**
 * What a piece of code is, and so its colour (`cui-code-<kind>` in `styles.css`, whose colours are
 * Radix Themes' tokens, so light and dark follow the page's theme with nothing drawn again). Text
 * of no kind keeps the block's own colour.
 *
 * Each kind lists the TextMate scopes it covers; the most specific scope wins, and of two alike,
 * the later kind.
 */
export const TOKEN_KINDS = {
  punctuation: [
    'punctuation',
    'meta.brace',
    'meta.delimiter',
    'keyword.operator',
    'storage.type.function.arrow',
    'meta.separator',
  ],
  keyword: [
    'keyword',
    'storage',
    'keyword.operator.expression',
    'keyword.operator.new',
    'keyword.operator.logical.python',
    'keyword.operator.word',
    'keyword.other.unit',
    'variable.language',
    'entity.other.attribute-name.pseudo-class',
    'punctuation.definition.keyword',
    'support.type.object.module',
  ],
  string: [
    'string',
    'punctuation.definition.string',
    'markup.inline.raw',
    'meta.attribute-selector string',
  ],
  escape: [
    'constant.character',
    'string.regexp',
    'constant.other.placeholder',
    'punctuation.section.embedded',
    'punctuation.definition.template-expression',
  ],
  constant: [
    'constant',
    'support.constant',
    'variable.other.enummember',
    'variable.other.constant.object.property',
    'constant.other.option',
  ],
  function: [
    'entity.name.function',
    'support.function',
    'meta.function-call entity.name.command',
    'entity.name.command',
    'meta.function-call.generic',
    'variable.function',
  ],
  type: [
    'entity.name.type',
    'entity.name.class',
    'entity.name.namespace',
    'entity.name.section.group-title',
    'entity.name.section.toml',
    'entity.other.inherited-class',
    'support.type',
    'support.class',
    'storage.type.java',
    'storage.type.built-in',
    'entity.name.scope-resolution',
  ],
  property: [
    'support.type.property-name',
    'punctuation.support.type.property-name',
    'variable.other.key.toml',
    'variable.key.toml',
    'meta.object-literal.key',
    'entity.name.tag.yaml',
    'variable.other.property',
    'variable.other.object.property',
    'support.type.vendored.property-name',
    'keyword.other.definition.ini',
    'support.type.property-name.toml',
    'entity.name.tag.toml',
  ],
  variable: [
    'variable.parameter',
    'variable.other.normal.shell',
    'variable.other.bracket.shell',
    'variable.other.positional',
    'variable.other.special',
    'punctuation.definition.variable',
    'variable.css',
    'variable.scss',
  ],
  tag: ['entity.name.tag', 'punctuation.definition.tag', 'support.class.component'],
  attribute: ['entity.other.attribute-name'],
  comment: ['comment', 'punctuation.definition.comment', 'comment punctuation'],
  heading: ['markup.heading', 'entity.name.section.markdown', 'markup.heading punctuation'],
  link: ['markup.underline.link', 'string.other.link', 'constant.other.reference.link'],
  inserted: ['markup.inserted', 'punctuation.definition.inserted'],
  deleted: ['markup.deleted', 'punctuation.definition.deleted'],
  hunk: ['meta.diff.header', 'meta.diff.range', 'meta.diff.index', 'meta.separator.diff'],
} as const satisfies Record<string, readonly string[]>;

/** Code inside a string (`${…}`), which takes the block's own colour again, not the string's. */
export const PLAIN_SCOPES = ['meta.template.expression', 'meta.embedded'];

export type TokenKind = keyof typeof TOKEN_KINDS;

/** One piece of a line, with what it is. */
export interface CodeToken {
  readonly text: string;
  readonly kind: TokenKind | null;
}

/** A line's pieces, its line ending in the last: together, the line's exact text. */
export type CodeLine = readonly CodeToken[];
