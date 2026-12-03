/**
 * Attachments drawn as t3's chat draws them, in a real page: an image in the composer's draft is a
 * thumbnail with no name or size drawn, named for a screen reader by its buttons ("Preview
 * <name>", "Remove <name>") and its alt text, and any other file a tile with its name and size;
 * × removes one. Pressing a thumbnail opens the lightbox over the row's images, with a caption
 * naming the image and its place; the arrows and ← and → move between them, Escape and Close
 * close it and give the keyboard back to the thumbnail, and the keys it answers reach no further.
 * A sent message's images do the same, with no ×; a preview the policy refuses is never drawn or
 * requested. The lightbox sits on the app's overlay layer, and both appearances read.
 */
import type { ChatAttachment, OrchestrationV2TurnItem } from '@consola/conversation';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test';
import { server, userEvent } from 'vite-plus/test/browser';

import { composerAttachmentOf } from '../composer/attachments.tsx';
import { ConversationComposer } from '../composer/ConversationComposer.tsx';
import { EMPTY_DRAFT } from '../composer/draft.ts';
import type { ComposerDraft, DraftUpdate } from '../composer/draft.ts';
import { recordingRunner, threadWith } from '../testing/composer.ts';
import { FIXTURE_THREAD, projectionOf, userMessage } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { LIGHTBOX_TITLE } from './Lightbox.tsx';

type Commands = {
  imageServerPort(): Promise<number>;
  watchRequests(): Promise<void>;
  pageRequests(): Promise<string[]>;
};
const commands = server.commands as unknown as Commands;

let port = 0;
beforeAll(async () => {
  port = await commands.imageServerPort();
  await commands.watchRequests();
});

/** A one-pixel PNG. */
const PIXEL_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PIXEL_URL = `data:image/png;base64,${PIXEL_BASE64}`;
const pngFile = (name: string) =>
  new File([Uint8Array.from(atob(PIXEL_BASE64), (char) => char.charCodeAt(0))], name, {
    type: 'image/png',
  });

/** The composer over a draft the test holds, of `files` attached. */
function DraftedComposer({ files }: { readonly files: readonly File[] }) {
  const [draft, setDraft] = useState<ComposerDraft>(() => ({
    ...EMPTY_DRAFT,
    attachments: files.map(composerAttachmentOf),
  }));
  return (
    <ConversationComposer
      allowAttachments
      draft={draft}
      onDraftChange={(update: DraftUpdate) => setDraft(update)}
      projection={threadWith([])}
      runCommand={recordingRunner().run}
      threadId={FIXTURE_THREAD}
    />
  );
}

const named = (page: ParentNode, name: string) =>
  page.querySelector<HTMLElement>(`[aria-label="${name}"]`);

const pressNamed = async (page: ParentNode, name: string) => {
  const button = named(page, name);
  if (button === null) throw new Error(`No "${name}"`);
  await userEvent.click(button);
};

/** The lightbox open on the page (Radix draws it in a portal, outside the container). */
const lightbox = () => document.querySelector<HTMLElement>('.cui-lightbox');
const caption = () => document.querySelector('.cui-lightbox-caption')?.textContent;
const activeLabel = () => document.activeElement?.getAttribute('aria-label');

/** Keys that reach the page's window, as an app's own shortcuts would hear them. */
const heard: string[] = [];
const hear = (event: KeyboardEvent) => heard.push(event.key);
afterEach(() => {
  window.removeEventListener('keydown', hear);
  heard.length = 0;
  document.documentElement.style.removeProperty('--cui-overlay-layer');
});

