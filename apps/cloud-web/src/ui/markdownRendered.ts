import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { EditorSelection, Prec } from '@codemirror/state';
import type { EditorState, Extension, Range } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  placeholder,
  ViewPlugin,
  WidgetType,
} from '@codemirror/view';
import type { Command, DecorationSet, ViewUpdate } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import {
  isMarksOnly,
  linkTarget,
  listContinuation,
  listLineOf,
  listMarkerAt,
  toggledTaskBox,
} from '../domain/markdownView';

/**
 * A Markdown file drawn as it reads, and edited in place: the rendered view of the definition's
 * editor. It is the same CodeMirror document as the source, never a second copy, so what the
 * person types is exactly what the file holds, and undo, search, problems and the caret all keep
 * working. Headings take their size, emphasis its weight, a link its colour, a list its bullets,
 * a task a box that ticks, code a block and the front matter a sheet of properties; the marks
 * that make them (`#`, `**`, `[…](…)`, `- `, the fences) are hidden, and come back on the line
 * the caret is on (inside the span, for inline marks), so they are always there to edit. With
 * the keyboard elsewhere every mark is hidden, and the file reads as a document.
 *
 * Nothing in the file is run or loaded: a link opens only on ⌘-click (Ctrl-click), only to an
 * address written out in full; an image shows its description, never its picture. In a state that
 * is read-only (`CodeReader`) no mark comes back, whatever has the keyboard, and no box ticks; and
 * since nobody there can put the caret somewhere to see what is hidden, nothing but Markdown's own
 * marks is hidden (`isMarksOnly`): every link and image stays as written, with its target and its
 * title, and so do a fence's words, so a file someone else wrote hides nothing it says.
 */
export function renderedMarkdown(): Extension {
  return [
    renderedPlugin,
    renderedEvents,
    renderedKeys,
    renderedLook,
    EditorView.editorAttributes.of({ class: 'cm-md-doc' }),
    EditorView.lineWrapping,
    syntaxHighlighting(prose),
    placeholder(PLACEHOLDER),
  ];
}

/** What an empty Markdown file says in the rendered view. */
const PLACEHOLDER = 'Write in Markdown: # starts a heading, - a list, **two stars** make bold.';

const OPEN_HINT =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
    ? '⌘-click to open'
    : 'Ctrl-click to open';

type Stretch = { readonly from: number; readonly to: number };
type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

/** How deep a list's bullets and indents go before they stop stepping in. */
const DEPTH_CAP = 6;
const BULLETS = ['•', '◦', '▪'];

/**
 * The rendered view's decorations for a state: what is drawn, and which marks are hidden. Marks
 * show where `reveal` touches them (the person's selection, while the editor has the keyboard).
 * Only `ranges` are drawn (the lines on screen); the whole file when left out. A pure function of
 * the state, so it is tested without a page.
 *
 * Every hidden stretch stays inside one line, as a view plugin's decorations must.
 */
export function renderedDecorations(
  state: EditorState,
  options: { readonly reveal: readonly Stretch[]; readonly ranges?: readonly Stretch[] },
): DecorationSet {
  const draw = new Drawing(state, options.reveal);
  const tree = syntaxTree(state);
  const ranges = options.ranges ?? [{ from: 0, to: state.doc.length }];
  for (const { from, to } of ranges) {
    tree.iterate({ from, to, enter: (node) => visit(draw, node.node) });
  }
  draw.finishLists();
  for (const { from, to } of ranges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      if (line.text.trim() === '' && !draw.code.has(line.from)) draw.line(line.from, 'cm-md-gap');
      pos = line.to + 1;
    }
  }
  return draw.finish();
}

/** A block's first and last line numbers. */
type BlockLines = { readonly first: number; readonly last: number };

/** A list item's line as the lists are read: its marker, or a line its text continues on. */
type ListEntry =
  | {
      readonly kind: 'mark';
      readonly depth: number;
      readonly markFrom: number;
      readonly contentStart: number;
      readonly hanging: boolean;
      readonly label: string;
      readonly ordered: boolean;
    }
  | { readonly kind: 'more'; readonly depth: number; readonly textStart: number };

/** The decorations being gathered for one drawing. */
class Drawing {
  /** Lines of code and of the front matter, which keep their blank lines and their indents. */
  readonly code = new Set<number>();
  private readonly decorations: Array<Range<Decoration>> = [];
  private readonly lines = new Map<number, Set<string>>();
  private readonly lists = new Map<number, ListEntry>();
  private readonly hidden: Stretch[] = [];
  private readonly seen = new Set<string>();

