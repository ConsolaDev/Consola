/**
 * The menu a web link the view draws opens when the app hands it `linkMenu`, as t3's chat opens one
 * on its links: on a right-click, or on the menu key or Shift+F10 with the keyboard on the link.
 * "Open in integrated browser" only where the app has one, "Open in system browser" and "Copy
 * Link", each called with the address once; the copy goes to the clipboard and is said to a screen
 * reader. Choosing an item closes the menu, and the keyboard goes back to the link; a folded
 * message the menu stands over stays folded as the keyboard reaches its items. An email, and
 * any link without `linkMenu`, has none. A message's link, a refused image's link and a search
 * result's (`ExternalLink`) all have it, the timeline carries it to them, and it reads in both
 * appearances, on the app's overlay layer.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';

import { ConversationViewContext } from '../context.ts';
import { ExternalLink } from '../items/ExternalLink.tsx';
import { TurnItemView } from '../items/TurnItemView.tsx';
import { NO_IMAGES } from '../markdown/imagePolicy.ts';
import { Markdown } from '../markdown/Markdown.tsx';
import { contrastOf } from '../testing/contrast.ts';
import { ITEM_FIXTURES, projectionOf, userMessage } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { LINK_COPY_SAID, LINK_MENU_WORDS } from './linkMenu.tsx';
import type { ConversationLinkMenu } from './linkMenu.tsx';

/** The link `ITEM_FIXTURES.assistant_message` holds. */
const RUN = 'https://ci.sprocket.test/runs/42';
/** An image no origin is allowed for, so it is drawn as a link saying it was not loaded. */
const CHART = 'https://images.sprocket.test/chart.png';

const ALL = [LINK_MENU_WORDS.openInApp, LINK_MENU_WORDS.openInSystem, LINK_MENU_WORDS.copy];

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.style.removeProperty('--cui-overlay-layer');
});

/** An app's `linkMenu`, with its own browser unless `inApp` is false, and what each was asked. */
function app({ inApp = true }: { readonly inApp?: boolean } = {}) {
  const openedInApp: string[] = [];
  const openedInSystem: string[] = [];
  const linkMenu: ConversationLinkMenu = {
    openInApp: inApp ? (url) => openedInApp.push(url) : undefined,
    openInSystem: (url) => openedInSystem.push(url),
  };
  return { linkMenu, openedInApp, openedInSystem };
}

/** `child` drawn with the app's `linkMenu`, as the timeline hands it to every row. */
const withMenu = (linkMenu: ConversationLinkMenu | undefined, child: ReactNode) => (
  <ConversationViewContext.Provider value={{ imagePolicy: NO_IMAGES, linkMenu }}>
    <div className="consola-conversation">{child}</div>
  </ConversationViewContext.Provider>
);

/** What the page put on the clipboard. */
function clipboard(): string[] {
  const copied: string[] = [];
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation((text) => {
    copied.push(text);
    return Promise.resolve();
  });
  return copied;
}

