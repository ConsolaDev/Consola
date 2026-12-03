/**
 * How an item's text is read, in the one place both its drawing and its copying take it from: the
 * plugins, and `readMarkdown`, which answers nothing for a text that is over the limits
 * (`limits.ts`) or that the parser fails on, so a caller always has the plain text to fall back to.
 */
import type { ReactElement } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Options } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';

import { limitTree, withinLimits } from './limits.ts';
import { CONVERSATION_SANITIZE_SCHEMA } from './sanitizeSchema.ts';

type Plugins = NonNullable<Options['rehypePlugins']>;

/** The tree is checked last, before its HTML is parsed. */
const REMARK_PLUGINS: Plugins = [remarkGfm, limitTree];

/**
 * Footnotes' ids unprefixed, as the allowlist prefixes every id itself (`CLOBBER_PREFIX`): with
 * both, a note's id read `user-content-user-content-fn-1` while its link said `#user-content-fn-1`.
 */
const REMARK_REHYPE_OPTIONS: NonNullable<Options['remarkRehypeOptions']> = { clobberPrefix: '' };

/** Raw HTML parsed into the tree, then the tree cleaned with the allowlist. */
const REHYPE_PLUGINS: Plugins = [rehypeRaw, [rehypeSanitize, CONVERSATION_SANITIZE_SCHEMA]];

export interface ReadMarkdownOptions {
  readonly components?: Options['components'];
  /** Plugins that see the Markdown tree. */
  readonly remarkPlugins?: Plugins;
  /** Plugins that see the cleaned tree. */
  readonly rehypePlugins?: Plugins;
}

/** A text's elements, or null for one that is drawn as plain text. Never throws. */
export function readMarkdown(
  text: string,
  { components, remarkPlugins = [], rehypePlugins = [] }: ReadMarkdownOptions,
): ReactElement | null {
  if (!withinLimits(text)) return null;
  try {
    // A function of its options, with no state of its own.
    return ReactMarkdown({
      children: text,
      ...(components === undefined ? {} : { components }),
      rehypePlugins: [...REHYPE_PLUGINS, ...rehypePlugins],
      remarkPlugins: [...REMARK_PLUGINS, ...remarkPlugins],
      remarkRehypeOptions: REMARK_REHYPE_OPTIONS,
    });
  } catch {
    return null;
  }
}