  constructor(
    readonly state: EditorState,
    readonly reveal: readonly Stretch[],
  ) {}

  /** Whether the person's selection touches a stretch, ends included: its marks show there. */
  shows(from: number, to: number): boolean {
    return this.reveal.some((range) => range.from <= to && range.to >= from);
  }

  /** Whether the selection is inside a stretch, past its ends. */
  inside(from: number, to: number): boolean {
    return this.reveal.some((range) => range.from < to && range.to > from);
  }

  char(pos: number): string {
    return this.state.doc.sliceString(pos, pos + 1);
  }

  line(pos: number, ...classes: string[]): void {
    const from = this.state.doc.lineAt(pos).from;
    let held = this.lines.get(from);
    if (!held) {
      held = new Set();
      this.lines.set(from, held);
    }
    for (const name of classes) if (name) held.add(name);
  }

  /** Hides a stretch of one line, or draws a widget in its place. */
  hide(from: number, to: number, widget?: WidgetType): void {
    if (from >= to) return;
    const { doc } = this.state;
    if (doc.lineAt(from).number !== doc.lineAt(to).number) return;
    // Nobody can bring it back in a read-only view, so whatever says something stays in sight.
    if (this.state.readOnly && !isMarksOnly(doc.sliceString(from, to))) return;
    if (this.hidden.some((range) => range.from < to && range.to > from)) return;
    const key = `h${from}:${to}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.hidden.push({ from, to });
    this.decorations.push(
      (widget ? Decoration.replace({ widget }) : Decoration.replace({})).range(from, to),
    );
  }

  mark(
    from: number,
    to: number,
    spec: { class: string; attributes?: Record<string, string> },
  ): void {
    if (from >= to) return;
    const key = `m${from}:${to}:${spec.class}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.decorations.push(Decoration.mark(spec).range(from, to));
  }

  /** Every line of a block, from its first to its last, each told where it sits in it. */
  block(node: SyntaxNode, name: string, code: boolean): BlockLines {
    const { doc } = this.state;
    const first = doc.lineAt(node.from);
    const last = lastLineOf(doc, node);
    for (let n = first.number; n <= last.number; n++) {
      const line = doc.line(n);
      if (code) this.code.add(line.from);
      this.line(
        line.from,
        name,
        n === first.number ? `${name}-first` : '',
        n === last.number ? `${name}-last` : '',
      );
    }
    return { first: first.number, last: last.number };
  }

  /** A list's line, read: a marker always outranks a line that continues an item; deeper wins. */
  list(lineFrom: number, entry: ListEntry): void {
    const held = this.lists.get(lineFrom);
    if (held?.kind === 'mark' && entry.kind === 'more') return;
    if (held && held.kind === entry.kind && held.depth > entry.depth) return;
    this.lists.set(lineFrom, entry);
  }

  /** The lists' bullets and indents, once every item has been read. */
  finishLists(): void {
    for (const [lineFrom, entry] of this.lists) {
      if (entry.kind === 'mark') {
        // The marker shows while the caret is before the item's text, where it is edited.
        if (this.reveal.some((range) => range.from < entry.contentStart && range.to >= lineFrom)) {
          continue;
        }
        const widget = new ListMarkWidget(entry.label, entry.ordered, entry.hanging);
        if (entry.hanging) {
          this.line(lineFrom, 'cm-md-li', `cm-md-li-d${entry.depth}`);
          this.hide(lineFrom, entry.contentStart, widget);
        } else {
          this.hide(entry.markFrom, entry.contentStart, widget);
        }
      } else {
        if (this.code.has(lineFrom)) continue;
        if (this.reveal.some((range) => range.from < entry.textStart && range.to >= lineFrom)) {
          continue;
        }
        this.line(lineFrom, 'cm-md-li', 'cm-md-li-more', `cm-md-li-d${entry.depth}`);
        this.hide(lineFrom, entry.textStart);
      }
    }
  }

  finish(): DecorationSet {
    for (const [from, classes] of this.lines) {
      if (classes.size === 0) continue;
      this.decorations.push(Decoration.line({ class: [...classes].join(' ') }).range(from));
    }
    return Decoration.set(this.decorations, true);
  }
}

