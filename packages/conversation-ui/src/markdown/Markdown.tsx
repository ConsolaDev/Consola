/**
 * An item's text as Markdown, the way t3 draws a chat's: GitHub-flavoured Markdown, raw HTML
 * parsed (`rehype-raw`) and then cleaned with GitHub's allowlist (`sanitizeSchema.ts`), images
 * held to the app's policy (`rehypeImagePolicy.ts`, then again as each is drawn), and links that
 * say where they go and open apart from the page (`rel="noopener noreferrer"`). The tree becomes
 * React elements (`react-markdown`), never an HTML string set on the page.
 */
import type { Element, ElementContent } from 'hast';
import { memo, useMemo } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components, ExtraProps, Options } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';

import { useConversationView } from '../context.ts';
import { allowedSrcset, imageHost, imageSourceAllowed, webAddress } from './imagePolicy.ts';
import { linkHostHint } from './linkHost.ts';
import { rehypeImagePolicy } from './rehypeImagePolicy.ts';
import { CONVERSATION_SANITIZE_SCHEMA } from './sanitizeSchema.ts';

const REMARK_PLUGINS: NonNullable<Options['remarkPlugins']> = [remarkGfm];
/**
 * Footnotes' ids unprefixed, as the allowlist prefixes every id itself (`CLOBBER_PREFIX`): with
 * both, a note's id read `user-content-user-content-fn-1` while its link said `#user-content-fn-1`.
 */
const REMARK_REHYPE_OPTIONS: NonNullable<Options['remarkRehypeOptions']> = { clobberPrefix: '' };

function textOf(node: Element | ElementContent | undefined): string {
  if (node === undefined) return '';
  if (node.type === 'text') return node.value;
  if (node.type === 'element') return node.children.map(textOf).join('');
  return '';
}

/** The prefix the allowlist gives every `id` an item's HTML carries (`clobberPrefix`). */
const CLOBBER_PREFIX = 'user-content-';

function fragmentOf(href: string): string {
  try {
    return decodeURIComponent(href.slice(1));
  } catch {
    return href.slice(1);
  }
}

/**
 * Takes a footnote's link to its target inside the same item: the note, or the reference a note
 * leads back to. Never through the address: the page's router owns the fragment, and a jump
 * there would leave the conversation. The allowlist prefixes every id, never a link's fragment,
 * so the target is looked for under its prefixed id first.
 */
function jumpWithin(from: HTMLElement, fragment: string): void {
  const root = from.closest('.cui-markdown');
  if (root === null || fragment === '') return;
  const elements = [...root.querySelectorAll<HTMLElement>('[id]')];
  const target =
    elements.find((element) => element.id === `${CLOBBER_PREFIX}${fragment}`) ??
    elements.find((element) => element.id === fragment);
  if (target === undefined) return;
  target.scrollIntoView({ block: 'nearest' });
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
}

type LinkProps = ComponentProps<'a'> &
  ExtraProps & {
    readonly 'data-blocked-image'?: string;
    readonly 'data-footnote-ref'?: unknown;
    readonly 'data-footnote-backref'?: unknown;
  };

const isMail = (href: string) => /^mailto:/i.test(href.trim());

