/**
 * The page the stand-in host serves with `--link` (`standInHost.ts`), as a dev server an agent
 * started would (42.49, CON-217): a test finds it through a sandbox link by its title.
 */
export const STAND_IN_LINK_PAGE = 'Sprocket catalog preview';

/** What the page names: the path it was asked for and the cookies it was sent. */
export type StandInLinkSeen = { path: string; cookie: string };

const ENTITIES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
]);
const CHARACTERS = new Map([...ENTITIES].map(([character, entity]) => [entity, character]));

/** `text` as HTML text: its `&`, `<`, `>`, `"` and `'` written as entities. */
const escapeHtml = (text: string): string =>
  text.replaceAll(/[&<>"']/g, (character) => ENTITIES.get(character) ?? character);

/**
 * The page: its title, and what it saw as JSON in a `<pre>`, escaped, since the path and the cookie
 * are the request's to write and must never become markup.
 */
export const standInLinkPage = (seen: StandInLinkSeen): string =>
  `<!doctype html><title>${STAND_IN_LINK_PAGE}</title><pre>${escapeHtml(JSON.stringify(seen))}</pre>`;

const isSeen = (value: unknown): value is StandInLinkSeen =>
  typeof value === 'object' &&
  value !== null &&
  'path' in value &&
  typeof value.path === 'string' &&
  'cookie' in value &&
  typeof value.cookie === 'string';

/** What a page `standInLinkPage` wrote says it saw, or `undefined` for a body that is not one. */
export const readStandInLinkPage = (body: string): StandInLinkSeen | undefined => {
  const escaped = /<pre>([^<]*)<\/pre>/.exec(body)?.[1];
  if (escaped === undefined) return undefined;
  const seen: unknown = JSON.parse(
    escaped.replaceAll(/&(?:amp|lt|gt|quot|#39);/g, (entity) => CHARACTERS.get(entity) ?? entity),
  );
  return isSeen(seen) ? seen : undefined;
};
