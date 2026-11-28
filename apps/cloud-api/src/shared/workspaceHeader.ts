/**
 * The header a page's requests carry: the id of the workspace the page shows. It is only a guard
 * against a session another tab switched; the workspace acted on is always the session's active
 * one. Company's routes and accounts' routes that act on the active workspace both check it.
 */
export const WORKSPACE_HEADER = 'x-consola-workspace';
