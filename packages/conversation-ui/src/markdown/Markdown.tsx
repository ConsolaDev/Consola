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
import { imageHost, imageSourceAllowed, srcsetAllowed } from './imagePolicy.ts';
import { rehypeImagePolicy } from './rehypeImagePolicy.ts';
import { CONVERSATION_SANITIZE_SCHEMA } from './sanitizeSchema.ts';

const REMARK_PLUGINS: NonNullable<Options['remarkPlugins']> = [remarkGfm];

function textOf(node: Element | ElementContent | undefined): string {
  if (node === undefined) return '';
  if (node.type === 'text') return node.value;
  if (node.type === 'element') return node.children.map(textOf).join('');
  return '';
}

function webUrl(href: string): URL | null {
  try {
    const url = new URL(href);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

type LinkProps = ComponentProps<'a'> & ExtraProps & { readonly 'data-blocked-image'?: string };

function MarkdownLink({ node, href, children, className, id, ...rest }: LinkProps) {
  if (rest['data-blocked-image'] !== undefined) {
    return (
      <a
        className={className}
        data-blocked-image=""
        href={href}
        rel="noopener noreferrer"
        target="_blank"
      >
        {children}
      </a>
    );
  }
  if (href === undefined || href === '') return <span className="cui-link-dead">{children}</span>;
  // A footnote's reference and its way back stay on the page.
  if (href.startsWith('#')) {
    return (
      <a href={href} id={id}>
        {children}
      </a>
    );
  }
  const url = webUrl(href);
  const label = textOf(node).trim();
  const showHost = url !== null && !label.includes(url.host);
  return (
    <a
      className="cui-link"
      href={href}
      id={id}
      rel="noopener noreferrer"
      target="_blank"
      title={href}
    >
      {children}
      {showHost ? <span className="cui-link-host">{url.host}</span> : null}
    </a>
  );
}

/** A refused image, drawn as the rehype pass draws one (`blockedImageElement`). */
export function BlockedImage({ src, alt }: { readonly src?: unknown; readonly alt?: unknown }) {
  const address = typeof src === 'string' ? src : undefined;
  const label = typeof alt === 'string' && alt.trim() ? alt.trim() : 'image';
  const host = address === undefined ? null : imageHost(address);
  if (host === null) {
    return (
      <span className="cui-blocked-image" data-blocked-image="">
        Image not loaded: {label}
      </span>
    );
  }
  return (
    <a
      className="cui-blocked-image"
      data-blocked-image=""
      href={address}
      rel="noopener noreferrer"
      target="_blank"
    >
      Image not loaded: {label}
      <span className="cui-link-host">{host}</span>
    </a>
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
  if (
    typeof src !== 'string' ||
    !imageSourceAllowed(imagePolicy, src) ||
    (srcSet !== undefined && !srcsetAllowed(imagePolicy, srcSet))
  ) {
    return <BlockedImage alt={alt} src={src} />;
  }
  return (
    <img
      alt={alt ?? ''}
      decoding="async"
      height={height}
      loading="lazy"
      referrerPolicy="no-referrer"
      src={src}
      srcSet={srcSet}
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
  if (srcSet === undefined || !srcsetAllowed(imagePolicy, srcSet)) return null;
  return <source media={media} srcSet={srcSet} type={type} />;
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
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export const Markdown = memo(MarkdownView);
