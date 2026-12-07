import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, readThemeText, schemeOf, THEME_KEY } from '../src/domain/theme';
import { themeBeforePaintScript } from './themeBeforePaint';

/** Runs the script over a stand-in page: its storage holding `stored`, its computer `dark`. */
function run(
  stored: string | null | 'throws',
  dark: boolean | 'no matchMedia',
): string | undefined {
  const dataset: Record<string, string> = {};
  const window = {
    localStorage: {
      getItem: (key: string) => {
        if (stored === 'throws') throw new Error('SecurityError');
        return key === THEME_KEY ? stored : null;
      },
    },
    matchMedia:
      dark === 'no matchMedia'
        ? undefined
        : (query: string) => ({ matches: query === '(prefers-color-scheme: dark)' && dark }),
  };
  const document = { documentElement: { dataset } };
  runInNewContext(themeBeforePaintScript(), { window, document });
  return dataset.theme;
}

describe('the scheme set before the page paints', () => {
  it('is the one the page comes to once its scripts run, for every copy and computer', () => {
    for (const stored of ['system', 'light', 'dark', 'sepia', '', null]) {
      for (const dark of [true, false]) {
        const theme = readThemeText(stored) ?? DEFAULT_THEME;
        expect(run(stored, dark), `${stored} on a ${dark ? 'dark' : 'light'} computer`).toBe(
          schemeOf(theme, dark),
        );
      }
    }
  });

  it('follows the computer when storage refuses, and draws light where it cannot say', () => {
    expect(run('throws', true)).toBe('dark');
    expect(run('throws', false)).toBe('light');
    expect(run(null, 'no matchMedia')).toBe('light');
    expect(run('dark', 'no matchMedia')).toBe('dark');
  });
});
