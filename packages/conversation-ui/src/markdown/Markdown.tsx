/**
 * An item's text as Markdown, the way t3 draws a chat's: GitHub-flavoured Markdown, raw HTML
 * parsed (`rehype-raw`) and then cleaned with GitHub's allowlist (`sanitizeSchema.ts`), images
 * held to the app's policy (`rehypeImagePolicy.ts`, then again as each is drawn), and links that
 * say where they go and open apart from the page (`rel="noopener noreferrer"`), unless the app
 * takes the click (`onOpenLink`), with the app's menu on a web link (`linkMenu`). The tree becomes
 * React elements (`react-markdown`), never an HTML string set on the page.
 */
import type { Element, ElementContent } from 'hast';
import { createContext, createElement, memo, useContext, useMemo } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import type { Components, ExtraProps } from 'react-markdown';

import { CodeBlock } from '../code/CodeBlock.tsx';
import { FileChip, fileChipOf, withSkillChips } from '../composer/chips.tsx';
import type { MarkdownChips } from '../composer/chips.tsx';
import { useConversationView } from '../context.ts';
import { CopyAction } from '../copy/IconAction.tsx';
import { DrawBoundary, PlainText } from '../items/DrawBoundary.tsx';
import { useLinkClick } from '../links/linkClick.ts';
import { WithLinkMenu } from '../links/linkMenu.tsx';
import { fenceOf } from './fence.ts';
import { allowedSrcset, imageHost, imageSourceAllowed, localImagePath } from './imagePolicy.ts';
import { isLiveAddress, linkHostHint } from './linkHost.ts';
import { LocalImage } from './LocalImage.tsx';
import { readMarkdown } from './pipeline.ts';
import { rehypeImagePolicy } from './rehypeImagePolicy.ts';
import { tableText } from './tableText.ts';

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

