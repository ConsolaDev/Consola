/**
 * The permissions switcher in a real page: said, not offered, where the app cannot change the
 * mode; else a chip naming the mode that opens a panel above it, headed "Permissions", one segment
 * per mode offered with its name for a screen reader and the thread's own filled, the shown mode's
 * name and words and when a change applies; a press calls back with the mode, one at a time, and
 * once the host took it the panel closes, the keyboard goes back to the chip and the chip names
 * the new mode; a refusal is said in the host's words and the panel stays; the arrows move the
 * keyboard and show a mode's words without changing it, Enter changes it, Escape closes; a mode
 * the harness does not offer fills no segment and says how it runs; and both appearances read.
 */
import type { RuntimeMode } from '@consola/conversation';
import { useState } from 'react';
import { describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';

import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import { PermissionsControl } from './PermissionsControl.tsx';
import type { PermissionsControlProps } from './PermissionsControl.tsx';
import { PERMISSIONS_HEADING, RUNTIME_MODE_TIMING } from './permissions.ts';

const THREE: readonly RuntimeMode[] = ['approval-required', 'auto-accept-edits', 'full-access'];

/** What an app's runner does with a change: takes it (the thread's mode follows), or refuses it. */
type Answer = { readonly refuse?: string; readonly wait?: Promise<void> };

/** The switcher as an app holds it: the thread's mode follows a change the host took. */
function Held({
  sent,
  answer = () => ({}),
  first = 'approval-required',
  ...props
}: Partial<PermissionsControlProps> & {
  readonly sent: RuntimeMode[];
  readonly answer?: (mode: RuntimeMode) => Answer;
  readonly first?: RuntimeMode;
}) {
  const [mode, setMode] = useState<RuntimeMode>(first);
  return (
    <div className="consola-conversation" style={{ justifyContent: 'flex-end', padding: 200 }}>
      <div>
        <PermissionsControl
          onRuntimeModeChange={async (next) => {
            sent.push(next);
            const { refuse, wait } = answer(next);
            await wait;
            if (refuse !== undefined) throw new Error(refuse);
            setMode(next);
          }}
          runtimeMode={mode}
          runtimeModes={THREE}
          {...props}
        />
      </div>
    </div>
  );
}

const chip = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('.cui-model-access') as HTMLElement;
const popover = () => document.querySelector<HTMLElement>('.cui-permissions-popover');
const segments = () => [...document.querySelectorAll<HTMLElement>('.cui-permissions-mode')];
const shownName = () => document.querySelector('.cui-permissions-name')?.textContent;
const shownWords = () => document.querySelector('.cui-permissions-description')?.textContent;

async function opened(props: Parameters<typeof Held>[0]) {
  const { container } = await render(<Held {...props} />);
  await userEvent.click(chip(container));
  await expect.poll(popover).not.toBeNull();
  await frames();
  return container;
}

describe('the chip', () => {
  it('is said, not offered, where the app cannot change the mode', async () => {
    const { container } = await render(
      <div className="consola-conversation">
        <PermissionsControl runtimeMode="full-access" />
      </div>,
    );
    const said = chip(container);
    expect(said.tagName).toBe('SPAN');
    expect(said.textContent).toBe('Full access: Allow commands and edits without prompts.');
    expect(container.querySelector('button')).toBeNull();
  });

  it('names the mode, with a chevron, and is named for a screen reader', async () => {
    const { container } = await render(<Held sent={[]} />);
    const button = chip(container);
    expect(button.tagName).toBe('BUTTON');
    expect(button.textContent).toBe('Supervised');
    expect(button.getAttribute('aria-label')).toBe('Permissions: Supervised');
    expect(button.querySelectorAll('svg')).toHaveLength(2);
    expect(popover()).toBeNull();
  });
});

describe('the panel', () => {
  it('opens above the chip: the heading, a segment per mode offered, the mode’s words', async () => {
    const container = await opened({ sent: [] });
    const panel = popover() as HTMLElement;
    expect(panel.querySelector('.cui-permissions-heading')?.textContent).toBe(PERMISSIONS_HEADING);
    expect(panel.getAttribute('aria-labelledby')).toBe(
      panel.querySelector('.cui-permissions-heading')?.id,
    );
    expect(panel.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      chip(container).getBoundingClientRect().top,
    );
    expect(segments().map((segment) => segment.getAttribute('aria-label'))).toEqual([
      'Supervised',
      'Auto-accept edits',
      'Full access',
    ]);
    expect(segments().map((segment) => segment.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
    ]);
    // Each segment is a glyph alone, its words described for a screen reader.
    const described = segments()[2] as HTMLElement;
    expect(described.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(
      document.getElementById(described.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('Allow commands and edits without prompts.');
    // The three segments are as wide as each other.
    const widths = segments().map((segment) => Math.round(segment.getBoundingClientRect().width));
    expect(new Set(widths).size).toBe(1);
    expect(shownName()).toBe('Supervised');
    expect(shownWords()).toBe('Ask before commands and file changes.');
    expect(panel.textContent).toContain(RUNTIME_MODE_TIMING);
  });

  it('changes the mode on a press: once the host took it, it closes, the keyboard on the chip, which names it', async () => {
    const sent: RuntimeMode[] = [];
    const container = await opened({ sent });
    await userEvent.click(segments()[1] as HTMLElement);
    expect(sent).toEqual(['auto-accept-edits']);
    await expect.poll(popover).toBeNull();
    await expect.poll(() => chip(container).textContent).toBe('Auto-accept edits');
    expect(document.activeElement).toBe(chip(container));
    expect(chip(container).getAttribute('aria-label')).toBe('Permissions: Auto-accept edits');
  });

  it('sends one change at a time, and nothing for the mode the thread is in', async () => {
    const sent: RuntimeMode[] = [];
    let release = () => {};
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await opened({ sent, answer: () => ({ wait }) });
    await userEvent.click(segments()[0] as HTMLElement);
    expect(sent).toEqual([]);
    await userEvent.click(segments()[2] as HTMLElement);
    await expect
      .poll(() => segments().map((segment) => segment.getAttribute('aria-disabled')))
      .toEqual(['true', 'true', 'true']);
    // Playwright presses nothing that says it is unavailable; a page's own click still lands.
    (segments()[1] as HTMLElement).click();
    await frames();
    expect(sent).toEqual(['full-access']);
    release();
    await expect.poll(popover).toBeNull();
  });

  it('says the host’s words when it refuses, and stays open with the thread’s mode', async () => {
    const sent: RuntimeMode[] = [];
    const container = await opened({
      sent,
      answer: () => ({
        refuse:
          'This harness restarts its session to change the access mode, which would end the turn under way. Change it once the turn ends, or stop the turn first.',
      }),
    });
    await userEvent.click(segments()[2] as HTMLElement);
    await expect
      .poll(() => document.querySelector('.cui-permissions-error')?.textContent)
      .toBe(
        'This harness restarts its session to change the access mode, which would end the turn under way. Change it once the turn ends, or stop the turn first.',
      );
    expect(document.querySelector('.cui-permissions-error')?.getAttribute('role')).toBe('alert');
    expect(popover()).not.toBeNull();
    expect(segments()[0]?.getAttribute('aria-checked')).toBe('true');
    expect(chip(container).textContent).toBe('Supervised');
    expect(sent).toEqual(['full-access']);
  });
});

/**
 * Presses an arrow and waits for the keyboard to land on `segment`. Radix's roving focus moves it
 * a task after the key (a `setTimeout` in its keydown), and Chromium runs input before timers, so
 * a second key sent at once can reach the segment the first is leaving and move from there again:
 * each key waits for its move, as a person sees it land before pressing again.
 */
async function arrowTo(
  key: '{ArrowLeft}' | '{ArrowRight}',
  segment: () => HTMLElement | undefined,
) {
  await userEvent.keyboard(key);
  await expect.poll(() => document.activeElement).toBe(segment());
}

describe('the keyboard', () => {
  it('lands on the thread’s mode; the arrows show a mode’s words without changing it; Enter changes it', async () => {
    const sent: RuntimeMode[] = [];
    const container = await opened({ sent, first: 'auto-accept-edits' });
    await expect.poll(() => document.activeElement).toBe(segments()[1]);
    await arrowTo('{ArrowRight}', () => segments()[2]);
    expect(shownName()).toBe('Full access');
    expect(shownWords()).toBe('Allow commands and edits without prompts.');
    expect(sent).toEqual([]);
    expect(segments()[1]?.getAttribute('aria-checked')).toBe('true');
    await arrowTo('{ArrowLeft}', () => segments()[1]);
    await arrowTo('{ArrowLeft}', () => segments()[0]);
    expect(shownName()).toBe('Supervised');
    await userEvent.keyboard('{Enter}');
    expect(sent).toEqual(['approval-required']);
    await expect.poll(popover).toBeNull();
    await expect.poll(() => document.activeElement).toBe(chip(container));
    expect(chip(container).textContent).toBe('Supervised');
  });

  it('shows a ring on the segment the keyboard is on', async () => {
    await opened({ sent: [] });
    await arrowTo('{ArrowRight}', () => segments()[1]);
    const focused = document.activeElement as HTMLElement;
    expect(getComputedStyle(focused).outlineStyle).toBe('solid');
    expect(getComputedStyle(focused).outlineWidth).toBe('2px');
  });

  it('closes on Escape, the keyboard back on the chip, nothing changed', async () => {
    const sent: RuntimeMode[] = [];
    const container = await opened({ sent });
    await arrowTo('{ArrowRight}', () => segments()[1]);
    await userEvent.keyboard('{Escape}');
    await expect.poll(popover).toBeNull();
    await expect.poll(() => document.activeElement).toBe(chip(container));
    expect(sent).toEqual([]);
  });
});

describe('a mode the harness does not offer', () => {
  it('is named as the thread holds it, fills no segment, and says how the harness runs it', async () => {
    const container = await opened({ sent: [], first: 'auto' });
    expect(chip(container).textContent).toBe('Auto');
    expect(segments().map((segment) => segment.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'false',
    ]);
    expect(popover()?.textContent).toContain(
      "Auto is not one of this harness's modes: it runs as Supervised.",
    );
  });
});

/** The relative luminance of a computed `rgb()`/`rgba()` colour. */
function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

async function drawnIn(appearance: Appearance) {
  const { container } = await render(<Held sent={[]} />, { appearance });
  await userEvent.click(chip(container));
  await expect.poll(popover).not.toBeNull();
  await frames();
  const drawn = {
    name: getComputedStyle(document.querySelector('.cui-permissions-name') as HTMLElement).color,
    background: getComputedStyle(popover() as HTMLElement).backgroundColor,
    filled: getComputedStyle(
      document.querySelector('.rt-SegmentedControlIndicator') as HTMLElement,
      '::before',
    ).backgroundColor,
  };
  await userEvent.keyboard('{Escape}');
  await expect.poll(popover).toBeNull();
  return drawn;
}

describe('light and dark', () => {
  it("reads in both appearances, from the page's theme", async () => {
    const light = await drawnIn('light');
    const dark = await drawnIn('dark');
    expect(luminance(light.name)).toBeLessThan(0.2);
    expect(luminance(light.background)).toBeGreaterThan(0.8);
    expect(luminance(dark.name)).toBeGreaterThan(0.6);
    expect(luminance(dark.background)).toBeLessThan(0.1);
    // The thread's mode is filled: a fill drawn in both.
    expect(light.filled).not.toBe('rgba(0, 0, 0, 0)');
    expect(dark.filled).not.toBe('rgba(0, 0, 0, 0)');
  });
});
