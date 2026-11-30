import { linkRouteOfHash } from '../domain/sandboxLinks';
import type { LinkRoute } from '../domain/sandboxLinks';

/*
 * The page that opens a sandbox link (42.49, CON-217) in the address bar: `#/links/<session
 * id>/<port>`. The card's Open goes there in a new tab, and the session gateway sends a visitor
 * with no cookie of its own there too, so it works whoever is signed in, after signing in.
 */

/** The link the address names now, or null. */
export function currentLinkRoute(): LinkRoute | null {
  return linkRouteOfHash(window.location.hash);
}

/** Calls `listener` with the link the address names whenever it changes. */
export function onLinkRouteChange(listener: (route: LinkRoute | null) => void): () => void {
  const heard = () => listener(currentLinkRoute());
  window.addEventListener('hashchange', heard);
  return () => window.removeEventListener('hashchange', heard);
}

/**
 * Goes to the link's address (the gateway's, with the person's grant), in place of this page, so
 * back does not return to a page that would ask again.
 */
export function goToLink(url: string): void {
  window.location.replace(url);
}
