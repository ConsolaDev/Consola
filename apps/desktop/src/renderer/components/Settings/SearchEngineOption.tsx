import { useId, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH,
  BROWSER_SEARCH_ENGINES,
  isBrowserSearchEngine,
  isValidSearchUrlTemplate,
} from '../../../shared/browser';
import type { BrowserSearchEngine } from '../../../shared/browser';
import { DEFAULT_PREFERENCES } from '../../../shared/preferences';
import { preferencesBridge } from '../../services/preferencesBridge';
import { usePreferencesStore } from '../../stores/preferencesStore';
import './styles.css';

/** What each engine is called in the list, as t3code names them. */
const SEARCH_ENGINE_LABELS: Record<BrowserSearchEngine, string> = {
  duckduckgo: 'DuckDuckGo',
  google: 'Google',
  bing: 'Bing',
  brave: 'Brave Search',
  kagi: 'Kagi',
  ecosia: 'Ecosia',
  custom: 'Custom',
};

/**
 * Settings → Browser → Search engine: what the address bar, and an agent's
 * `consola_browser_open`, search with when the text is not an address, as
 * t3code's setting has it. Main keeps it for every window; each search reads
 * it as it runs.
 *
 * A native select, as Settings' other lists are. With Custom, a field for the
 * person's own search URL follows, kept when they switch to another engine
 * (so switching back restores it). It is saved as the field loses the
 * keyboard or on Enter, and until it is valid a line says DuckDuckGo is used.
 * While either differs from the default, a reset button follows the label,
 * which puts both back and gives the keyboard to the list.
 */
export function SearchEngineOption() {
  const engine = usePreferencesStore((state) => state.browserSearchEngine);
  const customUrl = usePreferencesStore((state) => state.browserCustomSearchUrl);
  const select = useRef<HTMLSelectElement>(null);
  const id = useId();
  const changed =
    engine !== DEFAULT_PREFERENCES.browserSearchEngine ||
    customUrl !== DEFAULT_PREFERENCES.browserCustomSearchUrl;

  return (
    <>
      <div className="settings-modal-option">
        <div className="settings-modal-option-info">
          <span className="link-target-heading">
            <span id={`${id}-label`} className="settings-modal-option-label">
              Search engine
            </span>
            {changed && (
              <button
                type="button"
                className="link-target-reset"
                aria-label="Reset search engine to default"
                title="Reset to default"
                onClick={() => {
                  void preferencesBridge.setBrowserSearchEngine(
                    DEFAULT_PREFERENCES.browserSearchEngine,
                  );
                  void preferencesBridge.setBrowserCustomSearchUrl(
                    DEFAULT_PREFERENCES.browserCustomSearchUrl,
                  );
                  select.current?.focus();
                }}
              >
                <RotateCcw size={12} aria-hidden="true" />
              </button>
            )}
          </span>
          <span id={`${id}-description`} className="settings-modal-option-description">
            What the address bar searches when you type something that isn't a URL.
          </span>
        </div>
        <select
          ref={select}
          className="dialog-input link-target-select"
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-description`}
          value={engine}
          onChange={(event) => {
            if (isBrowserSearchEngine(event.target.value)) {
              void preferencesBridge.setBrowserSearchEngine(event.target.value);
            }
          }}
        >
          {BROWSER_SEARCH_ENGINES.map((choice) => (
            <option key={choice} value={choice}>
              {SEARCH_ENGINE_LABELS[choice]}
            </option>
          ))}
        </select>
      </div>
      {engine === 'custom' && <CustomSearchUrl saved={customUrl} />}
    </>
  );
}

/**
 * The Custom engine's search URL. What the person types is a draft until the
 * field loses the keyboard or they press Enter; then it goes to main, trimmed,
 * valid or not, and comes back on its push. The warning reads what was saved.
 */
function CustomSearchUrl({ saved }: { saved: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const valid = isValidSearchUrlTemplate(saved);
  // Once what the field shows is what main holds, it reads main's again, so a
  // change from another window shows here. Until then the draft stays, so the
  // field never shows the old value while a save is on its way.
  if (draft !== null && draft === saved) setDraft(null);
  const save = () => {
    if (draft === null) return;
    const next = draft.trim();
    setDraft(next);
    if (next !== saved) void preferencesBridge.setBrowserCustomSearchUrl(next);
  };

  return (
    <div className="settings-modal-option">
      <div className="settings-modal-option-info">
        <label id={`${id}-label`} htmlFor={`${id}-input`} className="settings-modal-option-label">
          Custom search URL
        </label>
        <span id={`${id}-description`} className="settings-modal-option-description">
          Use %s where the search terms go.
        </span>
      </div>
      <input
        id={`${id}-input`}
        className="dialog-input search-url-input"
        type="text"
        value={draft ?? saved}
        placeholder="https://example.com/search?q=%s"
        maxLength={BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH}
        spellCheck={false}
        autoCapitalize="none"
        autoComplete="off"
        aria-invalid={!valid}
        aria-describedby={valid ? `${id}-description` : `${id}-description ${id}-warning`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') save();
        }}
      />
      {!valid && (
        <span id={`${id}-warning`} className="search-url-warning">
          Enter an http or https URL containing %s. Searches use DuckDuckGo until then.
        </span>
      )}
    </div>
  );
}
