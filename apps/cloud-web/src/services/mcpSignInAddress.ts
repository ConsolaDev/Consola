import { isSignInAddress, readMcpSignInResult } from '../domain/mcpConnections';
import type { McpSignInResult } from '../domain/mcpConnections';

/**
 * How the last sign-in to an MCP server ended (`?mcp=`), read once: the API's callback sends the
 * person back to `/?mcp=<result>#/mcps`. It removes `mcp` from the address and keeps the rest, the
 * MCPs page's hash included, so a reload does not say it again. A result this build does not know
 * is `unknown`, never shown raw.
 */
export function takeMcpSignInResult(): McpSignInResult | 'unknown' | null {
  const url = new URL(window.location.href);
  const { searchParams } = url;
  if (!searchParams.has('mcp')) return null;
  const result = readMcpSignInResult(searchParams.get('mcp'));
  searchParams.delete('mcp');
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  return result;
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
