import type { components } from './apiContract';
import type { Refusal } from './refusal';

/*
 * Sandbox links (42.49, CON-217): a way into a server something in a cloud session's sandbox runs
 * on a port of its own (a dev server, a preview), which the agent asks for with Consola's
 * `consola_sandbox_link` tool. The API keeps each link and says who may open it: the session's
 * person, or anyone in its workspace once that person shared it, and nobody once the session has
 * ended. The session gateway serves it on an origin of its own (`<session id>-<port>` under its
 * links host name), never this page's. The conversation shows each as a card of Consola's own
 * (`@consola/conversation-ui`), from what the API says here; nothing the sandbox says reaches it.
 */

/** A session's link, as the API answers it. */
export type SandboxLink = components['schemas']['SandboxLink'];

/** Who may open a link: the session's person alone, or anyone in its workspace. */
export type SandboxLinkScope = components['schemas']['SandboxLinkScope'];

/** A session's links, as the page read them. */
export type LinksAnswer =
  | { kind: 'listed'; links: SandboxLink[] }
  | { kind: 'not-found' }
  | { kind: 'no-link-origin' }
  | Refusal;

/** A change of who may open a link: the link as it is now, or why not. */
export type ScopeAnswer =
  | { kind: 'changed'; link: SandboxLink }
  | { kind: 'ended' }
  | { kind: 'not-found' }
  | { kind: 'no-link-origin' }
  | Refusal;

/** Where a person's first visit to a link goes (the gateway's, with a grant), or why not. */
export type LinkAddressAnswer =
  | { kind: 'address'; url: string }
  | { kind: 'not-found' }
  | { kind: 'no-link-origin' }
  | Refusal;

/** The page that opens a link: `#/links/<session id>/<port>`. */
export type LinkRoute = { sessionId: string; port: number };

const LINK_HASH = /^#\/links\/([^/?#]+)\/([1-9][0-9]{0,4})\/?$/;

/**
 * The link the address names (`#/links/<session id>/<port>`, as `hashOfLink` writes it), or null
 * for any other address. The gateway sends a visitor with no cookie of its own here, so the page
 * can ask the API for the link's address as the person.
 */
export function linkRouteOfHash(hash: string): LinkRoute | null {
  const found = LINK_HASH.exec(hash);
  if (found === null) return null;
  const [, encoded = '', digits = ''] = found;
  const port = Number(digits);
  if (port > 65_535) return null;
  let sessionId: string;
  try {
    sessionId = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  return sessionId === '' ? null : { sessionId, port };
}

/** The page that opens `route`'s link, as the card's Open and the gateway name it. */
export function hashOfLink(route: LinkRoute): string {
  return `#/links/${encodeURIComponent(route.sessionId)}/${route.port}`;
}

/**
 * An answer's link address, read strictly: an absolute http or https URL with no credentials,
 * whose host is not this page's (the gateway's links origin, never the page's own), or null. The
 * page goes there with the person's grant, so an address it would not trust is never followed.
 */
export function linkAddressOf(url: unknown, pageOrigin: string): string | null {
  if (typeof url !== 'string') return null;
  let parsed: URL;
  let page: URL;
  try {
    parsed = new URL(url);
    page = new URL(pageOrigin);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.hostname === page.hostname) return null;
  return parsed.href;
}

/** How often a running session's links are read again. */
export const LINKS_POLL_MS = 5000;

/**
 * When to read a session's links next, in ms from now, or null to read no more: every
 * `LINKS_POLL_MS` while the session runs; once it has ended, once more at once (so each card
 * says its link ended), then never.
 */
export function nextLinksRead(state: { ended: boolean; readSinceEnd: boolean }): number | null {
  if (!state.ended) return LINKS_POLL_MS;
  return state.readSinceEnd ? null : 0;
}

/** Why who may open a link did not change, in words the person can read on the card. */
export function scopeRefusalWords(answer: Exclude<ScopeAnswer, { kind: 'changed' }>): string {
  switch (answer.kind) {
    case 'ended':
      return 'The session has ended, so its link has too.';
    case 'not-found':
      return 'Only the person who started this session can choose who opens its links.';
    case 'no-link-origin':
      return LINKS_NOT_SET_UP_WORDS;
    case 'switched':
      return 'Your workspace changed in another tab. Reload this page to change the link.';
    case 'signed-out':
      return 'You were signed out. Sign in again to change the link.';
    case 'unavailable':
      return 'Consola Cloud didn’t answer, so nothing changed. Try again.';
  }
}

/** A link this person may not open now (another's, not shared, or ended). */
export const LINK_NOT_OPEN_WORDS = 'This link is not open to you, or it has ended.';

/** A deployment that serves no links. */
export const LINKS_NOT_SET_UP_WORDS = 'Sandbox links are not set up here.';

/** What the page that opens a link shows, from who is signed in and the API's answer. */
export type LinkPageView =
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  | { kind: 'no-workspace' }
  | { kind: 'opening'; url: string }
  | { kind: 'words'; words: string; retry: boolean };

/**
 * The page that opens a link, as a pure function of who is signed in and the API's answer to the
 * link's address (`null` while it has not answered). It shows nothing of the link before the API
 * answers, and goes nowhere the API did not give.
 */
export function linkPageView(state: {
  signedIn: 'loading' | 'signed-in' | 'signed-out' | 'unavailable';
  workspaceId: string | null;
  answer: LinkAddressAnswer | null;
}): LinkPageView {
  if (state.signedIn === 'loading') return { kind: 'loading' };
  if (state.signedIn === 'signed-out') return { kind: 'signed-out' };
  if (state.signedIn === 'unavailable') {
    return { kind: 'words', words: SERVICE_SILENT_WORDS, retry: true };
  }
  if (state.workspaceId === null) return { kind: 'no-workspace' };
  const { answer } = state;
  if (answer === null) return { kind: 'loading' };
  switch (answer.kind) {
    case 'address':
      return { kind: 'opening', url: answer.url };
    case 'not-found':
      return { kind: 'words', words: LINK_NOT_OPEN_WORDS, retry: false };
    case 'no-link-origin':
      return { kind: 'words', words: LINKS_NOT_SET_UP_WORDS, retry: false };
    case 'switched':
      return {
        kind: 'words',
        words: 'Your workspace changed in another tab. Reload this page to open the link.',
        retry: false,
      };
    case 'signed-out':
      return { kind: 'signed-out' };
    case 'unavailable':
      return { kind: 'words', words: SERVICE_SILENT_WORDS, retry: true };
  }
}

const SERVICE_SILENT_WORDS = 'Consola Cloud didn’t answer, so the link could not be opened.';

/** The page that opens a link, for a person in no workspace. */
export const LINK_NO_WORKSPACE_WORDS =
  'You are in no workspace, so no sandbox link is open to you. Join the workspace its session is in first.';

/** What the page says while it goes to the link. */
export const LINK_OPENING_WORDS = 'Opening the link…';