/** A block's last line: the one its end is on, unless it ends at the start of the next. */
function lastLineOf(doc: EditorState['doc'], node: SyntaxNode) {
  const first = doc.lineAt(node.from);
  const end = doc.lineAt(node.to);
  return node.to === end.from && end.number > first.number ? doc.line(end.number - 1) : end;
}

function childrenOf(node: SyntaxNode, name: string): SyntaxNode[] {
  const found: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) found.push(child);
  }
  return found;
}

const isSpace = (char: string) => char === ' ' || char === '\t';

function listDepth(node: SyntaxNode): number {
  let depth = 0;
  for (let up: SyntaxNode | null = node.parent; up; up = up.parent) {
    if (up.name === 'BulletList' || up.name === 'OrderedList') depth++;
  }
  return Math.max(1, Math.min(depth, DEPTH_CAP));
}

function linkAttributes(href: string | null): Record<string, string> {
  return href ? { 'data-href': href, title: `${href}\n${OPEN_HINT}` } : {};
}

/** Draws one node of the tree; false keeps out of its children. */
function visit(draw: Drawing, node: SyntaxNode): boolean {
  const { doc } = draw.state;
  const name = node.name;

  const heading = /^ATXHeading([1-6])$/.exec(name);
  if (heading) {
    const line = doc.lineAt(node.from);
    draw.line(line.from, 'cm-md-h', `cm-md-h${heading[1]}`);
    if (!draw.shows(line.from, line.to)) {
      childrenOf(node, 'HeaderMark').forEach((mark, index) => {
        if (index === 0) {
          let end = mark.to;
          while (end < line.to && isSpace(draw.char(end))) end++;
          draw.hide(mark.from, end);
        } else {
          let start = mark.from;
          while (start > line.from && isSpace(draw.char(start - 1))) start--;
          draw.hide(start, mark.to);
        }
      });
    }
    return true;
  }

  switch (name) {
    case 'SetextHeading1':
    case 'SetextHeading2': {
      const underline = childrenOf(node, 'HeaderMark').at(-1);
      const first = doc.lineAt(node.from).number;
      const last = underline ? doc.lineAt(underline.from).number - 1 : first;
      for (let n = first; n <= last; n++) {
        draw.line(doc.line(n).from, 'cm-md-h', name === 'SetextHeading1' ? 'cm-md-h1' : 'cm-md-h2');
      }
      if (underline) draw.line(underline.from, 'cm-md-setext');
      return true;
    }
    case 'Emphasis':
    case 'StrongEmphasis':
    case 'Strikethrough': {
      if (!draw.shows(node.from, node.to)) {
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if (child.name === 'EmphasisMark' || child.name === 'StrikethroughMark') {
            draw.hide(child.from, child.to);
          }
        }
      }
      return true;
    }
    case 'InlineCode': {
      const marks = childrenOf(node, 'CodeMark');
      const open = marks[0];
      const close = marks.length > 1 ? marks.at(-1) : undefined;
      if (!open || !close) return false;
      if (draw.shows(node.from, node.to)) {
        draw.mark(node.from, node.to, { class: 'cm-md-code' });
      } else {
        draw.mark(open.to, close.from, { class: 'cm-md-code' });
        draw.hide(open.from, open.to);
        draw.hide(close.from, close.to);
      }
      return false;
    }
    case 'Link':
    case 'Image': {
      const [open, close] = childrenOf(node, 'LinkMark');
      const url = node.getChild('URL');
      // `[note]` with nothing after it is text: only a written address or a reference is a link.
      if (!open || !close || (!url && !node.getChild('LinkLabel'))) return false;
      const address = url ? doc.sliceString(url.from, url.to) : '';
      if (name === 'Link') {
        draw.mark(open.to, close.from, {
          class: 'cm-md-link',
          attributes: linkAttributes(linkTarget(address)),
        });
      } else {
        draw.mark(open.to, close.from, {
          class: 'cm-md-image',
          attributes: address ? { title: address } : {},
        });
      }
      // Read only, its target and its title stay in sight, whatever they are.
      if (!draw.shows(node.from, node.to) && !draw.state.readOnly) {
        draw.hide(open.from, open.to, name === 'Image' ? IMAGE_MARK : undefined);
        draw.hide(close.from, node.to);
      }
      return false;
    }
    case 'Autolink': {
      const url = node.getChild('URL');
      if (!url) return false;
      draw.mark(url.from, url.to, {
        class: 'cm-md-link',
        attributes: linkAttributes(linkTarget(doc.sliceString(url.from, url.to))),
      });
      if (!draw.shows(node.from, node.to)) {
        for (const mark of childrenOf(node, 'LinkMark')) draw.hide(mark.from, mark.to);
      }
      return false;
    }
    case 'URL': {
      // An address GitHub links by itself, or one in a link's definition.
      draw.mark(node.from, node.to, {
        class: 'cm-md-link',
        attributes: linkAttributes(linkTarget(doc.sliceString(node.from, node.to))),
      });
      return false;
    }
    case 'ListItem': {
      const mark = node.getChild('ListMark');
      if (!mark) return true;
      const line = doc.lineAt(mark.from);
      let contentStart = mark.to;
      while (contentStart < line.to && isSpace(draw.char(contentStart))) contentStart++;
      if (contentStart === mark.to && contentStart < line.to) return true;
      const depth = listDepth(node);
      const ordered = node.parent?.name === 'OrderedList';
      // A task is drawn by its box alone, as GitHub draws it: its bullet keeps only its room.
      const task = (node.getChild('Task') ?? node.getChild('Paragraph')?.getChild('Task')) != null;
      draw.list(line.from, {
        kind: 'mark',
        depth,
        markFrom: mark.from,
        contentStart,
        // Only an item that starts its line takes the hanging indent: one in a quote keeps the quote's.
        hanging: /^[ \t]*$/.test(doc.sliceString(line.from, mark.from)),
        label: ordered
          ? doc.sliceString(mark.from, mark.to)
          : task
            ? ''
            : (BULLETS[(depth - 1) % 3] ?? '•'),
        ordered,
      });
      const last = lastLineOf(doc, node);
      for (let n = line.number + 1; n <= last.number; n++) {
        const more = doc.line(n);
        // Only plain space is an indent: any other, the byte-order mark say, is drawn.
        const text = more.text.replace(/^[ \t]+/, '');
        if (text === '' || text.startsWith('>')) continue;
        draw.list(more.from, {
          kind: 'more',
          depth,
          textStart: more.from + (more.text.length - text.length),
        });
      }
      return true;
    }
    case 'Task': {
      const box = node.getChild('TaskMarker');
      if (!box) return true;
      const checked = /x/i.test(doc.sliceString(box.from, box.to));
      if (checked) draw.mark(box.to, node.to, { class: 'cm-md-task-done' });
      if (!draw.inside(box.from, box.to)) draw.hide(box.from, box.to, new TaskWidget(checked));
      return true;
    }
    case 'Blockquote': {
      if (node.parent?.name !== 'Blockquote') draw.block(node, 'cm-md-quote', false);
      return true;
    }
    case 'QuoteMark': {
      const line = doc.lineAt(node.from);
      if (!draw.shows(line.from, line.to)) {
        draw.hide(
          node.from,
          node.to < line.to && isSpace(draw.char(node.to)) ? node.to + 1 : node.to,
        );
      }
      return false;
    }
    case 'FencedCode': {
      const { first, last } = draw.block(node, 'cm-md-pre', true);
      const marks = childrenOf(node, 'CodeMark');
      const open = marks[0];
      const close = marks.length > 1 ? marks.at(-1) : undefined;
      if (open && !draw.shows(node.from, node.to)) {
        const info = node.getChild('CodeInfo');
        const opening = doc.line(first);
        if (draw.state.readOnly && info) {
          // Its words are the file's text, where a character no one can see is marked as anywhere.
          draw.hide(open.from, info.from);
          draw.mark(info.from, info.to, { class: 'cm-md-fence-label' });
        } else {
          draw.hide(
            open.from,
            opening.to,
            new FenceLabelWidget(info ? doc.sliceString(info.from, info.to) : ''),
          );
        }
        if (close && doc.lineAt(close.from).number === last && last !== first) {
          draw.hide(close.from, doc.line(last).to);
          draw.line(close.from, 'cm-md-shut');
        }
      }
      return false;
    }
    case 'CodeBlock': {
      draw.block(node, 'cm-md-pre', true);
      return false;
    }
    case 'HorizontalRule': {
      const line = doc.lineAt(node.from);
      draw.line(line.from, 'cm-md-hr');
      if (!draw.shows(line.from, line.to)) draw.hide(node.from, node.to, RULE);
      return false;
    }
    case 'Table': {
      draw.block(node, 'cm-md-table', false);
      return false;
    }
    case 'HTMLBlock':
    case 'CommentBlock':
    case 'ProcessingInstructionBlock':
    case 'HTMLTag':
    case 'Comment': {
      draw.mark(node.from, node.to, { class: 'cm-md-html' });
      return false;
    }
    case 'Escape': {
      if (!draw.shows(node.from, node.to)) draw.hide(node.from, node.from + 1);
      return false;
    }
    case 'Frontmatter': {
      const { first, last } = draw.block(node, 'cm-md-props', true);
      if (!draw.shows(node.from, node.to)) {
        const dashes = childrenOf(node, 'DashLine');
        const opening = dashes[0];
        const closing = dashes.length > 1 ? dashes.at(-1) : undefined;
        if (opening) {
          const line = doc.lineAt(opening.from);
          draw.hide(line.from, line.to, PROPS_LABEL);
        }
        if (closing) {
          const line = doc.lineAt(closing.from);
          if (line.number !== first && line.number === last) {
            draw.hide(line.from, line.to);
            draw.line(line.from, 'cm-md-shut');
          }
        }
      }
      return false;
    }
    default:
      return true;
  }
}

