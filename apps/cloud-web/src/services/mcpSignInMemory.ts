/*
 * Which connection this tab left to sign in, kept in the tab's own storage while the person is at
 * the service: the address they come back to (`/?mcp=<result>#/mcps`) does not name it. Only a
 * convenience: without it the result is said on the page instead of in the connection's drawer.
 */

const KEY = 'consola-cloud.mcp-sign-in';

/** Keeps the connection as the person leaves to sign it in. */
export function rememberSignIn(connectionId: string): void {
  try {
    window.sessionStorage.setItem(KEY, connectionId);
  } catch {
    // Only a convenience.
  }
}

/** The connection this tab left to sign in, once. */
export function takeRememberedSignIn(): string | null {
  try {
    const connectionId = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    return connectionId;
  } catch {
    return null;
  }
}
