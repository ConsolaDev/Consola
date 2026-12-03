/**
 * Markdown as an item draws it, in a real page: hostile HTML draws harmless, what GitHub's
 * allowlist keeps draws, links say where they go, and an image on an origin the app did not
 * allow is never fetched, from Markdown, raw `<img>`, `<picture>` or a `srcset`. The page's
 * requests are Playwright's (`watchRequests`), so a refused image is seen not to be asked for at
 * all, and an allowed one is seen to load from the tests' image server.
 */
import { act } from 'react';
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { server, userEvent } from 'vite-plus/test/browser';

import { ConversationViewContext } from '../context.ts';
import { ALLOWED_HTML, HOSTILE_MARKDOWN } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import { makeImagePolicy } from './imagePolicy.ts';
import { Markdown } from './Markdown.tsx';

type Commands = {
  imageServerPort(): Promise<number>;
  imageServerRequests(): Promise<string[]>;
  watchRequests(): Promise<void>;
  pageRequests(): Promise<string[]>;
};
const commands = server.commands as unknown as Commands;

declare global {
  var __conversationUiPwned: string | undefined;
}

let port = 0;
beforeAll(async () => {
  port = await commands.imageServerPort();
  await commands.watchRequests();
});

/** Waits until every image under `container` has loaded or failed. */
async function imagesSettled(container: HTMLElement): Promise<void> {
  await expect
    .poll(() => [...container.querySelectorAll('img')].every((image) => image.complete), {
      timeout: 10_000,
    })
    .toBe(true);
}

describe('hostile HTML', () => {
  it('draws harmless: no script, handler, style, frame, form or embed survives', async () => {
    globalThis.__conversationUiPwned = undefined;
    const { container } = await render(<Markdown text={HOSTILE_MARKDOWN} />);
    await imagesSettled(container);
    await frames();
    const drawn = container.querySelector('.cui-markdown');
    expect(drawn).not.toBeNull();
    for (const selector of ['script', 'iframe', 'style', 'form', 'button', 'object', 'embed']) {
      expect(drawn?.querySelector(selector), selector).toBeNull();
    }
    // GitHub's allowlist keeps an input only as a task list's box: disabled, a checkbox.
    for (const input of (drawn?.querySelectorAll('input') ?? []) as NodeListOf<HTMLInputElement>) {
      expect([input.type, input.disabled]).toEqual(['checkbox', true]);
    }
    for (const element of drawn?.querySelectorAll('*') ?? []) {
      for (const attribute of element.getAttributeNames()) {
        expect(attribute.startsWith('on'), `${element.tagName} ${attribute}`).toBe(false);
        expect(attribute, element.tagName).not.toBe('style');
      }
    }
    for (const link of drawn?.querySelectorAll('a') ?? []) {
      expect(link.getAttribute('href') ?? '').not.toMatch(/^javascript:/i);
    }
    // The paragraph's text is drawn, without its position or colour.
    expect(drawn?.textContent).toContain('styled');
    expect(drawn?.textContent).not.toContain('display: none');
    expect(globalThis.__conversationUiPwned).toBeUndefined();
    // The broken image is not fetched either: nothing allowed images here.
    expect(drawn?.querySelector('img')).toBeNull();
  });
});