/* ---- What stands in for the marks ---- */

class ListMarkWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly ordered: boolean,
    readonly hanging: boolean,
  ) {
    super();
  }

  override eq(other: ListMarkWidget): boolean {
    return (
      other.label === this.label && other.ordered === this.ordered && other.hanging === this.hanging
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const mark = view.dom.ownerDocument.createElement('span');
    mark.className = [
      'cm-md-li-mark',
      this.ordered ? 'cm-md-li-number' : 'cm-md-li-bullet',
      this.hanging ? '' : 'cm-md-li-mark-inline',
    ]
      .filter(Boolean)
      .join(' ');
    mark.textContent = this.label;
    mark.setAttribute('aria-hidden', 'true');
    return mark;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const SVG = 'http://www.w3.org/2000/svg';

/**
 * A task's box, ticked by a click (or ⌘Enter on its line). It keeps its element when it changes,
 * so the tick draws itself as the box fills, once, and never as a page opens on ticked boxes.
 */
class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  override eq(other: TaskWidget): boolean {
    return other.checked === this.checked;
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const box = doc.createElement('span');
    box.className = 'cm-md-task';
    box.setAttribute('role', 'checkbox');
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 12 12');
    svg.setAttribute('aria-hidden', 'true');
    const tick = doc.createElementNS(SVG, 'path');
    tick.setAttribute('d', 'M2.6 6.4 5 8.7 9.5 3.6');
    tick.setAttribute('pathLength', '1');
    svg.append(tick);
    box.append(svg);
    this.updateDOM(box);
    return box;
  }

  override updateDOM(dom: HTMLElement): boolean {
    dom.toggleAttribute('data-checked', this.checked);
    dom.setAttribute('aria-checked', String(this.checked));
    dom.title = this.checked ? 'Done. Click to reopen' : 'Click to mark done';
    return true;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

class FenceLabelWidget extends WidgetType {
  constructor(readonly language: string) {
    super();
  }

  override eq(other: FenceLabelWidget): boolean {
    return other.language === this.language;
  }

  toDOM(view: EditorView): HTMLElement {
    const label = view.dom.ownerDocument.createElement('span');
    label.className = 'cm-md-fence-label';
    label.textContent = this.language;
    return label;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

class TextWidget extends WidgetType {
  constructor(
    readonly className: string,
    readonly text: string,
  ) {
    super();
  }

  override eq(other: TextWidget): boolean {
    return other.className === this.className && other.text === this.text;
  }

  toDOM(view: EditorView): HTMLElement {
    const element = view.dom.ownerDocument.createElement('span');
    element.className = this.className;
    element.textContent = this.text;
    return element;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** A picture's frame, before its description: the picture itself is never loaded. */
class ImageMarkWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const mark = doc.createElement('span');
    mark.className = 'cm-md-image-mark';
    mark.setAttribute('aria-hidden', 'true');
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    for (const [tag, attributes] of [
      ['rect', { x: '2', y: '3', width: '12', height: '10', rx: '2' }],
      ['circle', { cx: '6', cy: '7', r: '1.2' }],
      ['path', { d: 'm3 12 3.5-3.5L9 11l2-2 3 3' }],
    ] as const) {
      const shape = doc.createElementNS(SVG, tag);
      for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, value);
      svg.append(shape);
    }
    mark.append(svg);
    return mark;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const PROPS_LABEL = new TextWidget('cm-md-props-label', 'Properties');
const RULE = new TextWidget('cm-md-rule', '');
const IMAGE_MARK = new ImageMarkWidget();

/* ---- The person's hands on it ---- */

function toggleTaskAt(view: EditorView, pos: number): boolean {
  if (view.state.readOnly) return false;
  const box = view.state.doc.sliceString(pos, pos + 3);
  const next = toggledTaskBox(box);
  if (next === null) return false;
  view.dispatch({ changes: { from: pos, to: pos + 3, insert: next }, userEvent: 'input.toggle' });
  return true;
}

const renderedEvents = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false;
    const target = event.target instanceof Element ? event.target : null;
    const box = target?.closest('.cm-md-task');
    if (box) {
      event.preventDefault();
      return toggleTaskAt(view, view.posAtDOM(box));
    }
    if (event.metaKey || event.ctrlKey) {
      const href = target?.closest<HTMLElement>('.cm-md-link[data-href]')?.dataset.href;
      if (href && linkTarget(href) === href) {
        event.preventDefault();
        window.open(href, '_blank', 'noopener,noreferrer');
        return true;
      }
    }
    return false;
  },
});

/** Whether a place is in code or the front matter, where Markdown's keys keep out. */
function inCode(state: EditorState, pos: number): boolean {
  for (
    let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
    node;
    node = node.parent
  ) {
    if (/^(FencedCode|CodeBlock|Frontmatter|FrontmatterContent)$/.test(node.name)) return true;
  }
  return false;
}

/** Enter at the end of a list item starts the next; on an empty one it ends the list. */
const continueList: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (state.selection.ranges.length > 1 || !range.empty || inCode(state, range.head)) return false;
  const line = state.doc.lineAt(range.head);
  const next = listContinuation(line.text, range.head - line.from);
  if (!next) return false;
  if (next.kind === 'end') {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: '' },
      selection: { anchor: line.from },
      userEvent: 'delete',
    });
    return true;
  }
  view.dispatch({
    changes: { from: range.head, insert: next.insert },
    selection: { anchor: range.head + next.insert.length },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
};

/** Backspace at the start of a list item's text takes its bullet, which is drawn as one thing. */
const removeListMarker: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (state.selection.ranges.length > 1 || !range.empty || inCode(state, range.head)) return false;
  const line = state.doc.lineAt(range.head);
  const marker = listMarkerAt(line.text, range.head - line.from);
  if (!marker) return false;
  view.dispatch({
    changes: { from: line.from + marker.from, to: line.from + marker.to, insert: '' },
    userEvent: 'delete.backward',
  });
  return true;
};