function MarkdownLink({ node, href, children, id, ...rest }: LinkProps) {
  // The app may take a click on a web link (`onOpenLink`); never on a fragment or an email.
  const onClick = useLinkClick(href);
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
      <WithLinkMenu href={href}>
        <a
          className="cui-blocked-image"
          data-blocked-image=""
          href={href}
          onClick={onClick}
          rel="noopener noreferrer"
          target="_blank"
        >
          {children}
        </a>
      </WithLinkMenu>
    );
  }
  // A link goes only to an address written out in full, or to an email: a relative one, or one
  // a page reads against its own address, does not say where it goes.
  if (href === undefined || !isLiveAddress(href)) {
    return (
      <span className="cui-link-dead" title={href}>
        {children}
      </span>
    );
  }
  const hint = linkHostHint(textOf(node).trim(), href);
  // A web link has the app's menu (`linkMenu`); an email has none.
  return (
    <WithLinkMenu href={href}>
      <a
        className="cui-link"
        href={href}
        onClick={onClick}
        rel="noopener noreferrer"
        target="_blank"
        title={href}
      >
        {children}
        {hint === null ? null : <span className="cui-link-host">{hint}</span>}
      </a>
    </WithLinkMenu>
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
  'data-in-link': inLink,
}: ComponentProps<'img'> & ExtraProps & { readonly 'data-in-link'?: string }) {
  const { imagePolicy } = useConversationView();
  if (typeof src !== 'string' || !imageSourceAllowed(imagePolicy, src)) {
    const blocked = <BlockedImage alt={alt} src={src} />;
    const path = typeof src === 'string' ? localImagePath(src) : null;
    if (path === null) return blocked;
    return (
      <LocalImage
        alt={alt ?? ''}
        fallback={blocked}
        height={height}
        inLink={inLink !== undefined}
        path={path}
        width={width}
      />
    );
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

/** The item's whole text, for what a fence's first line says. */
const MarkdownTextContext = createContext('');

/** A table scrolls in a box of its own; its copy button copies the table as it is drawn. */
function MarkdownTable({ node, children }: ComponentProps<'table'> & ExtraProps) {
  return (
    <div className="cui-code-table">
      <div className="cui-table-scroll">
        <table>{children}</table>
      </div>
      {node === undefined ? null : (
        <div className="cui-code-table-actions">
          <CopyAction label="Copy table" text={() => tableText(node)} />
        </div>
      )}
    </div>
  );
}

/**
 * A `<pre>` that holds one `<code>` alone (a fence, indented code, or HTML written so) is a code
 * block; any other is drawn as it is.
 */
function MarkdownPre({ node, children }: ComponentProps<'pre'> & ExtraProps) {
  const text = useContext(MarkdownTextContext);
  const [only, ...others] = node?.children ?? [];
  if (only?.type !== 'element' || only.tagName !== 'code' || others.length > 0) {
    return <pre>{children}</pre>;
  }
  const fence = fenceOf(node, text);
  const named = only.properties.className;
  const language = Array.isArray(named)
    ? named.find((each) => typeof each === 'string' && each.startsWith('language-'))
    : undefined;
  const code = textOf(only);
  return (
    <CodeBlock
      // The last line ending is the fence's own, not the code's.
      code={code.endsWith('\n') ? code.slice(0, -1) : code}
      language={
        fence.language ??
        (typeof language === 'string' ? language.slice('language-'.length) : undefined)
      }
      title={fence.title}
    />
  );
}

const COMPONENTS: Components = {
  a: MarkdownLink,
  img: MarkdownImage,
  pre: MarkdownPre,
  source: MarkdownSource,
  table: MarkdownTable,
};

/** The skills a user message's chips name, for the elements that draw them. */
const NO_CHIP_SKILLS: MarkdownChips['skills'] = [];
const MarkdownChipsContext = createContext<MarkdownChips['skills']>(NO_CHIP_SKILLS);

/** A file link the composer's `@` menu wrote is a chip naming its file, never a link (CON-262). */
function ChipLink(props: LinkProps) {
  const path = fileChipOf(props.href, textOf(props.node).trim());
  return path === null ? (
    <MarkdownLink {...props} />
  ) : (
    <FileChip label={props.children} path={path} />
  );
}

/** A paragraph, list item, cell or heading whose text draws the message's skills as chips. */
function SkillChipParent({ node, children, ...rest }: ComponentProps<'p'> & ExtraProps) {
  const skills = useContext(MarkdownChipsContext);
  return createElement(node?.tagName ?? 'p', rest, withSkillChips(children, skills));
}

/** The components of a person's message: its skills and the files it links as chips. */
const CHIP_COMPONENTS: Components = {
  ...COMPONENTS,
  a: ChipLink,
  p: SkillChipParent,
  // A list item's and a cell's own attributes are passed on as they came.
  li: SkillChipParent as NonNullable<Components['li']>,
  td: SkillChipParent as NonNullable<Components['td']>,
  th: SkillChipParent as NonNullable<Components['th']>,
  h1: SkillChipParent,
  h2: SkillChipParent,
  h3: SkillChipParent,
  h4: SkillChipParent,
  h5: SkillChipParent,
  h6: SkillChipParent,
};

export interface MarkdownProps {
  /** The item's text: untrusted, whoever wrote it. */
  readonly text: string;
  readonly className?: string;
  /** Draws the composer's chips (a person's message): its skills and the files it links. */
  readonly chips?: MarkdownChips | undefined;
}

function MarkdownView({ text, className, chips }: MarkdownProps): ReactNode {
  const { imagePolicy, loadLocalImage } = useConversationView();
  const loadsLocal = loadLocalImage !== undefined;
  const components = chips === undefined ? COMPONENTS : CHIP_COMPONENTS;
  const drawn = useMemo(
    () =>
      readMarkdown(text, {
        components,
        rehypePlugins: [[rehypeImagePolicy, imagePolicy, loadsLocal]],
      }),
    [text, components, imagePolicy, loadsLocal],
  );
  const plain = <PlainText text={text} />;
  if (drawn === null) return plain;
  return (
    <MarkdownChipsContext.Provider value={chips?.skills ?? NO_CHIP_SKILLS}>
      <MarkdownTextContext.Provider value={text}>
        <DrawBoundary fallback={plain} of={drawn}>
          <div className={className === undefined ? 'cui-markdown' : `cui-markdown ${className}`}>
            {drawn}
          </div>
        </DrawBoundary>
      </MarkdownTextContext.Provider>
    </MarkdownChipsContext.Provider>
  );
}

export const Markdown = memo(MarkdownView);
