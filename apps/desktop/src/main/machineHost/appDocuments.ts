import { createHash, randomBytes } from 'node:crypto';
import { MCP_APP_DOCUMENT_SCHEME } from '../../shared/machineConversation';
import type { ConversationWindow } from './ConversationService';
import { APP_DOCUMENT_HEADERS } from './machineHostClient';
import type { MachineAppDocument } from './machineHostClient';

/**
 * An MCP app's saved document, served to a window on a protocol of main's own (42.43, CON-211).
 *
 * An app's document is untrusted HTML: the tool's server wrote it, and it can show text someone
 * else wrote. On the Mac the machine host saved it, and has no port, so main serves it, on
 * `MCP_APP_DOCUMENT_SCHEME`, a privileged standard scheme whose origin is never the renderer's
 * page's or any web page's, and which only the windows' own session handles (the in-app
 * browser's pages are in partitions of their own, where the scheme is not handled).
 *
 * - **Only a window with the session open, only the session's own documents.** Electron's
 *   protocol handler cannot tell which window asks, so a frame loads its document by an address
 *   main made for one window (`address`): the window names the session and the attachment id,
 *   main checks the window holds the session's workspace and has its conversation open (a port
 *   main relays to it, `ConversationService.isOpenIn`) and that the host has that document for
 *   the session's thread, and only then hands it an address with a grant: 32 random bytes, good
 *   for `APP_DOCUMENT_GRANT_MS`, for that session's document alone. The renderer never names a
 *   path, and the host serves only a document a tool row of the session's thread names, by an id
 *   saved for that thread.
 * - **The grant is a bearer token within its minute, checked for liveness on each load.**
 *   Electron's handler cannot tell who loads an address, so for its minute whoever loads it gets
 *   the document. What ties it to the window that asked is liveness: every load (`serve`) checks
 *   the grant names the address's origin and path exactly, and that the window it was made for
 *   still has the session open, then reads the document from the host again.
 * - **The host's answer, and nothing else.** A document is served with the bootstraps and the
 *   policy the host answered with (`mcpAppDocumentResponse`'s: the frame's sandbox and the
 *   policy its tool declared, which main checks starts with the sandbox) and
 *   `APP_DOCUMENT_HEADERS`; no `frame-ancestors` (the renderer's `file://` origin cannot be
 *   named in one), and no CORS header. Nothing is read from disk here.
 * - **One origin per session** (`appDocumentLabel`), as the session gateway serves one per
 *   session, though nothing rests on it: the frame is sandboxed without `allow-same-origin`, and
 *   so is the document by its own policy, so every document runs at an opaque origin of its own,
 *   reading no other document's storage or DOM, its own session's included, and its policy lets
 *   it fetch or frame nothing on this scheme (a tool's domains are `http(s)` and `ws(s)` only).
 * - **A grant in the address** is seen by the document it names, which already has that document.
 *   To it, or to whatever else reads the address, it opens that document alone, for its minute,
 *   and only while the window it was made for has the session open.
 * - **The page's `frame-src consola-app:` holds an app's frame to this scheme, and is
 *   load-bearing.** Chromium checks the parent page's `frame-src` (`renderer/index.html`) on every
 *   navigation of the child frame, one the frame starts itself (a link, its own `location`) and
 *   every redirect included. So a move anywhere else (`http(s)`, `data:`, `blob:`, a `consola-app:`
 *   redirect off the scheme) fails with `ERR_BLOCKED_BY_CSP` before any request is made (seen on
 *   Electron 43; `renderer/pagePolicy.test.ts` fails if `frame-src` allows more, and
 *   `mcp-app.spec.ts` sees the page's policy refuse an app's link out, with no request made).
 *   Widening `frame-src` would let any app put any web page in its frame. A move the policy lets
 *   through, to another `consola-app:` address, reaches `serve`, which refuses any address its
 *   grant was not made for. Main adds no navigation guard of its own. Either way the view
 *   (`@consola/conversation-ui`) stops an app that leaves its page and takes its frame away, as
 *   in the cloud.
 */

/** The query parameter an address carries its grant in. */
export const APP_DOCUMENT_GRANT_PARAM = 'grant';

/** How long an address loads its document. A frame loads it as it opens, at once. */
export const APP_DOCUMENT_GRANT_MS = 60_000;

/** The most addresses main keeps at once; past it the oldest go. */
export const APP_DOCUMENT_GRANTS_MAX = 256;

/** An attachment id a window may name: what t3's attachment store makes, as the host reads one. */
const ATTACHMENT_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,199}$/;

/** A grant as main makes one: 32 random bytes, in hex. */
const GRANT = /^[0-9a-f]{64}$/;

/** The host name of a session's documents' origin: a hash of its id, a valid label whatever it is. */
export function appDocumentLabel(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 32);
}

/** What main serves and checks for a refusal: plain words, sandboxed, run nowhere. */
const REFUSAL_HEADERS = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

const refusal = (status: number, words: string, headers: Record<string, string> = {}) =>
  new Response(`${words}\n`, { status, headers: { ...REFUSAL_HEADERS, ...headers } });

