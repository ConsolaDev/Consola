import { CONVERSATION_IMAGE_ORIGINS } from './sessionChat';

/*
 * The page's content security policy for images (`img-src`), which `vite.config.ts` writes into
 * `index.html` as a `<meta>`. It is a wall behind the chat's own image policy, which already
 * fetches no image an agent names: should a view ever draw one, the browser refuses it too.
 */

/**
 * Where the app's own images come from: its own origin, `data:` (the stylesheets' small icons),
 * `blob:` (the preview of an image the person attaches in a session's composer, made by the page
 * from their own file, CON-232, and a step's image, made by the page from the bytes the
 * session's host handed it), people's pictures from Google's sign-in, and GitHub accounts'
 * avatars (Connections).
 */
export const APP_IMAGE_SOURCES: readonly string[] = [
  "'self'",
  'data:',
  'blob:',
  'https://*.googleusercontent.com',
  'https://avatars.githubusercontent.com',
];

/** The `img-src` directive: the app's own sources and the origins the chat may load images from. */
export function imageSourcePolicy(): string {
  return ['img-src', ...APP_IMAGE_SOURCES, ...CONVERSATION_IMAGE_ORIGINS].join(' ');
}

/**
 * The headers by which the app refuses to be framed by any page, its own included: no page may
 * draw it under its own, and so time a person's press on it (a sandbox link's page, which an agent
 * writes, would otherwise frame a signed-in app and overlay its "Share with your workspace").
 * `frame-ancestors` works only as a header (a `<meta>` policy leaves it out), so whatever serves
 * the page sends them: Vite's dev server and preview (`vite.config.ts`), and any host it is
 * deployed on. `X-Frame-Options` is for browsers that read no `frame-ancestors`.
 */
export const FRAME_REFUSAL_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
};