describe("the composer's attachments", () => {
  it('draws an image as a thumbnail with no text, named by its buttons, and a file as a tile', async () => {
    const { container } = await render(
      <DraftedComposer
        files={[
          pngFile('catalog-portal.png'),
          new File(['ok'], 'build.log', { type: 'text/plain' }),
        ]}
      />,
    );
    const [image, file] = container.querySelectorAll<HTMLElement>('.cui-attachment');
    expect(image?.dataset.attachment).toBe('image');
    // Nothing of the image's name or size is drawn: its buttons and its alt text carry the name.
    expect(image?.textContent).toBe('');
    expect(named(container, 'Preview catalog-portal.png')?.tagName).toBe('BUTTON');
    expect(named(container, 'Remove catalog-portal.png')?.tagName).toBe('BUTTON');
    const thumbnail = image?.querySelector('img');
    expect(thumbnail?.alt).toBe('catalog-portal.png');
    expect(thumbnail?.src.startsWith('blob:')).toBe(true);
    // Any other file is a tile with its name and size, and its own ×.
    expect(file?.dataset.attachment).toBe('file');
    expect(file?.textContent).toBe('build.log2 bytes');
    expect(named(container, 'Remove build.log')?.tagName).toBe('BUTTON');
  });

  it('removes one with its ×, and gives the keyboard to the message box', async () => {
    const { container } = await render(
      <DraftedComposer files={[pngFile('a.png'), pngFile('b.png')]} />,
    );
    await pressNamed(container, 'Remove a.png');
    await expect
      .poll(() => [...container.querySelectorAll('.cui-attachment-thumbnail')].length)
      .toBe(1);
    expect(named(container, 'Preview b.png')).not.toBeNull();
    expect(document.activeElement).toBe(container.querySelector('textarea'));
  });

  it("opens the lightbox from a thumbnail's magnifier, with the image and its caption", async () => {
    const { container } = await render(
      <DraftedComposer files={[pngFile('a.png'), pngFile('Screenshot 2026-11-30.png')]} />,
    );
    // The magnifier is drawn in the thumbnail, hidden until the pointer or the keyboard is on it.
    const zoom = container.querySelector('.cui-attachment-zoom') as HTMLElement;
    expect(zoom.getAttribute('aria-hidden')).toBe('true');
    expect(getComputedStyle(zoom).opacity).toBe('0');
    await userEvent.hover(named(container, 'Preview a.png') as HTMLElement);
    await expect.poll(() => getComputedStyle(zoom).opacity).toBe('1');

    await pressNamed(container, 'Preview Screenshot 2026-11-30.png');
    await expect.poll(() => lightbox()).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(LIGHTBOX_TITLE);
    expect(caption()).toBe('Screenshot 2026-11-30.png (2/2)');
    const shown = lightbox()?.querySelector<HTMLImageElement>('.cui-lightbox-image');
    expect(shown?.alt).toBe('Screenshot 2026-11-30.png');
    expect(shown?.src.startsWith('blob:')).toBe(true);
    // The keyboard is held inside, on Close first.
    expect(activeLabel()).toBe('Close image preview');
  });

  it('moves between the images with the arrows and with ← and →, which reach no further', async () => {
    window.addEventListener('keydown', hear);
    const { container } = await render(
      <DraftedComposer files={[pngFile('a.png'), pngFile('b.png'), pngFile('c.png')]} />,
    );
    await pressNamed(container, 'Preview a.png');
    await expect.poll(caption).toBe('a.png (1/3)');
    await pressNamed(document, 'Next image');
    expect(caption()).toBe('b.png (2/3)');
    await pressNamed(document, 'Previous image');
    await pressNamed(document, 'Previous image');
    // From the first, ‹ goes round to the last.
    expect(caption()).toBe('c.png (3/3)');
    await userEvent.keyboard('{ArrowRight}');
    expect(caption()).toBe('a.png (1/3)');
    await userEvent.keyboard('{ArrowLeft}');
    expect(caption()).toBe('c.png (3/3)');
    expect(lightbox()?.querySelector<HTMLImageElement>('.cui-lightbox-image')?.alt).toBe('c.png');
    expect(heard).toEqual([]);
  });

  it('closes on Escape, which goes no further, and gives the keyboard to the image it showed', async () => {
    window.addEventListener('keydown', hear);
    const { container } = await render(
      <DraftedComposer files={[pngFile('a.png'), pngFile('b.png')]} />,
    );
    await pressNamed(container, 'Preview a.png');
    await expect.poll(lightbox).not.toBeNull();
    await userEvent.keyboard('{ArrowRight}');
    await userEvent.keyboard('{Escape}');
    await expect.poll(lightbox).toBeNull();
    await expect.poll(activeLabel).toBe('Preview b.png');
    expect(heard).toEqual([]);

    // Close does the same, and one image alone has no arrows and no place in its caption.
    await pressNamed(container, 'Preview b.png');
    await expect.poll(caption).toBe('b.png (2/2)');
    await pressNamed(document, 'Close image preview');
    await expect.poll(lightbox).toBeNull();
    await expect.poll(activeLabel).toBe('Preview b.png');
  });

  it('shows one image alone with no arrows, and closes on a press of the scrim', async () => {
    const { container } = await render(<DraftedComposer files={[pngFile('only.png')]} />);
    await pressNamed(container, 'Preview only.png');
    await expect.poll(caption).toBe('only.png');
    expect(named(document, 'Next image')).toBeNull();
    expect(named(document, 'Previous image')).toBeNull();
    // A press on the image keeps it open; one on the scrim around it closes it.
    await userEvent.click(lightbox()?.querySelector('.cui-lightbox-image') as HTMLElement);
    expect(lightbox()).not.toBeNull();
    await userEvent.click(lightbox()?.querySelector('.cui-lightbox-stage') as HTMLElement, {
      position: { x: 4, y: 4 },
    });
    await expect.poll(lightbox).toBeNull();
  });

  it("draws on the app's overlay layer, above what the app layers itself", async () => {
    const { container } = await render(<DraftedComposer files={[pngFile('a.png')]} />);
    await pressNamed(container, 'Preview a.png');
    await expect.poll(lightbox).not.toBeNull();
    const layer = document.querySelector('.cui-overlay-layer') as HTMLElement;
    expect(layer.parentElement).toBe(document.body);
    expect(layer.contains(lightbox())).toBe(true);
    expect(getComputedStyle(layer).zIndex).toBe('1000');
    // The desktop puts it on its dialogs' layer, above its in-app browser's pages.
    document.documentElement.style.setProperty('--cui-overlay-layer', '300');
    expect(getComputedStyle(layer).zIndex).toBe('300');
    await userEvent.keyboard('{Escape}');
    await expect.poll(() => document.querySelector('.cui-overlay-layer')).toBeNull();
  });
});

