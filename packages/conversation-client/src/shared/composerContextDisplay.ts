/**
 * A context chip's display text, from t3's `shared` (`composerContextReferences.ts`, its
 * `composerContextProviderTextForDisplay` and the markers it reads), copied: the rest of that
 * file writes the envelopes the composer sends, which this package does not.
 */

const CONTEXT_ENVELOPE_TAG = 't3_context';
const CONTEXT_ENTRY_TAG = 'context';
const ENVELOPE_CLOSE = `</${CONTEXT_ENVELOPE_TAG}>`;
const PROVIDER_MARKER = /\[([A-Z][^[\]:;\n]*): ([^[\];\n]*); ref=([^[\]\s]+)\]/g;
const MARKER_ENVELOPE_PREFIX = `\n\n<${CONTEXT_ENVELOPE_TAG} version="1">\n<${CONTEXT_ENTRY_TAG} kind="`;

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** Text in provider form with each context marker and its envelope read back as `[Kind: label]`. */
export function composerContextProviderTextForDisplay(text: string): string {
  let result = '';
  let cursor = 0;
  for (const match of text.matchAll(PROVIDER_MARKER)) {
    if (match.index < cursor) continue;
    const markerEnd = match.index + match[0].length;
    if (!text.startsWith(MARKER_ENVELOPE_PREFIX, markerEnd)) continue;
    const kindEnd = text.indexOf('"', markerEnd + MARKER_ENVELOPE_PREFIX.length);
    if (kindEnd === -1 || !text.startsWith(` id="${escapeAttribute(match[3]!)}"`, kindEnd + 1)) {
      continue;
    }
    const close = text.indexOf(ENVELOPE_CLOSE, kindEnd);
    if (close === -1) continue;
    result += `${text.slice(cursor, match.index)}[${match[1]}: ${match[2]}]`;
    cursor = close + ENVELOPE_CLOSE.length;
  }
  return result + text.slice(cursor);
}
