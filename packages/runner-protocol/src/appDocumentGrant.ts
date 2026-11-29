import { CONVERSATION_RECORD_ID_MAX } from './conversationRecord.js';
import { fieldProblem, isId, isRecord, isWholeNumber, read, refused } from './read.js';
import type { ReadResult } from './read.js';

/**
 * An app document's grant (42.45, CON-213): a short-lived JWT the cloud app signs for one person
 * and one MCP app document an ended session's record keeps, and the session gateway checks before
 * it serves that document on its app origin. A frame loads its document by address alone (an
 * `<iframe src>` carries no header), so the grant rides in the address (`APP_DOCUMENT_GRANT_PARAM`),
 * which is why it is not a pass: it names one document, not a session, lives a minute, and reaches
 * nothing but that document, which the frame it is given to holds already. The app signs it with
 * its pass key, under a `typ` and an `aud` of its own, so neither is ever taken for the other.
 * Signing is the app's work and checking the signature and the time is the gateway's; this package
 * holds what both agree on.
 */

/** The audience every grant names. A pass names `PASS_AUDIENCE`, so no pass is a grant. */
export const APP_DOCUMENT_GRANT_AUDIENCE = 'consola-app-document';

/** The JWS `typ` header of a grant, so no other signed value is taken for one. */
export const APP_DOCUMENT_GRANT_TYPE = 'consola-app-document+jwt';

/**
 * The longest a grant may live: long enough for a frame to load its document once, and no more.
 * A frame that opens again asks for another.
 */
export const APP_DOCUMENT_GRANT_MAX_LIFETIME_SECONDS = 60;

/** The query parameter of a document's address that carries its grant. */
export const APP_DOCUMENT_GRANT_PARAM = 'grant';

/** The claims of a grant, by their JWT names. Times are whole seconds since the epoch. */
export type AppDocumentGrantClaims = {
  /** Always `APP_DOCUMENT_GRANT_AUDIENCE`. */
  aud: typeof APP_DOCUMENT_GRANT_AUDIENCE;
  /** The person's global id, whose access the gateway has the app check again as it serves. */
  sub: string;
  /** The ended session whose record keeps the document. */
  sid: string;
  /** The document's attachment id, as the record's entry and the tool's item name it. */
  att: string;
  iat: number;
  /** At most `APP_DOCUMENT_GRANT_MAX_LIFETIME_SECONDS` after `iat`. */
  exp: number;
};

const CLAIMS = ['aud', 'sub', 'sid', 'att', 'iat', 'exp'] as const;

/** What the app grants, in its own words. */
export type AppDocumentGrant = {
  personId: string;
  sessionId: string;
  attachmentId: string;
  /** Whole seconds since the epoch. */
  issuedAt: number;
  lifetimeSeconds: number;
};

/** An attachment id a grant may name: something in it, and no longer than an id the record keeps. */
const isAttachmentId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= CONVERSATION_RECORD_ID_MAX;

/** The claims to sign for a grant. It throws on one `readAppDocumentGrantClaims` would refuse. */
export function appDocumentGrantClaims(grant: AppDocumentGrant): AppDocumentGrantClaims {
  const claims = {
    aud: APP_DOCUMENT_GRANT_AUDIENCE,
    sub: grant.personId,
    sid: grant.sessionId,
    att: grant.attachmentId,
    iat: grant.issuedAt,
    exp: grant.issuedAt + grant.lifetimeSeconds,
  };
  const checked = readAppDocumentGrantClaims(claims);
  if (!checked.ok) throw new TypeError(`No grant can be signed for this: ${checked.reason}.`);
  return checked.value;
}

/**
 * Reads the claims of a grant whose signature the gateway has checked: the shape, the audience,
 * whole second times, `exp` after `iat`, and a lifetime within
 * `APP_DOCUMENT_GRANT_MAX_LIFETIME_SECONDS`. The time against now, the session and the document
 * are the gateway's to check against the address it was sent to.
 */
export function readAppDocumentGrantClaims(payload: unknown): ReadResult<AppDocumentGrantClaims> {
  if (!isRecord(payload)) return refused("the grant's claims are not an object");
  const fields = fieldProblem(payload, CLAIMS, 'the grant');
  if (fields !== null) return refused(fields);
  const { aud, sub, sid, att, iat, exp } = payload;
  if (aud !== APP_DOCUMENT_GRANT_AUDIENCE) {
    return refused('the grant is not meant for an app document (`aud`)');
  }
  if (!isId(sub)) return refused("`sub` is not a person's id");
  if (!isId(sid)) return refused("`sid` is not a session's id");
  if (!isAttachmentId(att)) return refused("`att` is not an attachment's id");
  if (!isWholeNumber(iat) || iat < 0) return refused('`iat` is not a time in whole seconds');
  if (!isWholeNumber(exp) || exp < 0) return refused('`exp` is not a time in whole seconds');
  if (exp <= iat) return refused('the grant expires before it was signed');
  if (exp - iat > APP_DOCUMENT_GRANT_MAX_LIFETIME_SECONDS) {
    return refused('the grant lives longer than a grant may');
  }
  return read({ aud, sub, sid, att, iat, exp });
}

/**
 * Where a session's app documents are served: its app origin (the gateway's, one per session),
 * then the attachment id as the one segment of the path, then the grant. The app writes it; the
 * gateway reads it back with `appDocumentOfPath`.
 */
export function appDocumentUrl(origin: string, attachmentId: string, grant: string): string {
  const url = new URL(`${origin}/${encodeURIComponent(attachmentId)}`);
  url.searchParams.set(APP_DOCUMENT_GRANT_PARAM, grant);
  return url.href;
}

/**
 * The attachment id a document's path names (`/<id>`, as `appDocumentUrl` writes it), or null for
 * any other path: none, more than one segment, or one that does not decode to an id.
 */
export function appDocumentOfPath(pathname: string): string | null {
  const segment = /^\/([^/]+)$/.exec(pathname)?.[1];
  if (segment === undefined) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return null;
  }
  return isAttachmentId(decoded) ? decoded : null;
}
