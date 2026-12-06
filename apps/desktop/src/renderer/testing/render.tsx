/**
 * Draws part of the renderer in the test's page as `main.tsx` draws the app:
 * the app's stylesheets, inside Radix Themes' `<Theme>` in the look Settings
 * chose. `setup.ts` unmounts whatever was drawn after each test.
 *
 * No `act`: the page is a real browser, and what a bridge's answer or a lazy
 * chunk starts renders when React schedules it, as in the app. A test waits
 * for what it expects to see (`expect.poll`, `expect.element`), never for a
 * time. The first render is synchronous (`flushSync`), so what a test reads
 * right after `render` is what the first frame shows.
 */
import '@radix-ui/themes/styles.css';
import '../styles/themes/index.css';
import '../styles/global.css';
import '../styles/statusDots.css';

import { Theme } from '@radix-ui/themes';
import { StrictMode } from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { useSettingsStore } from '../stores/settingsStore';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
// A real page renders as the app does; React need not ask for `act` here.
globalThis.IS_REACT_ACT_ENVIRONMENT = false;

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function AppTheme({ children }: { children: ReactNode }) {
  const resolvedTheme = useSettingsStore((state) => state.resolvedTheme);
  return (
    <Theme appearance={resolvedTheme} accentColor="cyan" grayColor="slate">
      {children}
    </Theme>
  );
}

export interface Rendered {
  readonly container: HTMLElement;
  rerender(ui: ReactNode): Promise<void>;
  unmount(): Promise<void>;
}

export interface RenderOptions {
  /**
   * React's StrictMode, as the development app runs: every effect mounts,
   * unmounts and mounts again. Off by default, as in the app's build, so a
   * count of calls is the count the app makes.
   */
  strict?: boolean;
}

/** Draws `ui` in the page, inside the app's theme. */
export async function render(
  ui: ReactNode,
  { strict = false }: RenderOptions = {},
): Promise<Rendered> {
  const container = document.createElement('div');
  container.dataset.testRoot = '';
  document.body.append(container);
  const root = createRoot(container);
  const entry = { root, container };
  mounted.push(entry);
  const wrap = (child: ReactNode) => {
    const themed = <AppTheme>{child}</AppTheme>;
    return strict ? <StrictMode>{themed}</StrictMode> : themed;
  };
  flushSync(() => root.render(wrap(ui)));
  return {
    container,
    rerender: async (next) => {
      flushSync(() => root.render(wrap(next)));
    },
    unmount: async () => {
      root.unmount();
      container.remove();
      mounted.splice(mounted.indexOf(entry), 1);
    },
  };
}

/** Unmounts everything `render` drew: after each test (`setup.ts`). */
export async function unmountAll(): Promise<void> {
  for (const { root, container } of mounted.splice(0).reverse()) {
    root.unmount();
    container.remove();
  }
}

/**
 * Waits `count` animation frames: for what is measured and laid out a frame
 * after it renders (a resize observer, react-resizable-panels' layout). Not
 * for a bridge's answer, which a test waits for by what it draws.
 */
export async function frames(count = 2): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
}