/** ⌘Enter on a task's line ticks or clears its box. */
const toggleTaskOnLine: Command = (view) => {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const box = listLineOf(line.text)?.box;
  return box ? toggleTaskAt(view, line.from + box.from) : false;
};

/** ⌘B and ⌘I: the selection wrapped in a mark, or unwrapped when it already sits in one. */
function wrapWith(mark: string): Command {
  return (view) => {
    const { state } = view;
    view.dispatch(
      state.changeByRange((range) => {
        const before = state.sliceDoc(range.from - mark.length, range.from);
        const after = state.sliceDoc(range.to, range.to + mark.length);
        if (before === mark && after === mark) {
          return {
            changes: [
              { from: range.from - mark.length, to: range.from },
              { from: range.to, to: range.to + mark.length },
            ],
            range: EditorSelection.range(range.from - mark.length, range.to - mark.length),
          };
        }
        return {
          changes: [
            { from: range.from, insert: mark },
            { from: range.to, insert: mark },
          ],
          range: EditorSelection.range(range.from + mark.length, range.to + mark.length),
        };
      }),
      { userEvent: 'input' },
    );
    return true;
  };
}

const renderedKeys = Prec.high(
  keymap.of([
    { key: 'Enter', run: continueList },
    { key: 'Backspace', run: removeListMarker },
    { key: 'Mod-Enter', run: toggleTaskOnLine },
    { key: 'Mod-b', run: wrapWith('**') },
    { key: 'Mod-i', run: wrapWith('*') },
  ]),
);

const renderedPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = drawn(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.focusChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = drawn(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function drawn(view: EditorView): DecorationSet {
  return renderedDecorations(view.state, {
    reveal: view.hasFocus && !view.state.readOnly ? view.state.selection.ranges : [],
    ranges: view.visibleRanges,
  });
}

/* ---- Its look ---- */

/**
 * The rendered view's shading: the words in the text's colour, emphasis in weight and style, a
 * link in the accent; the marks, where they show, quiet. In the front matter the keys are quiet
 * and the values plain, as a sheet of properties reads.
 */
const prose = HighlightStyle.define([
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: 'var(--font-weight-semibold)' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--cyan-text)' },
  { tag: t.quote, color: 'var(--text-2)' },
  {
    tag: [t.processingInstruction, t.meta, t.contentSeparator, t.labelName, t.atom],
    color: 'var(--text-3)',
  },
  { tag: [t.definition(t.propertyName), t.propertyName], color: 'var(--text-3)' },
  { tag: [t.separator, t.punctuation], color: 'var(--text-3)' },
  { tag: [t.comment, t.lineComment], color: 'var(--text-3)', fontStyle: 'italic' },
]);

type ThemeRules = Parameters<typeof EditorView.theme>[0];

/** Rules scoped to the rendered view, so they outrank the editor's own look whatever its order. */
function scoped(rules: ThemeRules): ThemeRules {
  return Object.fromEntries(
    Object.entries(rules).map(([selector, style]) => [
      selector
        .split(',')
        .map((part) => `&.cm-md-doc ${part.trim()}`)
        .join(', '),
      style,
    ]),
  );
}

const tint = (percent: number) => `color-mix(in srgb, var(--text) ${percent}%, transparent)`;

/** A list's indent for its depth: room for its bullet or number, then a step per level. */
const depths: ThemeRules = Object.fromEntries(
  Array.from({ length: DEPTH_CAP }, (_, index) => [
    `.cm-md-li-d${index + 1}`,
    { '--md-li-box': `${(index * 1.6 + 1.9).toFixed(2)}em` },
  ]),
);

const renderedLook = EditorView.theme(
  scoped({
    '.cm-scroller': {
      fontFamily: 'var(--font-sans)',
      lineHeight: 'var(--line-height-relaxed)',
    },
    '.cm-content': {
      boxSizing: 'content-box',
      width: '100%',
      maxWidth: '68ch',
      margin: '0 auto',
      padding: '28px 32px 72px',
    },
    '.cm-line': { padding: '0 2px' },
    '.cm-placeholder': { color: 'var(--text-3)' },

    // Headings, in the scale's steps.
    '.cm-md-h': { fontWeight: 'var(--font-weight-semibold)', color: 'var(--text)' },
    '.cm-md-h1': {
      fontSize: 'var(--font-size-xl)',
      lineHeight: 'var(--line-height-tight)',
      paddingTop: '0.9em',
      paddingBottom: '0.3em',
    },
    '.cm-md-h2': {
      fontSize: 'var(--font-size-lg)',
      lineHeight: 'var(--line-height-tight)',
      paddingTop: '0.85em',
      paddingBottom: '0.2em',
    },
    '.cm-md-h3': { paddingTop: '0.6em' },
    '.cm-md-h4, .cm-md-h5, .cm-md-h6': { paddingTop: '0.5em', color: 'var(--text-2)' },
    '.cm-md-setext': { color: 'var(--text-3)' },
    // A blank line between blocks is a breath, not a whole line.
    '.cm-md-gap': { lineHeight: '1' },

    // Inline.
    '.cm-md-code': {
      padding: '0.1em 0.32em',
      borderRadius: '4px',
      backgroundColor: tint(7),
      fontFamily: 'var(--font-mono)',
      fontSize: 'var(--font-size-sm)',
    },
    '.cm-md-link': {
      color: 'var(--cyan-text)',
      textDecoration: 'underline',
      textDecorationColor: 'color-mix(in srgb, var(--cyan-text) 40%, transparent)',
      textUnderlineOffset: '3px',
    },
    '.cm-md-image': { color: 'var(--text-2)' },
    '.cm-md-image-mark': {
      display: 'inline-block',
      width: '1.1em',
      height: '1.1em',
      marginRight: '0.3em',
      verticalAlign: '-0.2em',
      color: 'var(--text-3)',
    },
    '.cm-md-image-mark svg': {
      width: '100%',
      height: '100%',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '1.4',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    '.cm-md-html': {
      color: 'var(--text-3)',
      fontFamily: 'var(--font-mono)',
      fontSize: 'var(--font-size-sm)',
    },

    // Lists: the bullet in a box as wide as the indent, so a long item wraps under its text.
    ...depths,
    '.cm-md-li': {
      paddingInlineStart: 'calc(var(--md-li-box) + 2px)',
      textIndent: 'calc(-1 * var(--md-li-box))',
    },
    '.cm-md-li-more': { textIndent: '0' },
    '.cm-md-li-mark': {
      display: 'inline-block',
      boxSizing: 'border-box',
      width: 'var(--md-li-box)',
      paddingRight: '0.55em',
      textAlign: 'right',
      textIndent: '0',
      color: 'var(--text-3)',
      fontVariantNumeric: 'tabular-nums',
    },
    '.cm-md-li-number': { color: 'var(--text-2)' },
    '.cm-md-li-mark-inline': { width: 'auto', paddingRight: '0.45em' },

    // A task's box: hollow, then filled in the accent, its tick drawing itself.
    '.cm-md-task': {
      display: 'inline-grid',
      placeItems: 'center',
      boxSizing: 'border-box',
      width: '1.1em',
      height: '1.1em',
      marginRight: '0.45em',
      verticalAlign: '-0.18em',
      border: '1px solid var(--line-strong)',
      borderRadius: '4px',
      color: 'var(--bg)',
      textIndent: '0',
      cursor: 'pointer',
      transition:
        'background-color 160ms var(--ease-out-quart), border-color 160ms var(--ease-out-quart)',
    },
    '.cm-md-task:hover': { borderColor: 'var(--text-3)' },
    '.cm-md-task[data-checked]': { backgroundColor: 'var(--cyan)', borderColor: 'var(--cyan)' },
    '.cm-md-task svg': {
      width: '80%',
      height: '80%',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '1.8',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    '.cm-md-task path': {
      strokeDasharray: '1',
      strokeDashoffset: '1',
      transition: 'stroke-dashoffset 240ms var(--ease-out-quart) 40ms',
    },
    '.cm-md-task[data-checked] path': { strokeDashoffset: '0' },
    '.cm-md-task-done': { color: 'var(--text-3)' },

    // Blocks: a quote, code and the front matter each on a quiet panel, rounded at its ends.
    '.cm-md-quote': {
      backgroundColor: tint(4),
      color: 'var(--text-2)',
      paddingInline: '14px 12px',
    },
    '.cm-md-quote-first': {
      borderTopLeftRadius: 'var(--radius-md)',
      borderTopRightRadius: 'var(--radius-md)',
      paddingTop: '6px',
    },
    '.cm-md-quote-last': {
      borderBottomLeftRadius: 'var(--radius-md)',
      borderBottomRightRadius: 'var(--radius-md)',
      paddingBottom: '6px',
    },
    '.cm-md-pre, .cm-md-props, .cm-md-table': {
      fontFamily: 'var(--font-mono)',
      fontSize: 'var(--font-size-sm)',
      lineHeight: '1.65',
    },
    '.cm-md-pre, .cm-md-props': { paddingInline: '14px' },
    '.cm-md-pre': { backgroundColor: tint(4.5) },
    '.cm-md-props': { backgroundColor: 'var(--bg-sidebar)', color: 'var(--text)' },
    '.cm-md-pre-first, .cm-md-props-first': {
      borderTopLeftRadius: 'var(--radius-md)',
      borderTopRightRadius: 'var(--radius-md)',
      paddingTop: '4px',
    },
    '.cm-md-pre-last, .cm-md-props-last': {
      borderBottomLeftRadius: 'var(--radius-md)',
      borderBottomRightRadius: 'var(--radius-md)',
      paddingBottom: '4px',
    },
    // A closing fence, hidden, is only the panel's foot.
    '.cm-md-shut': { lineHeight: '0.5' },
    '.cm-md-fence-label': {
      color: 'var(--text-3)',
      fontSize: 'var(--font-size-xs)',
      letterSpacing: '0.02em',
    },
    '.cm-md-props-label': {
      color: 'var(--text-3)',
      fontFamily: 'var(--font-sans)',
      fontWeight: 'var(--font-weight-medium)',
    },
    '.cm-md-table': { color: 'var(--text-2)' },
    '.cm-md-rule': {
      display: 'inline-block',
      width: '100%',
      height: '1px',
      verticalAlign: 'middle',
      backgroundColor: 'var(--line-strong)',
    },
  }),
);
