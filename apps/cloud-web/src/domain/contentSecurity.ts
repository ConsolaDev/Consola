import { CONVERSATION_IMAGE_ORIGINS } from './sessionChat';

/*
 * The page's content security policy for images (`img-src`), which `vite.config.ts` writes into
 * `index.html` as a `<meta>`. It is a wall behind the chat's own image policy, which already
 * fetches no image an agent names: should a view ever draw one, the browser refuses it too.
 */

/**
 * Where the app's own images come from: its own origin, `data:` (the stylesheets' small icons),
 * `blob:` (the preview of an image the person attaches in a session's composer, made by the page
 * from their own file, CON-232), people's pictures from Google's sign-in, and GitHub accounts'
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