/** The element under `container` that `selector` finds first, which the test needs drawn. */
function found(container: HTMLElement, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Nothing drawn for ${selector}`);
  return element;
}

const menu = () => document.querySelector<HTMLElement>('.cui-link-menu');
const items = () => [...document.querySelectorAll<HTMLElement>('.cui-link-menu [role="menuitem"]')];
const itemWords = () => items().map((item) => item.textContent);

function item(words: string): HTMLElement {
  const each = items().find((candidate) => candidate.textContent === words);
  if (each === undefined) throw new Error(`No item ${words}`);
  return each;
}

/** Right-clicks `link` as the person does, and waits for its menu. */
async function openMenu(link: HTMLElement): Promise<void> {
  await userEvent.click(link, { button: 'right' });
  await expect.poll(menu).not.toBeNull();
}

/** Waits for the menu to close and the keyboard to be back on `link`. */
async function closedOnto(link: HTMLElement): Promise<void> {
  await expect.poll(menu).toBeNull();
  await expect.poll(() => document.activeElement).toBe(link);
}

/** Right-clicks `link` and waits a few frames, for a menu that should not come. */
async function rightClickedForNothing(link: HTMLElement): Promise<void> {
  await userEvent.click(link, { button: 'right' });
  await frames();
}

describe("a web link's menu", () => {
  it('opens on a right-click with its three items, in t3’s order', async () => {
    const { container } = await render(
      withMenu(app().linkMenu, <TurnItemView item={ITEM_FIXTURES.assistant_message} />),
    );
    await openMenu(found(container, 'a.cui-link'));
    expect(itemWords()).toEqual(ALL);
    expect(menu()?.getAttribute('role')).toBe('menu');
  });

  it('offers no integrated browser where the app has none', async () => {
    const { container } = await render(
      withMenu(app({ inApp: false }).linkMenu, <Markdown text={`See [the run](${RUN}).`} />),
    );
    await openMenu(found(container, 'a.cui-link'));
    expect(itemWords()).toEqual([LINK_MENU_WORDS.openInSystem, LINK_MENU_WORDS.copy]);
  });

  it('opens in the integrated browser once, closes, and gives the keyboard back to the link', async () => {
    const { linkMenu, openedInApp, openedInSystem } = app();
    const { container } = await render(withMenu(linkMenu, <Markdown text={`[the run](${RUN})`} />));
    const link = found(container, 'a.cui-link');
    await openMenu(link);
    await userEvent.click(item(LINK_MENU_WORDS.openInApp));
    await closedOnto(link);
    expect(openedInApp).toEqual([RUN]);
    expect(openedInSystem).toEqual([]);
  });

  it('opens in the system browser once, and closes', async () => {
    const { linkMenu, openedInApp, openedInSystem } = app();
    const { container } = await render(withMenu(linkMenu, <Markdown text={`[the run](${RUN})`} />));
    const link = found(container, 'a.cui-link');
    await openMenu(link);
    await userEvent.click(item(LINK_MENU_WORDS.openInSystem));
    await closedOnto(link);
    expect(openedInSystem).toEqual([RUN]);
    expect(openedInApp).toEqual([]);
  });

  it('copies the address exactly as the link holds it, and says so politely', async () => {
    const copied = clipboard();
    const { linkMenu, openedInApp, openedInSystem } = app();
    // An address the URL parser would write otherwise (its host's case, no trailing slash).
    const address = 'https://CI.sprocket.test?run=42';
    const { container } = await render(
      withMenu(linkMenu, <Markdown text={`[the run](${address})`} />),
    );
    const link = found(container, 'a.cui-link');
    const status = found(container, '[aria-live="polite"]');
    expect(status.textContent).toBe('');
    await openMenu(link);
    await userEvent.click(item(LINK_MENU_WORDS.copy));
    await closedOnto(link);
    expect(copied).toEqual([address]);
    expect(status.textContent).toBe(LINK_COPY_SAID.copied);
    expect(status.className).toBe('cui-visually-hidden');
    expect(openedInApp).toEqual([]);
    expect(openedInSystem).toEqual([]);
  });

  it('says so when the clipboard is refused, and throws nothing', async () => {
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));
    const { container } = await render(withMenu(app().linkMenu, <Markdown text={`[r](${RUN})`} />));
    const link = found(container, 'a.cui-link');
    await openMenu(link);
    await userEvent.click(item(LINK_MENU_WORDS.copy));
    await closedOnto(link);
    await expect
      .poll(() => found(container, '[aria-live="polite"]').textContent)
      .toBe(LINK_COPY_SAID.failed);
  });

  it('opens with Shift+F10 on the link, the keyboard on its first item, and Enter chooses', async () => {
    const { linkMenu, openedInApp } = app();
    const { container } = await render(withMenu(linkMenu, <Markdown text={`[the run](${RUN})`} />));
    const link = found(container, 'a.cui-link');
    link.focus();
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    await expect.poll(menu).not.toBeNull();
    await expect.poll(() => document.activeElement?.textContent).toBe(LINK_MENU_WORDS.openInApp);
    await userEvent.keyboard('{Enter}');
    await closedOnto(link);
    expect(openedInApp).toEqual([RUN]);
  });

  it('opens with the menu key too, from the link’s lower left corner, and Escape gives the keyboard back', async () => {
    const { linkMenu, openedInApp, openedInSystem } = app();
    const { container } = await render(withMenu(linkMenu, <Markdown text={`[the run](${RUN})`} />));
    const link = found(container, 'a.cui-link');
    link.focus();
    await userEvent.keyboard('{ContextMenu}');
    await expect.poll(menu).not.toBeNull();
    await frames();
    const at = link.getBoundingClientRect();
    const drawn = menu()?.getBoundingClientRect();
    expect(Math.abs((drawn?.top ?? 0) - at.bottom)).toBeLessThan(12);
    expect(Math.abs((drawn?.left ?? 0) - at.left)).toBeLessThan(12);
    await userEvent.keyboard('{Escape}');
    await closedOnto(link);
    expect(openedInApp).toEqual([]);
    expect(openedInSystem).toEqual([]);
  });

  it('leaves a folded message folded as the keyboard reaches its items, which stand below the fold', async () => {
    const text = Array.from({ length: 40 }, (_, index) => `[Run ${index}](${RUN}/${index})`).join(
      '\n\n',
    );
    const { container } = await render(
      withMenu(app().linkMenu, <TurnItemView item={userMessage('long', 0, text)} />),
    );
    const body = found(container, '.cui-msg-fold-body');
    expect(body.dataset.folded).toBe('true');
    const bottom = body.getBoundingClientRect().bottom;
    // The last link the fold shows whole: its menu opens under it, past the fold's edge.
    const link = [...body.querySelectorAll<HTMLElement>('a.cui-link')]
      .filter((each) => each.getBoundingClientRect().bottom <= bottom)
      .at(-1);
    if (link === undefined) throw new Error('The fold shows no link.');
    link.focus();
    expect(body.dataset.folded).toBe('true');
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    await expect.poll(() => document.activeElement?.textContent).toBe(LINK_MENU_WORDS.openInApp);
    await frames();
    // The keyboard moves to the next item once the menu stands in its place, under the fold.
    await userEvent.keyboard('{ArrowDown}');
    await expect.poll(() => document.activeElement?.textContent).toBe(LINK_MENU_WORDS.openInSystem);
    expect((document.activeElement as HTMLElement).getBoundingClientRect().bottom).toBeGreaterThan(
      bottom,
    );
    await frames();
    expect(body.dataset.folded).toBe('true');
    await userEvent.keyboard('{Escape}');
    await closedOnto(link);
    expect(body.dataset.folded).toBe('true');
  });

  it('opens on no other key', async () => {
    const { container } = await render(withMenu(app().linkMenu, <Markdown text={`[r](${RUN})`} />));
    const link = found(container, 'a.cui-link');
    link.focus();
    await userEvent.keyboard('{F10}');
    await frames();
    expect(menu()).toBeNull();
  });

  it('is not offered on an email', async () => {
    const { container } = await render(
      withMenu(app().linkMenu, <Markdown text="Write to [the team](mailto:team@sprocket.test)." />),
    );
    const link = found(container, 'a.cui-link');
    expect(link.getAttribute('href')).toBe('mailto:team@sprocket.test');
    await rightClickedForNothing(link);
    expect(menu()).toBeNull();
    expect(container.querySelector('[aria-live]')).toBeNull();
  });

  it('is not offered without `linkMenu`, and the links are drawn as they always were', async () => {
    const text = `See [the run](${RUN}) and ![a chart](${CHART}).`;
    const plain = await render(<Markdown text={text} />);
    const without = await render(withMenu(undefined, <Markdown text={text} />));
    expect(found(without.container, '.cui-markdown').outerHTML).toBe(
      found(plain.container, '.cui-markdown').outerHTML,
    );
    expect(without.container.querySelector('[data-state], [aria-live]')).toBeNull();
    await rightClickedForNothing(found(without.container, 'a.cui-link'));
    expect(menu()).toBeNull();
    found(without.container, 'a.cui-link').focus();
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    await frames();
    expect(menu()).toBeNull();
  });

  it('is offered on a refused image’s link', async () => {
    const { linkMenu, openedInSystem } = app();
    const { container } = await render(
      withMenu(linkMenu, <Markdown text={`![a chart](${CHART})`} />),
    );
    const link = found(container, 'a.cui-blocked-image');
    await openMenu(link);
    expect(itemWords()).toEqual(ALL);
    await userEvent.click(item(LINK_MENU_WORDS.openInSystem));
    await closedOnto(link);
    expect(openedInSystem).toEqual([CHART]);
  });

  it('is offered on a search result’s link (`ExternalLink`), and none without `linkMenu`', async () => {
    const { linkMenu, openedInApp } = app();
    const { container } = await render(
      withMenu(linkMenu, <ExternalLink href={RUN}>The run</ExternalLink>),
    );
    const link = found(container, 'a.cui-link');
    await openMenu(link);
    expect(itemWords()).toEqual(ALL);
    await userEvent.click(item(LINK_MENU_WORDS.openInApp));
    await closedOnto(link);
    expect(openedInApp).toEqual([RUN]);

    const without = await render(
      withMenu(undefined, <ExternalLink href={RUN}>The run</ExternalLink>),
    );
    await rightClickedForNothing(found(without.container, 'a.cui-link'));
    expect(menu()).toBeNull();
  });

  it('is carried to the rows by the timeline', async () => {
    const { linkMenu, openedInSystem } = app();
    const { container } = await render(
      <ConversationTimeline
        linkMenu={linkMenu}
        projection={projectionOf([ITEM_FIXTURES.assistant_message])}
      />,
    );
    await expect.poll(() => container.querySelector('a.cui-link')).not.toBeNull();
    const link = found(container, 'a.cui-link');
    await openMenu(link);
    expect(itemWords()).toEqual(ALL);
    await userEvent.click(item(LINK_MENU_WORDS.openInSystem));
    await closedOnto(link);
    expect(openedInSystem).toEqual([RUN]);
  });

  it("draws on the app's overlay layer, above what the app layers itself", async () => {
    const { container } = await render(withMenu(app().linkMenu, <Markdown text={`[r](${RUN})`} />));
    const link = found(container, 'a.cui-link');
    await openMenu(link);
    const layer = () => menu()?.closest<HTMLElement>('[data-radix-popper-content-wrapper]');
    await expect
      .poll(() => layer() && getComputedStyle(layer() as HTMLElement).zIndex)
      .toBe('1000');
    // It carries the root class itself, being drawn at the page's root.
    expect(menu()?.classList.contains('consola-conversation')).toBe(true);
    await userEvent.keyboard('{Escape}');
    await closedOnto(link);
    // The desktop puts it on its dialogs' layer, above its in-app browser's pages.
    document.documentElement.style.setProperty('--cui-overlay-layer', '300');
    await openMenu(link);
    await expect.poll(() => layer() && getComputedStyle(layer() as HTMLElement).zIndex).toBe('300');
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
  const { container } = await render(withMenu(app().linkMenu, <Markdown text={`[r](${RUN})`} />), {
    appearance,
  });
  const link = found(container, 'a.cui-link');
  await openMenu(link);
  await frames();
  const shown = menu() as HTMLElement;
  // The items' words (Radix's scroll area draws a `<style>` of its own beside them).
  const words = contrastOf(shown).filter((each) => (ALL as readonly string[]).includes(each.words));
  const drawn = {
    words: words.map((each) => each.words),
    least: words[0]?.ratio ?? 0,
    background: getComputedStyle(shown).backgroundColor,
  };
  await userEvent.keyboard('{Escape}');
  await closedOnto(link);
  return drawn;
}

describe('light and dark', () => {
  it("reads in both appearances, from the page's theme", async () => {
    const light = await drawnIn('light');
    const dark = await drawnIn('dark');
    expect(light.words.toSorted()).toEqual(ALL.toSorted());
    expect(dark.words.toSorted()).toEqual(ALL.toSorted());
    expect(light.least).toBeGreaterThanOrEqual(4.5);
    expect(dark.least).toBeGreaterThanOrEqual(4.5);
    expect(luminance(light.background)).toBeGreaterThan(0.8);
    expect(luminance(dark.background)).toBeLessThan(0.1);
  });
});