/** A message of the person's with two images and a file. */
const SENT: OrchestrationV2TurnItem = {
  ...userMessage('sent-images', 1, 'Why does the search page look like this?'),
  attachments: [
    { type: 'image', id: 'image-1', name: 'search.png', mimeType: 'image/png', sizeBytes: 2048 },
    { type: 'image', id: 'image-2', name: 'filters.png', mimeType: 'image/png', sizeBytes: 4096 },
    { type: 'file', id: 'file-1', name: 'trace.log', mimeType: 'text/plain', sizeBytes: 512 },
  ],
};

const timeline = (preview: (attachment: ChatAttachment) => string | undefined) => (
  <ConversationTimeline attachmentPreviewUrl={preview} projection={projectionOf([SENT])} />
);

describe("a sent message's attachments", () => {
  it("draws its images as thumbnails with no ×, which open the lightbox over the message's images", async () => {
    const { container } = await render(timeline(() => PIXEL_URL));
    await frames();
    const message = container.querySelector('.cui-user-message') as HTMLElement;
    const thumbnails = [...message.querySelectorAll('.cui-attachment-thumbnail')];
    expect(thumbnails.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Preview search.png',
      'Preview filters.png',
    ]);
    expect(message.querySelector('.cui-attachment-remove')).toBeNull();
    expect(message.querySelector('[data-attachment="file"]')?.textContent).toBe('trace.log512 B');

    await pressNamed(message, 'Preview filters.png');
    await expect.poll(caption).toBe('filters.png (2/2)');
    expect(lightbox()?.querySelector<HTMLImageElement>('.cui-lightbox-image')?.src).toBe(PIXEL_URL);
    await userEvent.keyboard('{ArrowRight}');
    expect(caption()).toBe('search.png (1/2)');
    await userEvent.keyboard('{Escape}');
    await expect.poll(activeLabel).toBe('Preview search.png');
  });

  it('never draws or requests a preview the policy refuses: the image is a tile with its name', async () => {
    const refused = `http://localhost:${port}/refused-preview/search.png`;
    const svg = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
    const { container } = await render(
      timeline((attachment) => (attachment.id === 'image-1' ? refused : svg)),
    );
    await frames();
    const message = container.querySelector('.cui-user-message') as HTMLElement;
    expect(message.querySelector('img')).toBeNull();
    expect(message.querySelector('.cui-attachment-thumbnail')).toBeNull();
    expect(
      [...message.querySelectorAll('.cui-attachment-name')].map((name) => name.textContent),
    ).toEqual(['search.png', 'filters.png', 'trace.log']);
    expect(
      (await commands.pageRequests()).filter((url) => url.includes('refused-preview')),
    ).toEqual([]);
  });
});

