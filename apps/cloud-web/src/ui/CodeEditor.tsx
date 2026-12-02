import {
  defaultKeymap,
  historyKeymap,
  indentWithTab,
  history as undoHistory,
} from '@codemirror/commands';
import { HighlightStyle, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { setDiagnostics } from '@codemirror/lint';
import type { Diagnostic } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import {
  Annotation,
  Compartment,
  EditorState,
  RangeSet,
  StateEffect,
  StateField,
} from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import {
  Decoration,
  drawSelection,
  EditorView,
  GutterMarker,
  gutterLineClass,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { useEffect, useRef } from 'react';
import { isMarkdownPath } from '../domain/markdownView';
import type { MarkdownView } from '../domain/markdownView';
import { languageFor } from './editorLanguages';
import { renderedMarkdown } from './markdownRendered';

/**
 * One factory file's text, editable, in CodeMirror: YAML for `.yaml` and `.yml`, Markdown with
 * YAML front matter for `.md` (an agent, a skill's `SKILL.md`), plain text otherwise. Source is
 * shaded in the run page's colours (keys in the accent, strings green, numbers warm, the rest
 * quiet) and laid out in the app's monospace. A Markdown file in the `rendered` view is drawn as
 * it reads and edited in place (`markdownRendered.ts`); ⌘E, or `markdownView` changing, turns it
 * between the two, keeping the line at the top of the editor where it was.
 *
 * Each file keeps its own editor state (its undo history, selection and scroll) while the person
 * moves between tabs, so switching back lands where they were. A renamed file's state moves with
 * it (`moves`), its language and label following the new name, and every change is reported for
 * the file shown, so typing after a rename edits the file where it is now. `problems` are drawn
 * on their lines: a wavy underline, its message on hover, and the line's number in the danger
 * colour. `reveal` scrolls to a line, puts the caret there and lights the line once, as a problem
 * asks; a new file asks without the light, for its caret.
 *
 * The text is someone's: CodeMirror shows it as text, never markup. The file's path labels it.
 */
export function CodeEditor({
  path,
  text,
  markdownView,
  problems,
  reveal,
  moves,
  onChange,
  onToggleMarkdownView,
  onRevealed,
}: {
  path: string;
  text: string;
  /** How Markdown files are shown: drawn as they read, or as written. */
  markdownView: MarkdownView;
  /** This file's problems that have a line: drawn on it. */
  problems: ReadonlyArray<{ line: number; message: string }>;
  /** A line to bring into view, lit once unless `flash` is false; a new `seq` asks again. */
  reveal: { path: string; line: number; seq: number; flash?: boolean } | null;
  /** Files renamed since the last `seq`: old path to new. */
  moves: { seq: number; moves: ReadonlyArray<readonly [string, string]> } | null;
  onChange: (path: string, text: string) => void;
  /** ⌘E in a Markdown file: the page turns the view. */
  onToggleMarkdownView: () => void;
  /** A reveal was acted on: the page lets it go, so an editor mounted later never acts on it. */
  onRevealed: (seq: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const states = useRef(new Map<string, EditorState>());
  const shown = useRef<string | null>(null);
  const movedSeq = useRef(0);
  const revealedSeq = useRef(0);
  const flashTimer = useRef<number | undefined>(undefined);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onRevealedRef = useRef(onRevealed);
  onRevealedRef.current = onRevealed;
  const onToggleRef = useRef(onToggleMarkdownView);
  onToggleRef.current = onToggleMarkdownView;
  const viewShown = useRef(markdownView);
  // Every change is the file shown's: the view holds one file's state at a time.
  const report = useRef((next: string) => {
    if (shown.current !== null) onChangeRef.current(shown.current, next);
  });
  // ⌘E is a Markdown file's alone: anywhere else it is left to the browser.
  const toggle = useRef(() => {
    if (shown.current === null || !isMarkdownPath(shown.current)) return false;
    onToggleRef.current();
    return true;
  });

  // The view, made once; each file's state is swapped in below.
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const made = new EditorView({ parent });
    view.current = made;
    return () => {
      made.destroy();
      view.current = null;
      shown.current = null;
    };
  }, []);

  // Renamed files: each kept state moves to its new path, and the one shown follows in place.
  useEffect(() => {
    if (!moves || moves.seq === movedSeq.current) return;
    movedSeq.current = moves.seq;
    const moving = moves.moves.map(([from, to]) => [to, states.current.get(from)] as const);
    for (const [from] of moves.moves) states.current.delete(from);
    for (const [to, state] of moving) {
      if (state) states.current.set(to, retargeted(state, to, viewShown.current));
    }
    const current = view.current;
    const shownMove = moves.moves.find(([from]) => from === shown.current);
    if (current && shownMove) {
      shown.current = shownMove[1];
      current.dispatch({ effects: retargetEffects(shownMove[1], viewShown.current) });
    }
  }, [moves]);

  // The file shown, and its text when it changes from outside (a newer version brought in).
  useEffect(() => {
    const current = view.current;
    if (!current) return;
    if (shown.current !== path) {
      if (shown.current !== null) states.current.set(shown.current, current.state);
      const kept = states.current.get(path);
      const state =
        kept && kept.doc.toString() === text
          ? kept
          : EditorState.create({
              doc: text,
              extensions: extensionsFor(path, viewShown.current, report.current, toggle.current),
            });
      current.setState(state);
      shown.current = path;
      // A kept state was made in the view of its day: it takes the one chosen since.
      if (state === kept && isMarkdownPath(path)) {
        current.dispatch({ effects: viewSlot.reconfigure(viewFor(path, viewShown.current)) });
      }
    } else if (current.state.doc.toString() !== text) {
      current.dispatch({
        changes: { from: 0, to: current.state.doc.length, insert: text },
        annotations: [fromOutside.of(true)],
      });
    }
  }, [path, text]);

  // The Markdown view turned: the file shown takes it, the line at the top staying at the top,
  // and its text settles in once. Kept states take it as they are shown again.
  useEffect(() => {
    if (viewShown.current === markdownView) return;
    viewShown.current = markdownView;
    const current = view.current;
    const file = shown.current;
    if (!current || file === null || !isMarkdownPath(file)) return;
    const top = current.lineBlockAtHeight(current.scrollDOM.scrollTop).from;
    current.dispatch({
      effects: [
        viewSlot.reconfigure(viewFor(file, markdownView)),
        EditorView.scrollIntoView(top, { y: 'start' }),
      ],
    });
    const element = host.current;
    if (!element || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    element.classList.remove('md-turned');
    void element.offsetWidth;
    element.classList.add('md-turned');
  }, [markdownView]);

  // The file's problems, on their lines. Drawn again for each state swapped in.
  useEffect(() => {
    const current = view.current;
    if (!current || shown.current !== path) return;
    const { doc } = current.state;
    const diagnostics: Diagnostic[] = [];
    const lines = new Set<number>();
    for (const problem of problems) {
      if (problem.line < 1 || problem.line > doc.lines) continue;
      const line = doc.line(problem.line);
      const indent = line.text.length - line.text.trimStart().length;
      const from = line.from + Math.min(indent, line.length);
      diagnostics.push({
        from,
        to: Math.max(line.to, from),
        severity: 'error',
        message: problem.message,
      });
      lines.add(problem.line);
    }
    current.dispatch(setDiagnostics(current.state, diagnostics));
    current.dispatch({ effects: setProblemLines.of([...lines]) });
  }, [path, problems]);

  // A line to reveal: scrolled to, the caret put there, lit once. Each reveal acts once, so coming
  // back to its file (a tab, a rename back) keeps the place the person left there.
  useEffect(() => {
    const current = view.current;
    if (!current || !reveal || reveal.path !== path || reveal.seq === revealedSeq.current) return;
    revealedSeq.current = reveal.seq;
    onRevealedRef.current(reveal.seq);
    const { doc } = current.state;
    const line = doc.line(Math.min(Math.max(reveal.line, 1), doc.lines));
    const lit =
      reveal.flash !== false && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    current.dispatch({
      selection: { anchor: line.from },
      effects: [
        EditorView.scrollIntoView(line.from, { y: 'center' }),
        ...(lit ? [flashLine.of(line.from)] : []),
      ],
    });
    current.focus();
    if (!lit) return;
    // The light goes out on its own time, not the effect's: the page lets the reveal go at once,
    // which runs this effect again, and a light left on would replay as its line is redrawn.
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => {
      view.current?.dispatch({ effects: flashLine.of(null) });
    }, FLASH_MS);
  }, [reveal, path]);

  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  return (
    <div
      ref={host}
      className="code-editor"
      onAnimationEnd={(event) => {
        if (event.animationName === 'md-turn') event.currentTarget.classList.remove('md-turned');
      }}
    />
  );
}

/** How long a revealed line stays lit: its animation's length, in `FactoryDefinition.css`. */
const FLASH_MS = 1300;

/** A change the page made (a newer version's text), which is no edit of the person's. */
const fromOutside = Annotation.define<boolean>();

/** The line lit once as it is revealed: its start, or null to put the light out. */
const flashLine = StateEffect.define<number | null>();

const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(lit, transaction) {
    let next = lit.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(flashLine)) continue;
      next =
        effect.value === null
          ? Decoration.none
          : Decoration.set([Decoration.line({ class: 'cm-flash' }).range(effect.value)]);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** The lines with a problem, whose numbers the gutter draws in the danger colour. */
const setProblemLines = StateEffect.define<number[]>();

const problemLineMarker = new (class extends GutterMarker {
  elementClass = 'cm-problem-line';
})();

const problemLinesField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(marked, transaction) {
    let next = marked.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setProblemLines)) continue;
      const { doc } = transaction.state;
      next = RangeSet.of(
        effect.value
          .filter((line) => line >= 1 && line <= doc.lines)
          .sort((a, b) => a - b)
          .map((line) => problemLineMarker.range(doc.line(line).from)),
      );
    }
    return next;
  },
  provide: (field) => gutterLineClass.from(field),
});

