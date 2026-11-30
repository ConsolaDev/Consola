/**
 * The context references a message's text holds (`[label](t3-context://v1/<kind>/<id>)`), read
 * and replaced: t3's `collectComposerContextReferences` and `replaceComposerContextReferences`,
 * from `shared`'s `composerContextReferences.ts`, with the href and label rules they read. The
 * rest of that file writes the references and envelopes the composer sends, which this package
 * does not.
 *
 * Cut: t3 skips a reference inside a closed fenced code block, found with a markdown parser
 * (`unified` with `remark-parse`, which this package does not carry); here every reference
 * counts. Its one reader, `../userMessage.ts`' `resolveUserMessageFileCards`, answers the same
 * either way: a closed fence leaves its markers in the text, so a message holding one is never
 * file cards alone. A reader that rewrites text by its references, and must leave code alone,
 * needs the fence check back first.
 */
import { COMPOSER_CONTEXT_LABEL_MAX_CHARS } from '@consola/conversation';
import type { ComposerContextId, ComposerContextKind } from '@consola/conversation';

const CONTEXT_PROTOCOL = 't3-context:';
const COMPOSER_CONTEXT_HREF_PREFIX = `${CONTEXT_PROTOCOL}//v1/`;
const CONTEXT_KIND_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const CONTEXT_ID_PATTERN = /^[a-z0-9_-]{1,128}$/i;
const MAX_LINK_LABEL_LENGTH = 512;
const CONTEXT_LINK = new RegExp(
  String.raw`(!?)\[([^[\]\n]{0,${MAX_LINK_LABEL_LENGTH}})\]\((${COMPOSER_CONTEXT_HREF_PREFIX}[^\s)]{1,200})\)`,
  'g',
);

export function parseComposerContextHref(
  href: string,
): { kind: ComposerContextKind; contextId: ComposerContextId } | null {
  if (!href.startsWith(COMPOSER_CONTEXT_HREF_PREFIX)) return null;
  const rest = href.slice(COMPOSER_CONTEXT_HREF_PREFIX.length);
  const parts = rest.split('/');
  if (parts.length !== 2) return null;
  const [kind, contextId] = parts as [string, string];
  if (!CONTEXT_KIND_PATTERN.test(kind) || !CONTEXT_ID_PATTERN.test(contextId)) return null;
  return { kind, contextId: contextId as ComposerContextId };
}

export function sanitizeComposerContextLabel(label: string, kind: ComposerContextKind): string {
  const normalized = label
    .replaceAll(/[[\]\\\r\n]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
  let end = COMPOSER_CONTEXT_LABEL_MAX_CHARS;
  const before = normalized.charCodeAt(end - 1);
  const after = normalized.charCodeAt(end);
  if (before >= 0xd8_00 && before <= 0xdb_ff && after >= 0xdc_00 && after <= 0xdf_ff) end--;
  const cleaned = normalized.slice(0, end);
  return cleaned.length > 0 ? cleaned : kind;
}

export interface ComposerContextReferenceOccurrence {
  kind: ComposerContextKind;
  contextId: ComposerContextId;
  label: string;
  image: boolean;
  source: string;
  start: number;
  end: number;
}

export function collectComposerContextReferences(
  text: string,
): ComposerContextReferenceOccurrence[] {
  const occurrences: ComposerContextReferenceOccurrence[] = [];
  if (!text.includes('](t3-context:')) return occurrences;
  for (const match of text.matchAll(CONTEXT_LINK)) {
    const start = match.index;
    const end = start + match[0].length;
    const parsed = parseComposerContextHref(match[3]!);
    if (!parsed) continue;
    occurrences.push({
      ...parsed,
      label: sanitizeComposerContextLabel(match[2]!, parsed.kind),
      image: match[1] === '!',
      source: match[0],
      start,
      end,
    });
  }
  return occurrences;
}

export function replaceComposerContextReferences(
  text: string,
  replace: (occurrence: ComposerContextReferenceOccurrence) => string,
): string {
  let result = '';
  let cursor = 0;
  for (const occurrence of collectComposerContextReferences(text)) {
    result += text.slice(cursor, occurrence.start) + replace(occurrence);
    cursor = occurrence.end;
  }
  return result + text.slice(cursor);
}
