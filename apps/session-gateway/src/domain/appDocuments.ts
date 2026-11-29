import { APP_DOCUMENT_GRANT_TYPE, readAppDocumentGrantClaims } from '@consola/runner-protocol';
import type {
  AppDocumentGrantClaims,
  ConversationRecordAppDocument,
} from '@consola/runner-protocol';
import { CLOCK_SKEW_SECONDS } from './pass.js';

export type { AppDocumentGrantClaims } from '@consola/runner-protocol';

/**
 * An ended session's saved MCP app documents, as the gateway serves them (42.45, CON-213): on the
 * session's app origin, `APP_DOCUMENTS_URL` with the session's id and its address tag as the first
 * label of the host (`<id>-<tag>.apps.<domain>`), never the session's own address or the web
 * app's, so the document, untrusted HTML, can read no cookie, pass or storage of either. The
 * document is the copy the runner carried out with the record (42.46, CON-214), which the API
 * keeps, never one fetched from the sandbox, where the agent could swap it.
 *
 * A frame loads it by address alone, so who may is said by a grant in the address
 * (`APP_DOCUMENT_GRANT_PARAM`), which the API signs for one person and one document, for a minute,
 * once it checked that the person sees the session. The signature is an adapter's to check
 * (`adapters/pass`); these are the rules after. The API is then asked again, live, whether the
 * person still sees the session, as it serves the document.
 */

/**
 * Reads a grant whose signature was checked: its JWS header's `typ` is `APP_DOCUMENT_GRANT_TYPE`,
 * and its payload the protocol's claims (`readAppDocumentGrantClaims`). Null for anything that is
 * no grant, a pass included.
 */
export function readGrant(typ: unknown, payload: unknown): AppDocumentGrantClaims | null {
  if (typ !== APP_DOCUMENT_GRANT_TYPE) return null;
  const read = readAppDocumentGrantClaims(payload);
  return read.ok ? read.value : null;
}

/**
 * Why a grant was refused: none sent (`missing`); not one the API signed, or no grant at all
 * (`invalid`); for another session than the address's (`wrong-session`), or another document than
 * the path's (`wrong-document`); past its `exp` (`expired`); or issued ahead of the clock
 * (`not-yet-valid`). Whether its person still sees the session is the API's to say, live, as the
 * document is asked for. The browser is told none of them.
 */
export type GrantRefusal =
  | 'missing'
  | 'invalid'
  | 'wrong-session'
  | 'wrong-document'
  | 'expired'
  | 'not-yet-valid';

/**
 * Judges a grant's claims for the document an address names, as a pass is judged: `sid`, then
 * `att`, then `exp <= now` is expired, with the clock skew for `iat` only.
 */
export function judgeGrant(
  claims: AppDocumentGrantClaims,
  document: { readonly sessionId: string; readonly attachmentId: string },
  nowSeconds: number,
): { ok: true } | { ok: false; reason: GrantRefusal } {
  if (claims.sid !== document.sessionId) return { ok: false, reason: 'wrong-session' };
  if (claims.att !== document.attachmentId) return { ok: false, reason: 'wrong-document' };
  if (claims.exp <= nowSeconds) return { ok: false, reason: 'expired' };
  if (claims.iat > nowSeconds + CLOCK_SKEW_SECONDS) return { ok: false, reason: 'not-yet-valid' };
  return { ok: true };
}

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
