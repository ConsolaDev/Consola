/**
 * Draws a view in the test's page, inside Radix Themes' `<Theme>` with both stylesheets, as an
 * embedder does, and removes it after the test.
 */
import '@radix-ui/themes/styles.css';
import '../styles.css';

import { Theme } from '@radix-ui/themes';
import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach } from 'vite-plus/test';

import { forgetLogStates } from '../log/logState.ts';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

export type Appearance = 'light' | 'dark';

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  // The fixtures share one thread: what one test opened is not open in the next.
  forgetLogStates();
});

export interface Rendered {
  readonly container: HTMLElement;
  rerender(ui: ReactNode): Promise<void>;
}

/** Draws `ui` in a box `height` pixels tall, in the `appearance` given. */
export async function render(
  ui: ReactNode,
  { appearance = 'light', height = 600 }: { appearance?: Appearance; height?: number } = {},
): Promise<Rendered> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  const wrap = (child: ReactNode) => (
    <Theme appearance={appearance} hasBackground>
      <div style={{ height, display: 'flex', flexDirection: 'column' }}>{child}</div>
    </Theme>
  );
  await act(async () => root.render(wrap(ui)));
  return {
    container,
    rerender: async (next) => {
      await act(async () => root.render(wrap(next)));
    },
  };
}

/** Waits a few frames, so what the page drew has settled (measured, scrolled). */
export async function frames(count = 4): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }
}
