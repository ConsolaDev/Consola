import type { ConversationRecordAppDocument } from '@consola/runner-protocol';

/**
 * Whether a saved MCP app document's bytes, as the API answered them, are the document its entry
 * names (42.46, CON-214): as long as the entry says, and with its SHA-256 (`digest`, in lowercase
 * hex). The API checked them as it sealed the record; the gateway checks again before it serves
 * them, so a copy changed since (in the database, on the way) is never served as the tool's. Null
 * when they are; else why not, naming no byte of them.
 */
export function appDocumentMismatch(
  entry: ConversationRecordAppDocument,
  bytes: number,
  digest: string,
): string | null {
  if (bytes !== entry.bytes) {
    return `its bytes are ${bytes} long, not the ${entry.bytes} its entry says`;
  }
  if (digest !== entry.sha256) return "its bytes are not the ones its entry's SHA-256 names";
  return null;
}
