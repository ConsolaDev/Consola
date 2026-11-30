import { yaml, yamlFrontmatter } from '@codemirror/lang-yaml';
import { defineLanguageFacet, Language } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { GFM, parser as markdownParser } from '@lezer/markdown';
import { isMarkdownPath } from '../domain/markdownView';

/**
 * Markdown as GitHub writes it, straight from its parser: CodeMirror's Markdown package would
 * bring HTML, CSS and JavaScript along for HTML inside Markdown, which no agent or skill file
 * needs, and more than doubles what the page loads. Its tree both shades the source and draws
 * the rendered view (`markdownRendered.ts`).
 */
const markdownLanguage = new Language(
  defineLanguageFacet({}),
  markdownParser.configure(GFM),
  [],
  'markdown',
);

/**
 * The language a file is read in, by its name: YAML for `.yaml` and `.yml`, Markdown with YAML
 * front matter for `.md` (an agent, an automation, a skill's `SKILL.md`), plain text otherwise.
 */
export function languageFor(path: string): Extension {
  if (/\.ya?ml$/i.test(path)) return yaml();
  if (isMarkdownPath(path)) return yamlFrontmatter({ content: markdownLanguage });
  return [];
}