/** The words of every refusal of a grant, so none says which part did not hold. */
const NO_DOCUMENT = 'There is no such app document here.';

interface Grant {
  readonly window: ConversationWindow;
  readonly sessionId: string;
  readonly attachmentId: string;
  readonly label: string;
  readonly expiresAt: number;
}

export interface AppDocumentsDeps {
  /** Whether the window has the session's conversation open now (`ConversationService.isOpenIn`). */
  isOpenIn(window: ConversationWindow, sessionId: string): boolean;
  /** The session's saved document, from the host (`ConversationService.appDocument`). */
  read(sessionId: string, attachmentId: string): Promise<MachineAppDocument>;
  now?(): number;
  /** A new grant: 32 random bytes in hex. */
  grant?(): string;
  log?(line: string): void;
}

export class AppDocuments {
  /** Live grants, oldest first. */
  private readonly grants = new Map<string, Grant>();

  constructor(private readonly deps: AppDocumentsDeps) {}

  /**
   * Where `window` loads the session's saved document `attachmentId`, or null when it may not:
   * the window does not have the session open, or the host has no such document for its thread.
   */
  public async address(
    window: ConversationWindow,
    sessionId: unknown,
    attachmentId: unknown,
  ): Promise<string | null> {
    if (typeof sessionId !== 'string' || typeof attachmentId !== 'string') return null;
    if (!ATTACHMENT_ID.test(attachmentId)) return null;
    if (!this.deps.isOpenIn(window, sessionId)) return null;
    const document = await this.read(sessionId, attachmentId);
    if (document?.status !== 'document') return null;
    // The read is a wait: a window that closed or moved on meanwhile gets nothing.
    if (!this.deps.isOpenIn(window, sessionId)) return null;
    this.sweep();
    const grant = this.deps.grant?.() ?? randomBytes(32).toString('hex');
    const label = appDocumentLabel(sessionId);
    this.grants.set(grant, {
      window,
      sessionId,
      attachmentId,
      label,
      expiresAt: this.now() + APP_DOCUMENT_GRANT_MS,
    });
    for (const oldest of this.grants.keys()) {
      if (this.grants.size <= APP_DOCUMENT_GRANTS_MAX) break;
      this.grants.delete(oldest);
    }
    return `${MCP_APP_DOCUMENT_SCHEME}://${label}/${attachmentId}?${APP_DOCUMENT_GRANT_PARAM}=${grant}`;
  }

  /**
   * Answers a load of `MCP_APP_DOCUMENT_SCHEME` (Electron's protocol handler): the document a live
   * grant names, at the origin and path it was made for, while its window has the session open;
   * a plain refusal otherwise.
   */
  public async serve(request: {
    readonly url: string;
    readonly method: string;
  }): Promise<Response> {
    if (request.method !== 'GET') {
      return refusal(405, 'An app document is only read.', { Allow: 'GET' });
    }
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return refusal(404, NO_DOCUMENT);
    }
    this.sweep();
    const token = url.searchParams.get(APP_DOCUMENT_GRANT_PARAM) ?? '';
    const grant = GRANT.test(token) ? this.grants.get(token) : undefined;
    if (
      grant === undefined ||
      url.protocol !== `${MCP_APP_DOCUMENT_SCHEME}:` ||
      url.username !== '' ||
      url.password !== '' ||
      url.port !== '' ||
      url.hostname !== grant.label ||
      url.pathname !== `/${grant.attachmentId}`
    ) {
      return refusal(404, NO_DOCUMENT);
    }
    if (!this.deps.isOpenIn(grant.window, grant.sessionId)) {
      this.grants.delete(token);
      return refusal(404, NO_DOCUMENT);
    }
    const document = await this.read(grant.sessionId, grant.attachmentId);
    if (document === undefined) {
      return refusal(502, 'The machine host did not answer for the app document.');
    }
    if (document.status !== 'document') return refusal(404, NO_DOCUMENT);
    return new Response(new Uint8Array(document.body), {
      status: 200,
      headers: { ...APP_DOCUMENT_HEADERS, 'Content-Security-Policy': document.policy },
    });
  }

  /** A window closed or left its workspace: its addresses load nothing more. */
  public forgetWindow(windowId: number): void {
    for (const [token, grant] of this.grants) {
      if (grant.window.id === windowId) this.grants.delete(token);
    }
  }

  private async read(
    sessionId: string,
    attachmentId: string,
  ): Promise<MachineAppDocument | undefined> {
    try {
      return await this.deps.read(sessionId, attachmentId);
    } catch (error) {
      const words = error instanceof Error ? error.message : String(error);
      (this.deps.log ?? ((line: string) => console.warn(`[app documents] ${line}`)))(
        `Could not read an app document of session ${sessionId}: ${words}`,
      );
      return undefined;
    }
  }

  private sweep(): void {
    const now = this.now();
    for (const [token, grant] of this.grants) {
      if (grant.expiresAt <= now) this.grants.delete(token);
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}