describe('what the allowlist keeps', () => {
  it('draws <details>, <kbd>, <sub>, <sup>, <br> and <picture>', async () => {
    const { container } = await render(<Markdown text={ALLOWED_HTML} />);
    const drawn = container.querySelector('.cui-markdown');
    expect(drawn?.querySelector('details > summary')?.textContent).toBe('Logs');
    expect(drawn?.querySelector('details')?.textContent).toContain('The whole log.');
    expect([...(drawn?.querySelectorAll('kbd') ?? [])].map((key) => key.textContent)).toEqual([
      'Ctrl',
      'C',
    ]);
    expect(drawn?.querySelector('sub')?.textContent).toBe('2');
    expect(drawn?.querySelector('sup')?.textContent).toBe('2');
    expect(drawn?.querySelector('br')).not.toBeNull();
    // The picture stays; its image, on an origin nobody allowed here, is refused inside it.
    expect(drawn?.querySelector('picture [data-blocked-image]')?.textContent).toBe(
      'Image not loaded: the logoassets.sprocket.test',
    );
  });

  it('draws GitHub-flavoured Markdown: tables, task lists, strikethrough', async () => {
    const { container } = await render(
      <Markdown text={'| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n- [ ] to do\n\n~~gone~~'} />,
    );
    const drawn = container.querySelector('.cui-markdown');
    expect(drawn?.querySelectorAll('td')).toHaveLength(2);
    const boxes = [
      ...(drawn?.querySelectorAll('input[type="checkbox"]') ?? []),
    ] as HTMLInputElement[];
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
      [true, true],
      [false, true],
    ]);
    expect(drawn?.querySelector('del')?.textContent).toBe('gone');
  });
});

describe('links', () => {
  it('open apart from the page and say where they go', async () => {
    const { container } = await render(
      <Markdown
        text={'[the run](https://ci.sprocket.test/runs/42) and https://docs.sprocket.test/a'}
      />,
    );
    const links = [...container.querySelectorAll('.cui-markdown a')] as HTMLAnchorElement[];
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.target).toBe('_blank');
      expect(link.rel.split(' ').sort()).toEqual(['noopener', 'noreferrer']);
      expect(link.title).toBe(link.href);
    }
    // A link whose text hides its address names its host; one that shows it does not repeat it.
    expect(links[0]?.querySelector('.cui-link-host')?.textContent).toBe('ci.sprocket.test');
    expect(links[1]?.querySelector('.cui-link-host')).toBeNull();
  });

  it("name the host they go to, read from the text's own address, never found in it", async () => {
    const { container } = await render(
      <Markdown text={'[https://github.com/?evil.test](https://evil.test)'} />,
    );
    expect(container.querySelector('.cui-markdown a .cui-link-host')?.textContent).toBe(
      'evil.test',
    );
  });

  it('are text when they would move the page rather than open an address', async () => {
    const hash = window.location.hash;
    const { container } = await render(
      <Markdown
        text={'[a route](#/anything), [the settings](/settings) and [a trick](https:/evil.test/x)'}
      />,
    );
    expect(container.querySelector('.cui-markdown a')).toBeNull();
    expect(
      [...container.querySelectorAll('.cui-link-dead')].map((link) => link.textContent),
    ).toEqual(['a route', 'the settings', 'a trick']);
    expect(window.location.hash).toBe(hash);
  });
});

describe('footnotes', () => {
  it('jump to the note and back inside the item, never through the address', async () => {
    const hash = window.location.hash;
    const scrolledTo: Element[] = [];
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledTo.push(this);
    };
    try {
      const { container } = await render(<Markdown text={'A claim[^1].\n\n[^1]: The note.'} />);
      // Every link to a fragment is a button, so nothing moves the page's router.
      expect(container.querySelector('a[href^="#"]')).toBeNull();
      const reference = container.querySelector<HTMLButtonElement>('sup .cui-footnote-link');
      await act(async () => reference?.click());
      const note = scrolledTo.at(-1);
      expect(note?.tagName).toBe('LI');
      expect(note?.textContent).toContain('The note.');
      expect(document.activeElement).toBe(note);

      const back = note?.querySelector<HTMLButtonElement>('.cui-footnote-link');
      await act(async () => back?.click());
      expect(scrolledTo.at(-1)).toBe(reference);
      expect(document.activeElement).toBe(reference);
      expect(window.location.hash).toBe(hash);
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView;
    }
  });
});

