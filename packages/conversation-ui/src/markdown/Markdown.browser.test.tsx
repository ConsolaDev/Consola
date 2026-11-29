/**
 * Markdown as an item draws it, in a real page: hostile HTML draws harmless, what GitHub's
 * allowlist keeps draws, links say where they go, and an image on an origin the app did not
 * allow is never fetched, from Markdown, raw `<img>`, `<picture>` or a `srcset`. The page's
 * requests are Playwright's (`watchRequests`), so a refused image is seen not to be asked for at
 * all, and an allowed one is seen to load from the tests' image server.
 */
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { server } from 'vite-plus/test/browser';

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
      '![data](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=)',
      `![relative](/blocked/relative.png)`,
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
    // The picture whose source is allowed draws that source, as the browser chooses it.
    expect(drawnSources).toContain(`${allowed}/allowed/picture-source.png`);
    // A source naming one refused image among allowed ones goes whole.
    expect(container.querySelectorAll('picture')).toHaveLength(3);
    expect(container.querySelectorAll('source')).toHaveLength(1);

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