describe("a sent message's images, loaded by the app", () => {
  const loadedTimeline = (load: (attachment: ChatAttachment) => Promise<Blob | undefined>) => (
    <ConversationTimeline loadAttachmentImage={load} projection={projectionOf([SENT])} />
  );

  it('holds a square for each image while it loads, then draws it as a thumbnail that opens the lightbox', async () => {
    const asked: string[] = [];
    const arrive = new Map<string, (image: Blob | undefined) => void>();
    const { container } = await render(
      loadedTimeline((attachment) => {
        asked.push(attachment.id);
        return new Promise((resolve) => arrive.set(attachment.id, resolve));
      }),
    );
    await frames();
    const message = container.querySelector('.cui-user-message') as HTMLElement;
    const squares = () => [...message.querySelectorAll('.cui-attachment-loading')];
    // The images alone are asked for, never the file.
    expect([...new Set(asked)]).toEqual(['image-1', 'image-2']);
    expect(squares().map((square) => square.getAttribute('aria-label'))).toEqual([
      'search.png',
      'filters.png',
    ]);
    const before = squares()[0]?.getBoundingClientRect();
    expect([before?.width, before?.height]).toEqual([64, 64]);

    arrive.get('image-1')?.(pngFile('search.png'));
    await expect.poll(() => named(message, 'Preview search.png')).not.toBeNull();
    const thumbnail = named(message, 'Preview search.png');
    expect(thumbnail?.querySelector('img')?.src).toMatch(/^blob:/);
    expect(thumbnail?.getBoundingClientRect().width).toBe(before?.width);
    expect(squares()).toHaveLength(1);

    arrive.get('image-2')?.(pngFile('filters.png'));
    await expect.poll(() => named(message, 'Preview filters.png')).not.toBeNull();
    await pressNamed(message, 'Preview filters.png');
    await expect.poll(caption).toBe('filters.png (2/2)');
    expect(lightbox()?.querySelector<HTMLImageElement>('.cui-lightbox-image')?.src).toMatch(
      /^blob:/,
    );
    await userEvent.keyboard('{Escape}');
    await expect.poll(lightbox).toBeNull();
  });

  it('draws an image that does not load as a tile with its name', async () => {
    const { container } = await render(
      loadedTimeline((attachment) =>
        attachment.id === 'image-1'
          ? Promise.resolve(undefined)
          : Promise.reject(new Error('Gone')),
      ),
    );
    const message = () => container.querySelector('.cui-user-message') as HTMLElement;
    await expect
      .poll(() =>
        [...message().querySelectorAll('.cui-attachment-name')].map((name) => name.textContent),
      )
      .toEqual(['search.png', 'filters.png', 'trace.log']);
    expect(message().querySelector('img, .cui-attachment-loading')).toBeNull();
  });

  it('never draws a loaded image that is not a plain picture', async () => {
    const { container } = await render(
      loadedTimeline(async () => new Blob(['<svg/>'], { type: 'image/svg+xml' })),
    );
    const message = () => container.querySelector('.cui-user-message') as HTMLElement;
    await expect.poll(() => message().querySelectorAll('.cui-attachment-name').length).toBe(3);
    expect(message().querySelector('img')).toBeNull();
  });
});

/** The relative luminance of a computed `rgb()`/`rgba()` colour, and its alpha. */
function colour(value: string) {
  const [r = 0, g = 0, b = 0, alpha = 1] = (value.match(/[\d.]+/g) ?? []).map(Number);
  const channel = (part: number) => {
    const c = part / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return { luminance: 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b), alpha };
}

async function drawnIn(appearance: Appearance) {
  const { container } = await render(
    <DraftedComposer files={[pngFile('a.png'), new File(['ok'], 'notes.txt')]} />,
    { appearance },
  );
  const remove = named(container, 'Remove a.png') as HTMLElement;
  const name = container.querySelector('.cui-attachment-name') as HTMLElement;
  const looks = {
    remove: colour(getComputedStyle(remove).backgroundColor),
    cross: colour(getComputedStyle(remove).color),
    name: colour(getComputedStyle(name).color),
  };
  await pressNamed(container, 'Preview a.png');
  await expect.poll(lightbox).not.toBeNull();
  const box = lightbox() as HTMLElement;
  const scrim = colour(getComputedStyle(box).backgroundColor);
  const words = colour(
    getComputedStyle(box.querySelector('.cui-lightbox-caption') as HTMLElement).color,
  );
  await userEvent.keyboard('{Escape}');
  await expect.poll(lightbox).toBeNull();
  return { ...looks, scrim, words };
}

describe('light and dark', () => {
  it('reads in both appearances: the × and the lightbox dark in both, the tile from the theme', async () => {
    for (const appearance of ['light', 'dark'] as const) {
      const looks = await drawnIn(appearance);
      expect(looks.remove.luminance, appearance).toBeLessThan(0.05);
      expect(looks.remove.alpha, appearance).toBeGreaterThan(0.6);
      expect(looks.cross.luminance, appearance).toBeGreaterThan(0.9);
      expect(looks.scrim.luminance, appearance).toBeLessThan(0.05);
      expect(looks.scrim.alpha, appearance).toBeGreaterThan(0.75);
      expect(looks.words.luminance, appearance).toBeGreaterThan(0.6);
    }
    expect((await drawnIn('light')).name.luminance).toBeLessThan(0.2);
    expect((await drawnIn('dark')).name.luminance).toBeGreaterThan(0.6);
  });
});
