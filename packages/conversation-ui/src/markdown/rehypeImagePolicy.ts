/**
 * The image policy over a cleaned tree (after the allowlist, `sanitizeSchema.ts`), so no image
 * is fetched from an origin the app did not allow:
 *
 * - an `<img>` whose `src` is not allowed becomes a link to it, saying the image was not loaded,
 *   with its alt text and its host; or plain text saying so, when the address is not a web
 *   address or the image sits inside a link already (`[![](image)](address)`), since a link may
 *   not hold another;
 * - an `<img>` whose `src` is a local path stays an element without its `srcset` when the app reads
 *   local images (`loadsLocal`), marked `data-in-link` inside a link: `Markdown.tsx` draws it from the bytes the app hands it;
 * - an allowed `<img>` loads lazily, without a referrer, and loses a `srcset` that is not a
 *   simple list of allowed images (`allowedSrcset`), keeping its `src`;
 * - a `<source>` (inside `<picture>`) whose `srcset` is not one is removed, and so is every
 *   `<source>` of a `<picture>` whose `<img>` was refused.
 *
 * A `srcset` that is kept is written out again as the policy read it.
 *
 * The components that draw the tree check the same again (`Markdown.tsx`), so a tree that missed
 * this pass still fetches nothing.
 */
import type { Element, ElementContent, Root, RootContent } from 'hast';

import { allowedSrcset, imageHost, imageSourceAllowed, localImagePath } from './imagePolicy.ts';
import type { ImagePolicy } from './imagePolicy.ts';

const text = (value: string): ElementContent => ({ type: 'text', value });

const stringProperty = (element: Element, name: string): string | undefined => {
  const value = element.properties[name];
  if (typeof value === 'string') return value;
  // hast keeps a comma-separated attribute (`srcset`) as a list.
  if (Array.isArray(value)) return value.join(', ');
  return undefined;
};

/**
 * What a refused image is drawn as, never the image: a link to it naming its host, or, inside a
 * link (`asLink` false) or for an address that is not a web address, the same words as text.
 */
export function blockedImageElement(
  src: string | undefined,
  alt: string | undefined,
  asLink = true,
): Element {
  const label = alt?.trim() ? alt.trim() : 'image';
  const host = src === undefined ? null : imageHost(src);
  const children: ElementContent[] = [text(`Image not loaded: ${label}`)];
  if (host !== null) {
    children.push({
      type: 'element',
      tagName: 'span',
      properties: { className: ['cui-link-host'] },
      children: [text(host)],
    });
  }
  if (host === null || src === undefined || !asLink) {
    return {
      type: 'element',
      tagName: 'span',
      properties: { className: ['cui-blocked-image'], dataBlockedImage: 'true' },
      children,
    };
  }
  return {
    type: 'element',
    tagName: 'a',
    properties: { href: src, className: ['cui-blocked-image'], dataBlockedImage: 'true' },
    children,
  };
}

function imageAllowed(policy: ImagePolicy, element: Element): boolean {
  const src = stringProperty(element, 'src');
  return src !== undefined && imageSourceAllowed(policy, src);
}

function visit(
  policy: ImagePolicy,
  loadsLocal: boolean,
  children: Array<RootContent | ElementContent>,
  inPicture = false,
  inLink = false,
): void {
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (child?.type !== 'element') continue;
    if (child.tagName === 'img') {
      if (!imageAllowed(policy, child)) {
        const src = stringProperty(child, 'src');
        if (loadsLocal && src !== undefined && localImagePath(src) !== null) {
          delete child.properties.srcSet;
          if (inLink) child.properties.dataInLink = 'true';
          continue;
        }
        children[index] = blockedImageElement(
          stringProperty(child, 'src'),
          stringProperty(child, 'alt'),
          !inLink,
        );
        continue;
      }
      const srcSet = stringProperty(child, 'srcSet');
      if (srcSet !== undefined) {
        const drawn = allowedSrcset(policy, srcSet);
        if (drawn === null) delete child.properties.srcSet;
        else child.properties.srcSet = drawn;
      }
      child.properties.loading = 'lazy';
      child.properties.decoding = 'async';
      child.properties.referrerPolicy = 'no-referrer';
      continue;
    }
    if (child.tagName === 'picture') {
      const image = child.children.find(
        (candidate): candidate is Element =>
          candidate.type === 'element' && candidate.tagName === 'img',
      );
      const imageRefused = image === undefined || !imageAllowed(policy, image);
      child.children = child.children.filter((candidate) => {
        if (candidate.type !== 'element' || candidate.tagName !== 'source') return true;
        if (imageRefused) return false;
        const srcSet = stringProperty(candidate, 'srcSet');
        const drawn = srcSet === undefined ? null : allowedSrcset(policy, srcSet);
        if (drawn === null) return false;
        candidate.properties.srcSet = drawn;
        return true;
      });
      visit(policy, loadsLocal, child.children, true, inLink);
      continue;
    }
    if (child.tagName === 'source' && !inPicture) {
      // A `<source>` outside a `<picture>`: nothing to draw, so nothing to fetch.
      children.splice(index, 1);
      index -= 1;
      continue;
    }
    visit(policy, loadsLocal, child.children, false, inLink || child.tagName === 'a');
  }
}

/** The rehype plugin: `[rehypeImagePolicy, policy, loadsLocal]`, after `rehype-sanitize`. */
export function rehypeImagePolicy(policy: ImagePolicy, loadsLocal = false) {
  return (tree: Root): void => {
    visit(policy, loadsLocal, tree.children);
  };
}