/**
 * The run page's shading (`RunFileView.css`), in CodeMirror's terms: a key in the accent, a
 * quoted string green, a number or literal warm, punctuation and comments quiet. Markdown keeps
 * its headings and emphasis in weight and style, never in colour, but for links.
 */
export const shading = HighlightStyle.define([
  { tag: [t.definition(t.propertyName), t.propertyName], color: 'var(--cyan-text)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--success)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--warning)' },
  { tag: [t.separator, t.punctuation, t.meta, t.processingInstruction], color: 'var(--text-3)' },
  { tag: [t.comment, t.lineComment], color: 'var(--text-3)', fontStyle: 'italic' },
  { tag: [t.labelName, t.typeName, t.keyword], color: 'var(--cyan-text)' },
  { tag: t.heading, fontWeight: 'var(--font-weight-semibold)' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: 'var(--font-weight-semibold)' },
  { tag: [t.link, t.url], color: 'var(--cyan-text)' },
  { tag: [t.monospace, t.quote], color: 'var(--text-2)' },
]);

/**
 * CodeMirror's own parts in the app's tokens: the selection in the accent's muted fill, the
 * caret in the text colour, a problem's wavy underline in the danger colour, hover cards and the
 * search bar drawn as the app's menus and fields. A theme outranks CodeMirror's base styles,
 * which a stylesheet would have to out-specify; the page's layout is in `FactoryDefinition.css`.
 */
