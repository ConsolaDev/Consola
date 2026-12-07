import { Check } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { ChangeEvent, PointerEvent } from 'react';
import { systemHint, THEME_WORDS, THEMES, themeFailureWords } from '../domain/theme';
import type { Scheme, Theme } from '../domain/theme';
import { useThemeControl } from './AppTheme';
import { BrandMark } from './BrandMark';
import type { RevealOrigin } from './themeReveal';
import './AppearancePage.css';

/** How long after a press its point still names where the change came from. */
const PRESS_COUNTS_MS = 1000;

/**
 * Settings › Appearance, the person's own page: how Consola looks to them, which their account
 * keeps (`AppTheme`). Each theme is a radio, drawn as a small window of the app in that theme's
 * very colours (System as both, its seam leaning to what the computer asks for now), so the
 * choice is seen before it is made. A pick shows at once, the new scheme spreading from the
 * press; one the account did not take goes back and says so, with Try again.
 */
export function AppearancePage() {
  const { choice, systemDark, choose } = useThemeControl();
  const name = useId();
  const labelId = useId();
  const descriptionId = useId();
  const press = useRef<{ at: number; point: RevealOrigin } | null>(null);
  const [justChosen, setJustChosen] = useState<Theme | null>(null);

  /** Where the change comes from: the pointer that pressed, else the middle of the window drawn. */
  function originOf(event: ChangeEvent<HTMLInputElement>): RevealOrigin | null {
    const pressed = press.current;
    press.current = null;
    if (pressed && performance.now() - pressed.at < PRESS_COUNTS_MS) return pressed.point;
    const preview = event.currentTarget.closest('.theme-choice')?.querySelector('.theme-preview');
    return preview ? middleOf(preview) : null;
  }

  function onPointerDown(event: PointerEvent<HTMLLabelElement>) {
    press.current = { at: performance.now(), point: { x: event.clientX, y: event.clientY } };
  }

  function pick(theme: Theme, from: RevealOrigin | null) {
    setJustChosen(theme);
    choose(theme, from);
  }

  const { failed } = choice;

  return (
    <section className="settings-section appearance">
      <h2 className="settings-section-title">Appearance</h2>

      <div className="settings-option">
        <div className="settings-option-info">
          <p id={labelId} className="settings-option-label">
            Theme
          </p>
          <p id={descriptionId} className="settings-option-description">
            How Consola looks to you. It’s kept on your account, so every browser you sign in on
            wears it too.
          </p>
        </div>

        <div
          className="theme-choices"
          role="radiogroup"
          aria-labelledby={labelId}
          aria-describedby={descriptionId}
        >
          {THEMES.map((theme) => {
            const checked = choice.shown === theme;
            const words = THEME_WORDS[theme];
            return (
              <label
                key={theme}
                className="theme-choice"
                data-checked={checked || undefined}
                data-just-chosen={(checked && justChosen === theme) || undefined}
                onPointerDown={onPointerDown}
                onAnimationEnd={(event) => {
                  // The check's pop is the longer of the two, so the moment ends with it.
                  if (event.animationName === 'theme-check-pop') setJustChosen(null);
                }}
              >
                <input
                  className="theme-choice-input"
                  type="radio"
                  name={name}
                  value={theme}
                  checked={checked}
                  onChange={(event) => pick(theme, originOf(event))}
                />
                <ThemePreview theme={theme} systemDark={systemDark} />
                <span className="theme-choice-text">
                  <span className="theme-choice-label">
                    {words.label}
                    <Check className="theme-choice-check" size={14} aria-hidden="true" />
                  </span>
                  <span className="theme-choice-hint">
                    {theme === 'system' ? systemHint(systemDark) : words.hint}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </div>

      {failed && (
        <div className="appearance-failure" role="status">
          <p>{themeFailureWords(failed.reason, choice.shown)}</p>
          <button
            type="button"
            className="settings-button"
            onClick={(event) => pick(failed.theme, middleOf(event.currentTarget))}
          >
            Try again
          </button>
        </div>
      )}
    </section>
  );
}

/** The middle of `element` on the window, where a change it stands for starts. */
function middleOf(element: Element): RevealOrigin {
  const box = element.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

/**
 * A theme, drawn as a small window of the app: the rail with Consola's C, the panel's rows and
 * the page's sheet with a few runs, in the scheme's own colours (`data-theme`, which `styles.css`
 * keeps each scheme's colours under). System draws both, parted on a slant that leans toward the
 * scheme the computer asks for now.
 */
function ThemePreview({ theme, systemDark }: { theme: Theme; systemDark: boolean }) {
  if (theme === 'system') {
    return (
      <span
        className="theme-preview theme-preview-split"
        data-now={systemDark ? 'dark' : 'light'}
        aria-hidden="true"
      >
        <MiniApp scheme="light" />
        <MiniApp scheme="dark" />
      </span>
    );
  }
  return (
    <span className="theme-preview" aria-hidden="true">
      <MiniApp scheme={theme} />
    </span>
  );
}

function MiniApp({ scheme }: { scheme: Scheme }) {
  return (
    <span className="mini-app" data-theme={scheme}>
      <span className="mini-rail">
        <span className="mini-mark">
          <BrandMark />
        </span>
        <span className="mini-icon mini-icon-open" />
        <span className="mini-icon" />
        <span className="mini-icon mini-icon-foot" />
      </span>
      <span className="mini-panel">
        <span className="mini-heading" />
        <span className="mini-row mini-row-open" />
        <span className="mini-row" />
        <span className="mini-row mini-row-short" />
      </span>
      <span className="mini-sheet">
        <span className="mini-head">
          <span className="mini-title" />
          <span className="mini-button" />
        </span>
        <span className="mini-run">
          <span className="mini-status mini-status-running" />
          <span className="mini-line" />
        </span>
        <span className="mini-run">
          <span className="mini-status mini-status-done" />
          <span className="mini-line mini-line-short" />
        </span>
        <span className="mini-run">
          <span className="mini-status" />
          <span className="mini-line mini-line-shorter" />
        </span>
      </span>
    </span>
  );
}
