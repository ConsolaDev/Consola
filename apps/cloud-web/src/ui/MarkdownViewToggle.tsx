import { BookOpenText, CodeXml } from 'lucide-react';
import { MARKDOWN_VIEWS } from '../domain/markdownView';
import type { MarkdownView } from '../domain/markdownView';
import './MarkdownViewToggle.css';

const TURN_KEYS =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘E' : 'Ctrl+E';

/**
 * Rendered or Source, for the Markdown file in front: two buttons over one thumb that slides to
 * the one chosen. The choice holds for every Markdown file, and the page keeps it in this browser.
 * A file that is only read (`readOnly`) has no ⌘E to offer.
 */
export function MarkdownViewToggle({
  view,
  onChoose,
  readOnly = false,
}: {
  view: MarkdownView;
  onChoose: (view: MarkdownView) => void;
  readOnly?: boolean;
}) {
  return (
    <fieldset className="md-view-toggle" data-view={view}>
      <legend className="sr-only">Show Markdown</legend>
      <span className="md-view-thumb" aria-hidden="true" />
      {MARKDOWN_VIEWS.map((option) => (
        <button
          key={option.view}
          type="button"
          className="md-view-option"
          aria-pressed={view === option.view}
          title={readOnly ? option.readHint : `${option.hint} (${TURN_KEYS})`}
          onClick={() => onChoose(option.view)}
        >
          {option.view === 'rendered' ? (
            <BookOpenText size={13} aria-hidden="true" />
          ) : (
            <CodeXml size={13} aria-hidden="true" />
          )}
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}