export const look = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--bg)',
    color: 'var(--text)',
    fontSize: 'var(--font-size-md)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6' },
  '.cm-content': { padding: '10px 0 28px', caretColor: 'var(--text)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
    { backgroundColor: 'var(--cyan-muted)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--cyan) 14%, transparent)' },
  '.cm-searchMatch': {
    backgroundColor: 'color-mix(in srgb, var(--warning) 22%, transparent)',
    outline: 'none',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in srgb, var(--warning) 45%, transparent)',
  },
  '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--text-3)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 14px 0 18px', minWidth: '2ch' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--text) 3.5%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-2)' },
  '.cm-gutterElement.cm-problem-line': { color: 'var(--danger)' },
  '.cm-lintRange-error': {
    backgroundImage: 'none',
    textDecoration: 'underline wavy var(--danger)',
    textDecorationThickness: '1px',
    textDecorationSkipInk: 'none',
    textUnderlineOffset: '4px',
  },
  '.cm-tooltip': {
    border: '1px solid var(--line-strong)',
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--bg-pop)',
    color: 'var(--text)',
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.18)',
    overflow: 'hidden',
  },
  '.cm-tooltip-lint': { padding: '0' },
  '.cm-diagnostic': {
    maxWidth: '56ch',
    padding: '6px 10px',
    border: 'none',
    fontFamily: 'var(--font-sans)',
    fontSize: 'var(--font-size-sm)',
    lineHeight: 'var(--line-height-normal)',
    whiteSpace: 'pre-wrap',
  },
  '.cm-diagnostic-error': { borderLeft: 'none' },
  '.cm-panels': {
    backgroundColor: 'var(--bg-sidebar)',
    color: 'var(--text)',
    fontFamily: 'var(--font-sans)',
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--line)' },
  '.cm-search': { padding: '6px 10px', fontSize: 'var(--font-size-sm)' },
  '.cm-search label': { color: 'var(--text-2)' },
  '.cm-textfield': {
    padding: '3px 8px',
    border: '1px solid var(--line-strong)',
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--bg)',
    color: 'var(--text)',
    fontSize: 'var(--font-size-sm)',
  },
  '.cm-button': {
    padding: '3px 10px',
    border: '1px solid var(--line-strong)',
    borderRadius: 'var(--radius-md)',
    backgroundImage: 'none',
    backgroundColor: 'transparent',
    color: 'var(--text)',
    fontSize: 'var(--font-size-sm)',
  },
  '.cm-button:hover': { backgroundColor: 'var(--hover)' },
  '.cm-search [name=close]': { color: 'var(--text-2)', fontSize: 'var(--font-size-lg)' },
});

