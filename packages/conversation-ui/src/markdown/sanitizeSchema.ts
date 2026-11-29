/**
 * The allowlist raw HTML in an item is cleaned with: GitHub's (`hast-util-sanitize`'s
 * `defaultSchema`, which `rehype-sanitize` re-exports), as t3 cleans a chat's HTML
 * (`shared/src/markdownHast.ts`, `CHAT_MARKDOWN_SANITIZE_SCHEMA`), less what only t3 needs: its
 * `file`, `sandbox`, `t3-*` and editor link schemes, its image protocols (`file`, `t3-context`)
 * and its data attributes. What it keeps is what agents write that Markdown cannot:
 * `<details>`/`<summary>`, `<br>`, `<kbd>`, `<sub>`/`<sup>`, `<picture>`/`<source>`, `<ins>`,
 * `<del>`, tables. Scripts, styles, frames, forms, embeds and every event handler go.
 *
 * Two changes from GitHub's:
 *
 * - `title` is dropped everywhere, as t3 drops it: a hover text an agent wrote could pose as
 *   Consola's own.
 * - `<style>` is stripped with its text, like `<script>`, rather than unwrapped into a paragraph
 *   of CSS.
 *
 * The allowlist decides which elements and attributes survive, not which images load: a
 * `<source srcset>` passes it with any URL, and so does an `<img src>` on any http address. The
 * image policy (`rehypeImagePolicy.ts`) runs after it for that.
 */
import { defaultSchema } from 'rehype-sanitize';
import type { Options as SanitizeSchema } from 'rehype-sanitize';

export const CONVERSATION_SANITIZE_SCHEMA: SanitizeSchema = {
  ...defaultSchema,
  strip: [...(defaultSchema.strip ?? []), 'style'],
  attributes: {
    ...defaultSchema.attributes,
    '*': (defaultSchema.attributes?.['*'] ?? []).filter((attribute) => attribute !== 'title'),
  },
};
