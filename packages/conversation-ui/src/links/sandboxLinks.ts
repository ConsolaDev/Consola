/**
 * What the embedding app gives the view to draw Consola's sandbox link card (42.49, CON-217): the
 * session's links as the app last read them from its own server, where Open goes, and the person's
 * choice of who may open a link. The agent asks for a link with Consola's `consola_sandbox_link`
 * tool, and its row names only the port: every fact the card shows, and the choice it offers, come
 * from here, never from the row, since an agent can write any row. The view opens no connection:
 * the app reads and writes, and hands the view what it read.
 *
 *   const sandboxLinks: ConversationSandboxLinks = {
 *     links,  // undefined until the first read
 *     openHref: (port) => `${origin}/#/links/${sessionId}/${port}`,
 *     setScope: (port, scope) => api.setScope(sessionId, port, scope).then(refresh),
 *   };
 */
import { webAddress } from '../markdown/imagePolicy.ts';

/** Who may open a link: the session's person alone, or anyone in its workspace. */
export type SandboxLinkScope = 'person' | 'workspace';

/** One of the session's links, as the app's server says it stands. */
export interface SandboxLinkFacts {
  /** The port in the sandbox it reaches. */
  readonly port: number;
  /** Its address (the link's own origin), shown as text, never as a link to it. */
  readonly url: string;
  readonly scope: SandboxLinkScope;
  /** When the sandbox ends at the latest, in whole seconds since the epoch. */
  readonly endsBy: number;
  /** `ended` once its session has: a link never outlives its sandbox. */
  readonly state: 'open' | 'ended';
  /** Whether the person looking may choose who opens it (the session's own person). */
  readonly canShare: boolean;
}

export interface ConversationSandboxLinks {
  /** The session's links, as the app last read them; undefined while it has not read them yet. */
  readonly links: readonly SandboxLinkFacts[] | undefined;
  /**
   * Where the card's Open goes, in a new tab: the app's own page that opens the port's link (it asks
   * the server for the link's address then), never an address that carries a grant. Only an
   * absolute http or https address, or a `#/` route of the page, is drawn as Open
   * (`openHrefAllowed`); anything else draws no Open.
   */
  readonly openHref: (port: number) => string;
  /**
   * Sets who may open the port's link: the person's own choice, made on the card. It settles once
   * the app's server took it (and the app has read the links again, so the card shows the change),
   * and fails with what refused it.
   */
  readonly setScope: (port: number, scope: SandboxLinkScope) => Promise<void>;
}

/**
 * Whether the card may draw `href` as its Open: an absolute http or https address with no
 * credentials, or a route of the page itself (`#/…`), which opens the page again in a new tab.
 */
export function openHrefAllowed(href: string): boolean {
  if (href.startsWith('#/')) return true;
  const url = webAddress(href);
  return url !== null && url.username === '' && url.password === '';
}
