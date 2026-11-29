/**
 * Where an MCP app's saved document may be drawn from: the address the embedding app answers
 * (`ConversationAppHost.documentUrl`), checked before a frame is given it. Desktop main serves the
 * document on a protocol of its own (42.43, CON-211) and the session gateway on an origin of its
 * own (42.45, CON-213), so the address is absolute, on another origin than the page's, and none of
 * the schemes that would hand the frame something else: script (`javascript:`), a document made
 * in the page (`data:`, `blob:`, which carry the page's policy), the page's own blank document
 * (`about:`) or a file on disk.
 */
const REFUSED_SCHEMES = new Set([
  'javascript:',
  'data:',
  'blob:',
  'about:',
  'file:',
  'filesystem:',
]);

/** The document's address, or undefined when it may not be drawn in a frame. */
export function appDocumentAddress(address: string, pageOrigin: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (REFUSED_SCHEMES.has(url.protocol)) return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  // A special scheme's origin is its own; a custom protocol's reads as "null", never the page's.
  if (url.origin !== 'null' && url.origin === pageOrigin) return undefined;
  return url;
}
