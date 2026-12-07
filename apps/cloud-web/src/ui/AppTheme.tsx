import { Theme as RadixTheme } from '@radix-ui/themes';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { followed, initialChoice, loaded, pressed, schemeOf, settled } from '../domain/theme';
import type { Scheme, Theme, ThemeChoice } from '../domain/theme';
import { onSystemSchemeChange, showScheme, systemPrefersDark } from '../services/colorScheme';
import { loadPreferences, saveTheme } from '../services/preferences';
import { onThemeCopyChange, readThemeCopy, writeThemeCopy } from '../services/themeStore';
import { revealScheme } from './themeReveal';
import type { RevealOrigin } from './themeReveal';

/** What Settings › Appearance reads and presses. */
export type ThemeControl = {
  /** What the page wears and why (`domain/theme.ts`). */
  readonly choice: ThemeChoice;
  /** The scheme the page is drawn in now. */
  readonly scheme: Scheme;
  /** Whether the computer asks for dark now, which System follows. */
  readonly systemDark: boolean;
  /**
   * The person chose `theme`: the page wears it at once, revealed from `from` when that moves it
   * to the other scheme, and it goes to their account.
   */
  readonly choose: (theme: Theme, from: RevealOrigin | null) => void;
};

const ThemeContext = createContext<ThemeControl | null>(null);

/** The page's theme, for a screen inside `AppTheme`. */
export function useThemeControl(): ThemeControl {
  const control = useContext(ThemeContext);
  if (control === null) throw new Error('useThemeControl is used outside AppTheme');
  return control;
}

/**
 * The page's theme, around everything it draws: Radix's `Theme` in the scheme the person's theme
 * comes to, and the same scheme on the page's root (`showScheme`), which `styles.css` keeps its
 * colours under. It starts in this browser's copy (`readThemeCopy`, which the root already wears:
 * `build/themeBeforePaint.ts`), then takes the account's once it answers, unless the person
 * pressed first. Each press goes to the account after the one before it, so the account ends as
 * the last press says; this browser's copy follows what the page wears, and other tabs of the
 * browser follow the copy. A computer that moves between light and dark moves a page on System
 * with it, at once.
 */
export function AppTheme({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState(() => initialChoice(readThemeCopy()));
  const [systemDark, setSystemDark] = useState(systemPrefersDark);
  const scheme = schemeOf(choice.shown, systemDark);
  const saves = useRef<Promise<void>>(Promise.resolve());
  // What a press compares itself with, read when it comes rather than when `choose` was made.
  const now = useRef({ scheme, systemDark });
  useLayoutEffect(() => {
    now.current = { scheme, systemDark };
  }, [scheme, systemDark]);

  useEffect(() => onSystemSchemeChange(setSystemDark), []);
  useEffect(() => onThemeCopyChange((theme) => setChoice((held) => followed(held, theme))), []);

  useEffect(() => {
    let live = true;
    void loadPreferences().then((state) => {
      if (live) setChoice((held) => loaded(held, state));
    });
    return () => {
      live = false;
    };
  }, []);

  // Before the browser paints, so the root and Radix's theme never disagree for a frame.
  useLayoutEffect(() => showScheme(scheme), [scheme]);
  useEffect(() => writeThemeCopy(choice.shown), [choice.shown]);

  const choose = useCallback((theme: Theme, from: RevealOrigin | null) => {
    const apply = () => {
      setChoice((held) => pressed(held, theme));
      saves.current = saves.current.then(async () => {
        const answer = await saveTheme(theme);
        setChoice((held) => settled(held, theme, answer));
      });
    };
    const moves = schemeOf(theme, now.current.systemDark) !== now.current.scheme;
    revealScheme(apply, moves ? from : null);
  }, []);

  const control = useMemo(
    () => ({ choice, scheme, systemDark, choose }),
    [choice, scheme, systemDark, choose],
  );

  return (
    <ThemeContext.Provider value={control}>
      <RadixTheme appearance={scheme} accentColor="cyan" grayColor="gray">
        {children}
      </RadixTheme>
    </ThemeContext.Provider>
  );
}
