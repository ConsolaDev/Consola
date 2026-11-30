/**
 * Skills and files as chips (CON-262), as t3's chat drew them: a `$skill` the person picked and a
 * file link `[name](path)` the `@` menu wrote show as chips, in the composer and in the sent
 * message. On the wire they stay the text they are.
 *
 * - **In the composer** the text stays a `<textarea>`'s, typed and sent as it is: a backdrop
 *   behind it (`ComposerChips`), laid out exactly as the text is, draws each token's chip under
 *   its characters (`conversation-client`'s `collectComposerInlineTokens`, t3's: a `$skill` or a
 *   link that is followed by a space). It is hidden from a screen reader, which reads the text.
 * - **In a sent message** (`chipsOf`, which `Markdown` reads for a user message): a file link is a
 *   chip naming its file, its path its title, never a link; a `$skill` the harness lists
 *   (`matchInlineSkills`, t3's) is a chip naming the skill. Neither is in code or a link.
 */
import { collectComposerInlineTokens } from '@consola/conversation-client/shared/composer-inline-tokens';
import {
  formatProviderSkillDisplayName,
  matchInlineSkills,
} from '@consola/conversation-client/shared/inline-skills';
import type { InlineSkill } from '@consola/conversation-client/shared/inline-skills';
import { Children, cloneElement, isValidElement } from 'react';
import type { ReactNode, RefObject } from 'react';

/** A skill's mark: a box, as t3's skill chip draws it. */
export function SkillChipIcon() {
  return (
    <svg
      aria-hidden="true"
      className="cui-chip-icon"
      focusable="false"
      height="12"
      viewBox="0 0 24 24"
      width="12"
    >
      <path
        d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z M3.3 7l8.7 5 8.7-5 M12 22V12"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.85"
      />
    </svg>
  );
}

/** A file's mark: a page with its corner turned. */
export function FileChipIcon() {
  return (
    <svg
      aria-hidden="true"
      className="cui-chip-icon"
      focusable="false"
      height="12"
      viewBox="0 0 16 16"
      width="12"
    >
      <path d="M4 2h5l3 3v9H4z M9 2v3h3" fill="none" stroke="currentColor" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * The composer's chips, behind its text: the same characters, laid out as the text box lays them
 * out, transparent, with each token's chip drawn under it. It scrolls with the text box.
 */
export function ComposerChips({
  text,
  scroller,
}: {
  readonly text: string;
  readonly scroller: RefObject<HTMLDivElement | null>;
}) {
  const tokens = collectComposerInlineTokens(text);
  if (tokens.length === 0) return null;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const token of tokens) {
    if (token.start < cursor) continue;
    if (token.start > cursor) parts.push(text.slice(cursor, token.start));
    parts.push(
      <mark
        className="cui-chip-mark"
        data-chip={token.type === 'skill' ? 'skill' : 'file'}
        key={token.start}
      >
        {token.source}
      </mark>,
    );
    cursor = token.end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return (
    <div aria-hidden="true" className="cui-composer-chips" ref={scroller}>
      {parts}
      {/* A last empty line still takes a line's height, as the text box gives it one. */}
      {text.endsWith('\n') ? ' ' : null}
    </div>
  );
}

/** A file a composer link names: t3's mention token, whose label is the file's name. */
function fileOfLink(href: string | undefined, label: string): string | null {
  if (href === undefined) return null;
  const [token] = collectComposerInlineTokens(`[${label}](${href}) `);
  return token?.type === 'mention' && token.start === 0 ? token.value : null;
}

/** A sent message's file link, as a chip naming its file. */
export function FileChip({ path, label }: { readonly path: string; readonly label: ReactNode }) {
  return (
    <span className="cui-chip" data-chip="file" title={path}>
      <FileChipIcon />
      {label}
    </span>
  );
}

/** A sent message's skill, as a chip naming it. */
export function SkillChip({ label }: { readonly label: string }) {
  return (
    <span aria-label={`Skill ${label}`} className="cui-chip" data-chip="skill" role="img">
      <SkillChipIcon />
      {label}
    </span>
  );
}

/** A message's text with each `$skill` the harness lists as a chip (t3's `SkillInlineText`). */
function skillChipsIn(text: string, skills: readonly InlineSkill[]): ReactNode {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const { start, end, skill } of matchInlineSkills(text, skills)) {
    if (start < cursor) continue;
    if (start > cursor) nodes.push(text.slice(cursor, start));
    nodes.push(
      <SkillChip key={`${start}:${skill.name}`} label={formatProviderSkillDisplayName(skill)} />,
    );
    cursor = end;
  }
  if (nodes.length === 0) return text;
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

/**
 * Children of a Markdown element with their skills as chips, but none inside code or a link (t3's
 * `renderSkillInlineMarkdownChildren`).
 */
export function withSkillChips(children: ReactNode, skills: readonly InlineSkill[]): ReactNode {
  if (skills.length === 0) return children;
  return Children.map(children, (child) => {
    if (typeof child === 'string') return skillChipsIn(child, skills);
    if (!isValidElement<{ children?: ReactNode; node?: { tagName?: string } }>(child)) return child;
    const tagName = typeof child.type === 'string' ? child.type : child.props.node?.tagName;
    if (tagName === 'code' || tagName === 'a' || tagName === 'pre') return child;
    if (!('children' in child.props)) return child;
    return cloneElement(child, undefined, withSkillChips(child.props.children, skills));
  });
}

/** What `Markdown` draws as chips in a user message: the harness's skills, and file links. */
export interface MarkdownChips {
  readonly skills: readonly InlineSkill[];
}

/** Whether a link is one the `@` menu wrote, and which file: then it is drawn as a chip. */
export function fileChipOf(href: string | undefined, label: string): string | null {
  return fileOfLink(href, label);
}