describe('a linked image', () => {
  it('refused, is text inside its link, never a link inside a link', async () => {
    const { container } = await render(
      <Markdown
        text={'[![the badge](https://evil.sprocket.test/badge.png)](https://ci.sprocket.test)'}
      />,
    );
    expect(container.querySelector('a a')).toBeNull();
    const refused = container.querySelector('a.cui-link > span[data-blocked-image]');
    expect(refused?.textContent).toBe('Image not loaded: the badgeevil.sprocket.test');
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('images', () => {
  it('load only from an allowed origin, and the rest are never fetched', async () => {
    const allowed = `http://127.0.0.1:${port}`;
    // The same server under another name: another origin, which nobody allowed.
    const other = `http://localhost:${port}`;
    const text = [
      `![allowed md](${allowed}/allowed/md.png)`,
      `![blocked md](${other}/blocked/md.png)`,
      `<img src="${allowed}/allowed/html.png" alt="allowed html">`,
      `<img src="${other}/blocked/html.png" alt="blocked html">`,
      `<picture><source srcset="${other}/blocked/srcset.png 1x"><img src="${allowed}/allowed/picture.png" alt="picture"></picture>`,
      `<picture><source media="(min-width: 1px)" srcset="${allowed}/allowed/source.png 1x, ${other}/blocked/source-2x.png 2x"><img src="${allowed}/allowed/source-fallback.png" alt="mixed"></picture>`,
      `<picture><source media="(min-width: 1px)" srcset="${allowed}/allowed/picture-source.png"><img src="${allowed}/allowed/picture-fallback.png" alt="picture two"></picture>`,
      `<img src="${allowed}/allowed/with-srcset.png" srcset="${other}/blocked/img-srcset.png 2x" alt="srcset">`,
      // A simple srcset of allowed images is drawn, written out again.
      `<picture><source media="(min-width: 1px)" srcset="${allowed}/allowed/simple-1x.png 1x,\n ${allowed}/allowed/simple-2x.png\t2x"><img src="${allowed}/allowed/simple-fallback.png" alt="simple"></picture>`,
      // A parenthesis read with a depth count would hide the refused image here; HTML's ")"
      // closes every "(", so the browser reads that image as a candidate of its own. (The
      // allowlist drops an <img>'s srcset already; the policy checks it all the same.)
      `<img src="${allowed}/allowed/crafted.png" srcset="${allowed}/allowed/crafted-a.png ((x), ${other}/blocked/crafted-img.png, ${allowed}/allowed/crafted-b.png 2x)" alt="crafted">`,
      `<picture><source srcset="${allowed}/allowed/crafted-c.png ((x), ${other}/blocked/crafted-source.png, ${allowed}/allowed/crafted-d.png 2x)"><img src="${allowed}/allowed/crafted-fallback.png" alt="crafted picture"></picture>`,
      '![data](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=)',
      `![relative](/blocked/relative.png)`,
      // Parsed alone this reads as the allowed origin; the page reads it against its own.
      `![bypass](http:/127.0.0.1:${port}/blocked/bypass.png)`,
    ].join('\n\n');
    const { container } = await render(
      <ConversationViewContext.Provider value={{ imagePolicy: makeImagePolicy([allowed]) }}>
        <Markdown text={text} />
      </ConversationViewContext.Provider>,
    );
    await imagesSettled(container);
    await expect
      .poll(
        async () =>
          (await commands.imageServerRequests()).filter((line) => line.includes('/allowed/'))
            .length,
        {
          timeout: 10_000,
        },
      )
      .toBeGreaterThanOrEqual(5);
    // Give a late request time to show.
    await new Promise((resolve) => setTimeout(resolve, 300));

    const drawnSources = [...container.querySelectorAll('img')].map(
      (image) => image.currentSrc || image.src,
    );
    expect(
      drawnSources.every((src) => src.startsWith(`${allowed}/allowed/`)),
      drawnSources.join('\n'),
    ).toBe(true);
    expect(container.querySelector('img[srcset]')).toBeNull();
    // An image whose srcset is refused still draws from its own src.
    expect(drawnSources).toContain(`${allowed}/allowed/crafted.png`);
    // The pictures whose source is allowed draw that source, as the browser chooses it.
    expect(drawnSources).toContain(`${allowed}/allowed/picture-source.png`);
    expect(drawnSources.some((src) => /\/allowed\/simple-[12]x\.png$/.test(src))).toBe(true);
    // A source naming one refused image among allowed ones goes whole, as does one that is not
    // a simple list; one that is is kept in the form the policy read.
    expect(container.querySelectorAll('picture')).toHaveLength(5);
    expect(
      [...container.querySelectorAll('source')].map((source) => source.getAttribute('srcset')),
    ).toEqual([
      `${allowed}/allowed/picture-source.png`,
      `${allowed}/allowed/simple-1x.png 1x, ${allowed}/allowed/simple-2x.png 2x`,
    ]);

    const requested = await commands.pageRequests();
    expect(requested.filter((url) => url.includes('/blocked/'))).toEqual([]);
    expect(
      (await commands.imageServerRequests()).filter((line) => line.includes('/blocked/')),
    ).toEqual([]);

    const refused = [...container.querySelectorAll('[data-blocked-image]')].map(
      (element) => element.textContent,
    );
    expect(refused).toEqual([
      `Image not loaded: blocked mdlocalhost:${port}`,
      `Image not loaded: blocked htmllocalhost:${port}`,
      'Image not loaded: data',
      'Image not loaded: relative',
      'Image not loaded: bypass',
    ]);
    for (const link of container.querySelectorAll<HTMLAnchorElement>('a[data-blocked-image]')) {
      expect(link.rel.split(' ').sort()).toEqual(['noopener', 'noreferrer']);
    }
  });

  it('load from nowhere by default', async () => {
    const before = (await commands.pageRequests()).length;
    const { container } = await render(
      <Markdown
        text={`![a](http://127.0.0.1:${port}/blocked/default.png) <img src="http://127.0.0.1:${port}/blocked/default-html.png">`}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('[data-blocked-image]')).toHaveLength(2);
    const requested = (await commands.pageRequests()).slice(before);
    expect(requested.filter((url) => url.includes('/blocked/'))).toEqual([]);
  });
});

describe('a picture on the conversation’s own computer', () => {
  const PNG = Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    ),
    (char) => char.charCodeAt(0),
  );
  const draw = (text: string, loadLocalImage?: (path: string) => Promise<Blob | undefined>) =>
    render(
      <ConversationViewContext.Provider
        value={{ imagePolicy: makeImagePolicy([]), loadLocalImage }}
      >
        <div className="consola-conversation">
          <Markdown text={text} />
        </div>
      </ConversationViewContext.Provider>,
    );

  it('is drawn from the bytes the app reads, and its path is never loaded', async () => {
    const asked: string[] = [];
    const { container } = await draw(
      '![the shot](</tmp/local only/shot.png>)\n\n<img src="/tmp/raw.png" srcset="/tmp/set.png 2x">',
      async (path) => {
        asked.push(path);
        return new Blob([PNG], { type: 'image/png' });
      },
    );
    await expect.poll(() => container.querySelectorAll('img').length).toBe(2);
    await imagesSettled(container);
    expect(asked).toEqual(['/tmp/local only/shot.png', '/tmp/raw.png']);
    for (const image of container.querySelectorAll('img')) {
      expect(image.getAttribute('src')).toMatch(/^blob:/);
      expect(image.getAttribute('srcset')).toBeNull();
      expect(image.naturalWidth).toBe(1);
    }
    expect(container.querySelector('img')?.alt).toBe('the shot');
    const requests = await commands.pageRequests();
    expect(requests.filter((url) => /local%20only|\/tmp\/(raw|set)/.test(url))).toEqual([]);
  });

  it('opens in the lightbox when pressed, and gives the keyboard back', async () => {
    const { container } = await draw(
      '![the shot](/tmp/a.png) and ![](/tmp/b.png)',
      async () => new Blob([PNG], { type: 'image/png' }),
    );
    const button = (name: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
    await expect.poll(() => button('Preview the shot')).not.toBeNull();
    await expect.poll(() => button('Preview b.png')).not.toBeNull();
    await act(async () => button('Preview the shot')?.click());
    const large = () => document.querySelector<HTMLImageElement>('.cui-lightbox-image');
    await expect.poll(() => large()?.src ?? '').toMatch(/^blob:/);
    expect(document.querySelector('.cui-lightbox-caption')?.textContent).toBe('the shot');
    await userEvent.keyboard('{Escape}');
    await expect.poll(large).toBeNull();
    await expect.poll(() => document.activeElement).toBe(button('Preview the shot'));
  });

  it('inside a link is the picture alone: a press is the link’s', async () => {
    const { container } = await draw(
      '[![the shot](/tmp/a.png)](https://ci.sprocket.test)',
      async () => new Blob([PNG], { type: 'image/png' }),
    );
    await expect.poll(() => container.querySelector('a.cui-link > img')).not.toBeNull();
    expect(container.querySelector('button')).toBeNull();
  });

  it('is drawn at its own size, no taller than a limit, its shape kept', async () => {
    const pictureOf = async (width: number, height: number) => {
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext('2d')?.fillRect(0, 0, width, height);
      return canvas.convertToBlob({ type: 'image/png' });
    };
    const pictures: Record<string, Blob> = {
      '/tmp/small.png': await pictureOf(40, 20),
      '/tmp/tall.png': await pictureOf(200, 1600),
      '/tmp/wide.png': await pictureOf(4000, 1000),
    };
    const { container } = await draw(
      '![small](/tmp/small.png)\n\n![tall](/tmp/tall.png)\n\n![wide](/tmp/wide.png)',
      async (path) => pictures[path],
    );
    await expect.poll(() => container.querySelectorAll('img').length).toBe(3);
    await imagesSettled(container);
    const boxes = [...container.querySelectorAll('img')].map((image) => {
      const { width, height } = image.getBoundingClientRect();
      return [Math.round(width), Math.round(height)];
    });
    expect(boxes.slice(0, 2)).toEqual([
      [40, 20],
      [60, 480],
    ]);
    const [width = 0, height = 0] = boxes[2] ?? [];
    const room = container.querySelector('.cui-markdown')?.getBoundingClientRect().width ?? 0;
    expect(width).toBeLessThanOrEqual(Math.ceil(room));
    expect(width / height).toBeCloseTo(4, 1);
  });

  it('is refused in words when the app reads none, a broken one, fails, or reads no files', async () => {
    const text = '![the shot](/tmp/gone.png)';
    const broken = async () => new Blob([PNG.slice(0, 20)], { type: 'image/png' });
    for (const load of [
      async () => undefined,
      broken,
      () => Promise.reject(new Error('no')),
      undefined,
    ]) {
      const { container } = await draw(text, load);
      await expect
        .poll(() => container.querySelector('[data-blocked-image]')?.textContent)
        .toBe('Image not loaded: the shot');
      expect(container.querySelector('img')).toBeNull();
    }
  });

  it('is never asked for by an address that is not an absolute path', async () => {
    const asked: string[] = [];
    const { container } = await draw(
      '![a](//evil.sprocket.test/a.png) ![b](shot.png) ![c](/%2Fevil/b.png) ![d](https:/evil/c.png)',
      async (path) => {
        asked.push(path);
        return undefined;
      },
    );
    await frames();
    expect(container.querySelectorAll('[data-blocked-image]')).toHaveLength(4);
    expect(asked).toEqual([]);
  });
});
