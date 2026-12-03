/** How an item's text is read, in the one place both its drawing and its copying take it from. */
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import type { Options } from 'react-markdown';

import { CONVERSATION_SANITIZE_SCHEMA } from './sanitizeSchema.ts';

export const REMARK_PLUGINS: NonNullable<Options['remarkPlugins']> = [remarkGfm];

/**
 * Footnotes' ids unprefixed, as the allowlist prefixes every id itself (`CLOBBER_PREFIX`): with
 * both, a note's id read `user-content-user-content-fn-1` while its link said `#user-content-fn-1`.
 */
export const REMARK_REHYPE_OPTIONS: NonNullable<Options['remarkRehypeOptions']> = {
  clobberPrefix: '',
};

/** Raw HTML parsed into the tree. */
export const PARSE_HTML = rehypeRaw;

/** The tree cleaned with the allowlist. */
export const CLEAN: [typeof rehypeSanitize, typeof CONVERSATION_SANITIZE_SCHEMA] = [
  rehypeSanitize,
  CONVERSATION_SANITIZE_SCHEMA,
];
