import { syntaxHighlighting } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView, highlightSpecialChars, lineNumbers } from '@codemirror/view';
import { useEffect, useRef, useState } from 'react';
import { isMarkdownPath, markdownViewSaid } from '../domain/markdownView';
import type { MarkdownView } from '../domain/markdownView';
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
 * The text is someone else's: CodeMirror shows it as text, never markup, an invisible character is
 * drawn so that it can be seen, nothing in it is loaded, and a link opens only on ⌘-click.
 */
export function CodeReader({ path, text }: { path: string; text: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<MarkdownView>(readMarkdownView);
  const [said, setSaid] = useState('');
  const markdown = isMarkdownPath(path);

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const made = new EditorView({
      parent,
      state: EditorState.create({ doc: text, extensions: readingExtensions(path, view) }),
    });
    return () => made.destroy();
  }, [path, text, view]);

  return (
    <div className="code-reader">
      <div className="code-reader-head">
        <span className="code-reader-path">{path}</span>
        {markdown && (
          <MarkdownViewToggle
            view={view}
            readOnly
            onChoose={(next) => {
              setView(next);
              setSaid(markdownViewSaid(next));
              writeMarkdownView(next);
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

function readingExtensions(path: string, view: MarkdownView): Extension[] {
  const rendered = isMarkdownPath(path) && view === 'rendered';
  return [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    // Not an editor's box of text but a document: named, focusable and scrolled with the keyboard.
    EditorView.contentAttributes.of({
      'aria-label': path,
      'aria-readonly': 'true',
      tabindex: '0',
    }),
    languageFor(path),
    highlightSpecialChars(),
    look,
    ...(rendered
      ? [renderedMarkdown()]
      : [lineNumbers(), EditorView.lineWrapping, syntaxHighlighting(shading)]),
  ];
}
