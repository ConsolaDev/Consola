/**
 * A click on a web link the view draws, handed to the embedding app (`onOpenLink`), as t3's chat
 * hands a link to its "Open links in" setting: a message's link, a refused image's link and a
 * search result's (`ExternalLink`). Whether the page's own opening was stopped is read after the
 * view's handler, as t3's scenario reads it (`defaultPrevented`); the test then stops it itself, so
 * no click opens a tab.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';

import { ConversationViewContext } from '../context.ts';
import { ExternalLink } from '../items/ExternalLink.tsx';
import { TurnItemView } from '../items/TurnItemView.tsx';
import { NO_IMAGES } from '../markdown/imagePolicy.ts';
import { Markdown } from '../markdown/Markdown.tsx';
import { ITEM_FIXTURES, projectionOf } from '../testing/items.ts';
import { render } from '../testing/render.tsx';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import type { LinkClick } from './linkClick.ts';

/** The link `ITEM_FIXTURES.assistant_message` holds. */
const RUN = 'https://ci.sprocket.test/runs/42';
/** An image no origin is allowed for, so it is drawn as a link saying it was not loaded. */
const CHART = 'https://images.sprocket.test/chart.png';

type OpenLink = (url: string, click: LinkClick) => boolean;

/** An app's `onOpenLink` that answers `takes`, and what it was asked. */
function opener(takes: boolean) {
  const asked: Array<{ readonly url: string; readonly click: LinkClick }> = [];
  const onOpenLink: OpenLink = (url, click) => {
    asked.push({ url, click });
    return takes;
  };
  return { asked, onOpenLink };
}

/** `child` drawn with the app's `onOpenLink`, as the timeline hands it to every row. */
const opening = (onOpenLink: OpenLink, child: ReactNode) => (
  <ConversationViewContext.Provider value={{ imagePolicy: NO_IMAGES, onOpenLink }}>
    {child}
  </ConversationViewContext.Provider>
);

const PLAIN: LinkClick = {
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  button: 0,
};

let stopListening: (() => void) | null = null;
afterEach(() => {
  stopListening?.();
  stopListening = null;
});

/**
 * Clicks `link` as the person does, and answers whether the page's own opening was stopped. The
 * listener is the click's last stop (the window, as it bubbles), after React's at the view's root:
 * it reads `defaultPrevented` there, then stops the opening itself.
 */
async function clickSeen(
  link: HTMLElement,
  options?: Parameters<typeof userEvent.click>[1],
): Promise<boolean> {
  const seen: boolean[] = [];
  const listener = (event: MouseEvent) => {
    seen.push(event.defaultPrevented);
    event.preventDefault();
  };
  window.addEventListener('click', listener);
  stopListening = () => window.removeEventListener('click', listener);
  await userEvent.click(link, options);
  await expect.poll(() => seen.length).toBe(1);
  stopListening();
  stopListening = null;
  return seen[0] === true;
}

/** The element under `container` that `selector` finds first, which the test needs drawn. */
function found(container: HTMLElement, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Nothing drawn for ${selector}`);
  return element;
}

describe('a click on a web link the view draws', () => {
  it('is the app’s when it opens the link: asked with the address and a plain click, the page’s own opening stopped', async () => {
    const { asked, onOpenLink } = opener(true);
    const { container } = await render(
      opening(onOpenLink, <TurnItemView item={ITEM_FIXTURES.assistant_message} />),
    );
    expect(await clickSeen(found(container, 'a.cui-link'))).toBe(true);
    expect(asked).toEqual([{ url: RUN, click: PLAIN }]);
  });

  it('says which keys were held', async () => {
    const { asked, onOpenLink } = opener(true);
    const { container } = await render(
      opening(onOpenLink, <Markdown text={`See [the run](${RUN}).`} />),
    );
    expect(await clickSeen(found(container, 'a.cui-link'), { modifiers: ['Meta'] })).toBe(true);
    expect(asked).toEqual([{ url: RUN, click: { ...PLAIN, metaKey: true } }]);
  });

  it('is left to the link when the app does not open it: it opens apart from the page', async () => {
    const { asked, onOpenLink } = opener(false);
    const { container } = await render(
      opening(onOpenLink, <Markdown text={`See [the run](${RUN}).`} />),
    );
    const link = found(container, 'a.cui-link');
    expect(await clickSeen(link)).toBe(false);
    expect(asked).toEqual([{ url: RUN, click: PLAIN }]);
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('on an email is never the app’s', async () => {
    const { asked, onOpenLink } = opener(true);
    const { container } = await render(
      opening(onOpenLink, <Markdown text="Write to [the team](mailto:team@sprocket.test)." />),
    );
    const link = found(container, 'a.cui-link');
    expect(link.getAttribute('href')).toBe('mailto:team@sprocket.test');
    expect(await clickSeen(link)).toBe(false);
    expect(asked).toEqual([]);
  });

  it('opens apart from the page with no `onOpenLink`, and the links are drawn the same either way', async () => {
    const text = `See [the run](${RUN}) and ![a chart](${CHART}).`;
    const without = await render(<Markdown text={text} />);
    const withIt = await render(opening(opener(true).onOpenLink, <Markdown text={text} />));
    expect(found(withIt.container, '.cui-markdown').outerHTML).toBe(
      found(without.container, '.cui-markdown').outerHTML,
    );
    expect(await clickSeen(found(without.container, 'a.cui-link'))).toBe(false);
    expect(await clickSeen(found(without.container, 'a.cui-blocked-image'))).toBe(false);
  });

  it('on a refused image’s link is the app’s too', async () => {
    const { asked, onOpenLink } = opener(true);
    const { container } = await render(
      opening(onOpenLink, <Markdown text={`![a chart](${CHART})`} />),
    );
    expect(await clickSeen(found(container, 'a.cui-blocked-image'))).toBe(true);
    expect(asked).toEqual([{ url: CHART, click: PLAIN }]);
  });

  it('on a search result’s link (`ExternalLink`) is the app’s too, drawn the same either way', async () => {
    const { asked, onOpenLink } = opener(true);
    const without = await render(<ExternalLink href={RUN}>The run</ExternalLink>);
    const { container } = await render(
      opening(onOpenLink, <ExternalLink href={RUN}>The run</ExternalLink>),
    );
    const link = found(container, 'a.cui-link');
    expect(link.outerHTML).toBe(found(without.container, 'a.cui-link').outerHTML);
    expect(await clickSeen(link)).toBe(true);
    expect(asked).toEqual([{ url: RUN, click: PLAIN }]);
    expect(await clickSeen(found(without.container, 'a.cui-link'))).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it('is carried to the rows by the timeline', async () => {
    const { asked, onOpenLink } = opener(true);
    const { container } = await render(
      <ConversationTimeline
        projection={projectionOf([ITEM_FIXTURES.assistant_message])}
        onOpenLink={onOpenLink}
      />,
    );
    await expect.poll(() => container.querySelector('a.cui-link')).not.toBeNull();
    expect(await clickSeen(found(container, 'a.cui-link'))).toBe(true);
    expect(asked).toEqual([{ url: RUN, click: PLAIN }]);
  });
});
