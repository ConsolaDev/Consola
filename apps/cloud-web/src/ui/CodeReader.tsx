import { syntaxHighlighting } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { Decoration, EditorView, highlightSpecialChars, lineNumbers } from '@codemirror/view';
import { useEffect, useRef, useState } from 'react';
import { isMarkdownPath, markdownViewSaid } from '../domain/markdownView';
import type { MarkdownView } from '../domain/markdownView';
import type { LineSpan } from '../domain/pluginGiven';
import { UNSEEN_SPECIAL_CHARS } from '../domain/unseen';
import { readMarkdownView, writeMarkdownView } from '../services/markdownView';
import { look, shading } from './CodeEditor';
import { languageFor } from './editorLanguages';
import { MarkdownViewToggle } from './MarkdownViewToggle';
import { renderedMarkdown } from './markdownRendered';
import './CodeReader.css';

/**
 * One file's text, to read and never to change, in the editor the definition page edits with:
 * Markdown drawn as it reads or as written, which the person turns between (and this browser
 * remembers, as the editor does), anything else as source. It is as tall as its text up to a
 * limit, then scrolls, and takes the keyboard so that it can be scrolled without a pointer.
 *
 * The text is someone else's: CodeMirror shows it as text, never markup, every character a person
 * cannot see is drawn as a mark (`UNSEEN_SPECIAL_CHARS`: the format characters, the variation
 * selectors and the Hangul fillers, besides CodeMirror's own), nothing in it is loaded, and a link
 * opens only on ⌘-click. A text read before anything is installed opens in the view it is given
 * (`startIn`, Source), whatever this browser keeps, and a turn there is not kept. The lines an
 * update changes are marked (`changed`), and the text starts scrolled to them.
 */
export function CodeReader({
  path,
  text,
  startIn,
  side,
  changed,
}: {
  path: string;
  text: string;
  startIn?: MarkdownView;
  /** Which of two texts it is, "Before" or "After", said before its path. */
  side?: string;
  /** The lines that differ from the other text. */
  changed?: LineSpan;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<MarkdownView>(() => startIn ?? readMarkdownView());
  const [said, setSaid] = useState('');
  const markdown = isMarkdownPath(path);

  const label = side === undefined ? path : `${side}: ${path}`;
  const from = changed?.from ?? 1;
  const to = changed?.to ?? 0;

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const made = new EditorView({
      parent,
      state: EditorState.create({
        doc: text,
        extensions: [readingExtensions(path, label, view), changedMarks({ from, to })],
      }),
    });
    const top = changedTop(made, { from, to });
    if (top > 0) made.scrollDOM.scrollTop = top;
    return () => made.destroy();
  }, [path, label, text, view, from, to]);

  return (
    <div className="code-reader">
      <div className="code-reader-head">
        <span className="code-reader-path" title={path}>
          {side !== undefined && <span className="code-reader-side">{side}</span>}
          {path}
        </span>
        {markdown && (
          <MarkdownViewToggle
            view={view}
            readOnly
            onChoose={(next) => {
              setView(next);
              setSaid(markdownViewSaid(next));
              if (startIn === undefined) writeMarkdownView(next);
            }}
          />
        )}
      </div>
      <div ref={host} className="code-reader-text" />
      <span className="sr-only" role="status">
        {said}
      </span>
    </div>
  );
}

/** The lines that differ, marked. A span is cut to the lines there are. */
function changedMarks({ from, to }: LineSpan): Extension {
  return EditorView.decorations.compute(['doc'], (state) => {
    const marks = [];
    for (let line = Math.max(from, 1); line <= Math.min(to, state.doc.lines); line += 1) {
      marks.push(CHANGED_LINE.range(state.doc.line(line).from));
    }
    return Decoration.set(marks);
  });
}

const CHANGED_LINE = Decoration.line({ class: 'code-reader-changed' });

/** How far down to start, so the first line that differs is in sight with a few above it. */
function changedTop(view: EditorView, { from }: LineSpan): number {
  const line = Math.min(from, view.state.doc.lines);
  if (line <= 1) return 0;
  return view.lineBlockAt(view.state.doc.line(line).from).top - 3 * view.defaultLineHeight;
}

function readingExtensions(path: string, label: string, view: MarkdownView): Extension[] {
  const rendered = isMarkdownPath(path) && view === 'rendered';
  return [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    // Not an editor's box of text but a document: named, focusable and scrolled with the keyboard.
    EditorView.contentAttributes.of({
      'aria-label': label,
      'aria-readonly': 'true',
      tabindex: '0',
    }),
    languageFor(path),
    highlightSpecialChars({ addSpecialChars: UNSEEN_SPECIAL_CHARS }),
    look,
    ...(rendered
      ? [renderedMarkdown()]
      : [lineNumbers(), EditorView.lineWrapping, syntaxHighlighting(shading)]),
  ];
}
