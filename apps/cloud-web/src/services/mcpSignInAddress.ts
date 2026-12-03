import { isSignInAddress, readMcpSignInResult } from '../domain/mcpConnections';
import type { McpSignInResult } from '../domain/mcpConnections';

/**
 * How the last sign-in to an MCP server ended (`?mcp=`): the API's callback sends the person back to
 * `/?mcp=<result>#/mcps/<connectionId>`, or `#/mcps` when it may not name the connection. `mcp` leaves
 * the address, and the rest stays, so a reload does not say it again. It leaves a moment later:
 * StrictMode, in development, runs an effect twice, and the second run must read what the first did,
 * or the result is lost and the page says nothing. A result this build does not know is `unknown`,
 * never shown raw.
 */
export function takeMcpSignInResult(): McpSignInResult | 'unknown' | null {
  const result = readMcpSignInResult(new URL(window.location.href).searchParams.get('mcp'));
  if (result !== null) setTimeout(clearResult, 0);
  return result;
}

/** Takes `mcp` out of the address as it is by now: the page may have moved since. */
function clearResult(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('mcp')) return;
  url.searchParams.delete('mcp');
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

/**
 * Why a person who left for a sign-in page is here after all: they came back to this very page, which
 * the browser kept in memory, or it has not opened yet.
 */
export type StillHere = 'back' | 'not-opened';

/** How long a sign-in page has to open before the form that left for it can be used again. */
export const SIGN_IN_OPENS_MS = 8000;

/** Hears, once, that a person who left for a sign-in page is here after all. Returns what stops it. */
export function onStillHere(listener: (why: StillHere) => void): () => void {
  const shown = (event: PageTransitionEvent) => {
    if (event.persisted) heard('back');
  };
  const timer = setTimeout(() => heard('not-opened'), SIGN_IN_OPENS_MS);
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener('pageshow', shown);
  };
  const heard = (why: StillHere) => {
    stop();
    listener(why);
  };
  window.addEventListener('pageshow', shown);
  return stop;
}

/**
 * Sends the person to the service's sign-in page the API answered, only when it is one the page
 * may go to (`isSignInAddress`: https, or loopback in development). Answers whether it went.
 */
export function goToSignIn(url: string): boolean {
  if (!isSignInAddress(url)) return false;
  window.location.assign(url);
  return true;
}