function MarkdownLink({ node, href, children, id, ...rest }: LinkProps) {
  if (href?.startsWith('#')) {
    const footnote =
      rest['data-footnote-ref'] !== undefined || rest['data-footnote-backref'] !== undefined;
    // Any other link to a fragment is text: it would move the page's router, not the item.
    if (!footnote) return <span className="cui-link-dead">{children}</span>;
    return (
      <button
        aria-describedby={rest['aria-describedby']}
        aria-label={rest['aria-label']}
        className="cui-footnote-link"
        id={id}
        onClick={(event) => jumpWithin(event.currentTarget, fragmentOf(href))}
        type="button"
      >
        {children}
      </button>
    );
  }
  if (rest['data-blocked-image'] !== undefined) {
    return (
      <a
        className="cui-blocked-image"
        data-blocked-image=""
        href={href}
        rel="noopener noreferrer"
        target="_blank"
      >
        {children}
      </a>
    );
  }
  // A link goes only to an address written out in full, or to an email: a relative one, or one
  // a page reads against its own address, does not say where it goes.
  if (href === undefined || (webAddress(href) === null && !isMail(href))) {
    return (
      <span className="cui-link-dead" title={href}>
        {children}
      </span>
    );
  }
  const hint = linkHostHint(textOf(node).trim(), href);
  return (
    <a className="cui-link" href={href} rel="noopener noreferrer" target="_blank" title={href}>
      {children}
      {hint === null ? null : <span className="cui-link-host">{hint}</span>}
    </a>
  );
}

/**
 * A refused image, as text: the rehype pass has already drawn each refused image
 * (`blockedImageElement`), so this only catches one it missed, and it may sit inside a link.
 */
export function BlockedImage({ src, alt }: { readonly src?: unknown; readonly alt?: unknown }) {
  const label = typeof alt === 'string' && alt.trim() ? alt.trim() : 'image';
  const host = typeof src === 'string' ? imageHost(src) : null;
  return (
    <span className="cui-blocked-image" data-blocked-image="">
      Image not loaded: {label}
      {host === null ? null : <span className="cui-link-host">{host}</span>}
    </span>
  );
}

function MarkdownImage({
  node: _node,
  src,
  srcSet,
  alt,
  width,
  height,
}: ComponentProps<'img'> & ExtraProps) {
  const { imagePolicy } = useConversationView();
  if (typeof src !== 'string' || !imageSourceAllowed(imagePolicy, src)) {
    return <BlockedImage alt={alt} src={src} />;
  }
  // A srcset that is not a simple list of allowed images goes; the image keeps its own src.
  const drawnSrcSet = srcSet === undefined ? null : allowedSrcset(imagePolicy, srcSet);
  return (
    <img
      alt={alt ?? ''}
      decoding="async"
      height={height}
      loading="lazy"
      referrerPolicy="no-referrer"
      src={src}
      srcSet={drawnSrcSet ?? undefined}
      width={width}
    />
  );
}

function MarkdownSource({
  node: _node,
  srcSet,
  media,
  type,
}: ComponentProps<'source'> & ExtraProps) {
  const { imagePolicy } = useConversationView();
  const drawnSrcSet = srcSet === undefined ? null : allowedSrcset(imagePolicy, srcSet);
  if (drawnSrcSet === null) return null;
  return <source media={media} srcSet={drawnSrcSet} type={type} />;
}

function MarkdownTable({ node: _node, children }: ComponentProps<'table'> & ExtraProps) {
  return (
    <div className="cui-table-scroll">
      <table>{children}</table>
    </div>
  );
}

const COMPONENTS: Components = {
  a: MarkdownLink,
  img: MarkdownImage,
  source: MarkdownSource,
  table: MarkdownTable,
};

export interface MarkdownProps {
  /** The item's text: untrusted, whoever wrote it. */
  readonly text: string;
  readonly className?: string;
}

function MarkdownView({ text, className }: MarkdownProps): ReactNode {
  const { imagePolicy } = useConversationView();
  const rehypePlugins = useMemo<NonNullable<Options['rehypePlugins']>>(
    () => [
      rehypeRaw,
      [rehypeSanitize, CONVERSATION_SANITIZE_SCHEMA],
      [rehypeImagePolicy, imagePolicy],
    ],
    [imagePolicy],
  );
  return (
    <div className={className === undefined ? 'cui-markdown' : `cui-markdown ${className}`}>
      <ReactMarkdown
        components={COMPONENTS}
        rehypePlugins={rehypePlugins}
        remarkPlugins={REMARK_PLUGINS}
        remarkRehypeOptions={REMARK_REHYPE_OPTIONS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export const Markdown = memo(MarkdownView);