/**
 * What a file's name decides in its state, swapped when it is renamed: its language and label,
 * and how it is shown (`viewSlot`), which the Markdown view chosen decides for a `.md` file too.
 */
const languageSlot = new Compartment();
const labelSlot = new Compartment();
const viewSlot = new Compartment();

const labelFor = (path: string) => EditorView.contentAttributes.of({ 'aria-label': path });

/**
 * How a file is shown: a Markdown file in the rendered view drawn as it reads, with no gutter;
 * anything else as source, numbered, its line in front lit, shaded in the run page's colours.
 */
function viewFor(path: string, view: MarkdownView): Extension {
  if (isMarkdownPath(path) && view === 'rendered') return renderedMarkdown();
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    syntaxHighlighting(shading),
  ];
}

function retargetEffects(path: string, view: MarkdownView): Array<StateEffect<unknown>> {
  return [
    languageSlot.reconfigure(languageFor(path)),
    labelSlot.reconfigure(labelFor(path)),
    viewSlot.reconfigure(viewFor(path, view)),
  ];
}

/** A kept state for the file it now names. */
function retargeted(state: EditorState, path: string, view: MarkdownView): EditorState {
  return state.update({ effects: retargetEffects(path, view) }).state;
}

function extensionsFor(
  path: string,
  view: MarkdownView,
  onChange: (text: string) => void,
  onToggleView: () => boolean,
): Extension[] {
  return [
    viewSlot.of(viewFor(path, view)),
    highlightSpecialChars(),
    undoHistory(),
    drawSelection(),
    highlightSelectionMatches(),
    search({ top: true }),
    indentUnit.of('  '),
    EditorState.tabSize.of(2),
    languageSlot.of(languageFor(path)),
    look,
    flashField,
    problemLinesField,
    // ⌘S is the page's: it listens on the window, whatever has the keyboard. ⌘E turns a
    // Markdown file between its rendered view and its source.
    keymap.of([
      { key: 'Mod-e', run: onToggleView },
      ...searchKeymap,
      ...historyKeymap,
      ...defaultKeymap,
      indentWithTab,
    ]),
    labelSlot.of(labelFor(path)),
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      if (update.transactions.some((transaction) => transaction.annotation(fromOutside))) return;
      onChange(update.state.doc.toString());
    }),
  ];
}
