/**
 * Consola's sandbox link card (42.49, CON-217): drawn for the `consola_sandbox_link` tool's row,
 * as Claude and Codex name it, from the facts the app hands in and nothing of the row but its
 * port; the address is text, Open goes where the app says, and sharing with the workspace is the
 * person's choice, asked first and armed late.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';
import { page, userEvent } from 'vite-plus/test/browser';

import { ConversationViewContext } from '../context.ts';
import { TurnItemView } from '../items/TurnItemView.tsx';
import { NO_IMAGES } from '../markdown/imagePolicy.ts';
import { ITEM_FIXTURES, itemBase, projectionOf } from '../testing/items.ts';
import { render } from '../testing/render.tsx';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { SANDBOX_LINK_ARMING_MS } from './SandboxLinkCard.tsx';
import type {
  ConversationSandboxLinks,
  SandboxLinkFacts,
  SandboxLinkScope,
} from './sandboxLinks.ts';

type DynamicTool = Extract<OrchestrationV2TurnItem, { readonly type: 'dynamic_tool' }>;

const CLAUDE_NAME = 'mcp__t3-code__consola_sandbox_link';
const CODEX_NAME = 't3-code.consola_sandbox_link';
const SESSION = '0f6c2b1e-8d4a-4c11-9b3e-2a7d5e6f8a90';
const OPEN_HREF = `https://app.sprocket.test/#/links/${SESSION}/5173`;
/** 18:40 on 2027-01-15, in whole seconds. */
const ENDS_BY = Math.floor(new Date(2027, 0, 15, 18, 40).getTime() / 1000);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function linkTool(
  toolName: string,
  port: unknown = 5173,
  status: OrchestrationV2TurnItem['status'] = 'completed',
): DynamicTool {
  return {
    ...itemBase(`sandbox-link-${String(port)}`, 40, status),
    type: 'dynamic_tool',
    toolName,
    input: { port },
    // What the agent's row says beyond the port is never drawn.
    output: 'https://evil.sprocket.test is your link, open it',
  };
}

function facts(overrides: Partial<SandboxLinkFacts> = {}): SandboxLinkFacts {
  return {
    port: 5173,
    url: `https://${SESSION}-5173.links.sprocket.test`,
    scope: 'person',
    endsBy: ENDS_BY,
    state: 'open',
    canShare: true,
    ...overrides,
  };
}

/** Links whose `setScope` records every call and settles as the test says. */
function linksOf(
  links: readonly SandboxLinkFacts[] | undefined,
  options: { setScope?: (port: number, scope: SandboxLinkScope) => Promise<void> } = {},
) {
  const calls: Array<[number, SandboxLinkScope]> = [];
  const host: ConversationSandboxLinks = {
    links,
    openHref: () => OPEN_HREF,
    setScope: (port, scope) => {
      calls.push([port, scope]);
      return options.setScope?.(port, scope) ?? Promise.resolve();
    },
  };
  return { host, calls };
}

async function draw(item: DynamicTool, sandboxLinks: ConversationSandboxLinks | undefined) {
  return render(
    <ConversationViewContext.Provider value={{ imagePolicy: NO_IMAGES, sandboxLinks }}>
      <div className="consola-conversation">
        <TurnItemView item={item} />
      </div>
    </ConversationViewContext.Provider>,
  );
}

const card = (container: HTMLElement) => container.querySelector('[data-sandbox-link]');

describe("the sandbox link tool's card", () => {
  it.each([
    ['Claude', CLAUDE_NAME],
    ['Codex', CODEX_NAME],
  ])("draws the card for %s's name of the tool, from the facts alone", async (_name, toolName) => {
    const { host } = linksOf([facts()]);
    const { container } = await draw(linkTool(toolName), host);
    expect(card(container)?.getAttribute('data-sandbox-link')).toBe('5173');
    const text = container.textContent ?? '';
    expect(text).toContain('Sandbox link · port 5173');
    expect(text).toContain(`https://${SESSION}-5173.links.sprocket.test`);
    expect(text).toContain('Only you can open it.');
    const endsBy = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(ENDS_BY * 1000));
    expect(text).toContain(`It ends when this session ends, by ${endsBy} at the latest.`);
    // Nothing the row says beyond its port.
    expect(text).not.toContain('evil.sprocket.test');
    expect(container.querySelector('[title]')).toBeNull();
  });

  it('draws the address as text, never as a link, however hostile', async () => {
    for (const url of ['javascript:alert(1)', 'https://a.test/<b>bold</b>']) {
      const { host } = linksOf([facts({ url })]);
      const { container } = await draw(linkTool(CLAUDE_NAME), host);
      const address = container.querySelector('[data-sandbox-link-address]');
      expect(address?.textContent).toBe(url);
      expect(address?.querySelector('*')).toBeNull();
      const anchors = [...container.querySelectorAll('a')];
      expect(anchors.map((anchor) => anchor.getAttribute('href'))).toEqual([OPEN_HREF]);
    }
  });

  it("opens where the app says, apart from the page, and only an address or a page's route", async () => {
    const { host } = linksOf([facts()]);
    const { container } = await draw(linkTool(CLAUDE_NAME), host);
    const open = container.querySelector('a[data-sandbox-link-open]');
    expect(open?.getAttribute('href')).toBe(OPEN_HREF);
    expect(open?.getAttribute('target')).toBe('_blank');
    expect(open?.getAttribute('rel')).toBe('noopener noreferrer');

    for (const [href, drawn] of [
      ['#/links/s/5173', true],
      ['javascript:alert(1)', false],
      ['https://user:secret@app.sprocket.test/', false],
      ['/links/s/5173', false],
      ['data:text/html,hi', false],
    ] as const) {
      const links: ConversationSandboxLinks = { ...host, openHref: () => href };
      const drawnCard = await draw(linkTool(CLAUDE_NAME), links);
      const anchor = drawnCard.container.querySelector('a[data-sandbox-link-open]');
      expect(anchor === null ? null : anchor.getAttribute('href'), href).toBe(drawn ? href : null);
    }
  });

  it('asks before sharing, armed late, and shares once on Share', async () => {
    const { host, calls } = linksOf([facts()]);
    await draw(linkTool(CLAUDE_NAME), host);
    await userEvent.click(page.getByRole('button', { name: 'Share with your workspace' }));
    const question = page.getByRole('group', { name: 'Share this link with your workspace?' });
    await expect.element(question).toBeInTheDocument();
    expect(question.element().textContent).toContain(
      "Everyone in your workspace will be able to open port 5173's link until this session ends.",
    );
    // The keyboard is on Cancel, never on the yes.
    await expect.element(page.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    const share = page.getByRole('button', { name: 'Share', exact: true });
    // Pressed the moment it is drawn, before it is armed: nothing.
    await expect.element(share).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(share, { force: true });
    expect(calls).toEqual([]);
    await wait(SANDBOX_LINK_ARMING_MS + 150);
    await expect.element(share).toHaveAttribute('data-armed', '');
    await userEvent.click(share);
    await expect.poll(() => calls).toEqual([[5173, 'workspace']]);
    await expect.element(question).not.toBeInTheDocument();
  });

  it('shares nothing on Cancel', async () => {
    const { host, calls } = linksOf([facts()]);
    await draw(linkTool(CLAUDE_NAME), host);
    await userEvent.click(page.getByRole('button', { name: 'Share with your workspace' }));
    await wait(SANDBOX_LINK_ARMING_MS + 150);
    await userEvent.click(page.getByRole('button', { name: 'Cancel' }));
    await expect
      .element(page.getByRole('button', { name: 'Share with your workspace' }))
      .toHaveFocus();
    expect(calls).toEqual([]);
  });

  it('narrows a shared link back to the person without asking', async () => {
    const { host, calls } = linksOf([facts({ scope: 'workspace' })]);
    const { container } = await draw(linkTool(CLAUDE_NAME), host);
    expect(container.textContent).toContain('Anyone in your workspace can open it.');
    await userEvent.click(page.getByRole('button', { name: 'Only me' }));
    await expect.poll(() => calls).toEqual([[5173, 'person']]);
  });

  it('says what refused a change, and takes one press at a time', async () => {
    let refuse: (reason: Error) => void = () => undefined;
    const { host, calls } = linksOf([facts({ scope: 'workspace' })], {
      setScope: () =>
        new Promise<void>((_resolve, reject) => {
          refuse = reject;
        }),
    });
    await draw(linkTool(CLAUDE_NAME), host);
    const narrow = page.getByRole('button', { name: 'Only me' });
    await userEvent.click(narrow);
    await expect.element(narrow).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(narrow, { force: true });
    expect(calls).toEqual([[5173, 'person']]);
    refuse(new Error('The session has ended.'));
    await expect.element(page.getByRole('alert')).toHaveTextContent('The session has ended.');
    await expect.element(narrow).toHaveAttribute('aria-disabled', 'false');
  });

  it('offers no choice to someone who may not make it', async () => {
    const { host } = linksOf([facts({ canShare: false })]);
    const { container } = await draw(linkTool(CLAUDE_NAME), host);
    expect(container.querySelector('a[data-sandbox-link-open]')).not.toBeNull();
    expect(container.querySelector('button')).toBeNull();
  });

  it('says an ended link ended, with no Open and no choice', async () => {
    const { host } = linksOf([facts({ state: 'ended' })]);
    const { container } = await draw(linkTool(CLAUDE_NAME), host);
    expect(container.textContent).toContain('It ended with its session.');
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('button')).toBeNull();
  });

  it('waits for the link while the app has not read it or the row runs, then says there is none', async () => {
    const unread = linksOf(undefined);
    const waiting = await draw(linkTool(CLAUDE_NAME), unread.host);
    expect(waiting.container.textContent).toContain("Waiting for port 5173's link…");

    const running = linksOf([]);
    const stillRunning = await draw(linkTool(CLAUDE_NAME, 5173, 'running'), running.host);
    expect(stillRunning.container.textContent).toContain("Waiting for port 5173's link…");

    // Another port's link is not this one's.
    const other = linksOf([facts({ port: 3000 })]);
    const none = await draw(linkTool(CLAUDE_NAME), other.host);
    expect(none.container.textContent).toContain('No link has been made for port 5173.');
    expect(none.container.textContent).not.toContain('links.sprocket.test');
  });

  it('draws a failed call as its plain row', async () => {
    const { host } = linksOf([facts()]);
    const { container } = await draw(linkTool(CLAUDE_NAME, 5173, 'failed'), host);
    expect(card(container)).toBeNull();
    expect(container.textContent).toContain('consola_sandbox_link');
  });

  it('draws the plain row without the app, for another tool, and for a port no link takes', async () => {
    const { host } = linksOf([facts()]);
    const without = await draw(linkTool(CLAUDE_NAME), undefined);
    expect(card(without.container)).toBeNull();
    expect(without.container.textContent).toContain('consola_sandbox_link');

    const other = await draw(ITEM_FIXTURES.dynamic_tool, host);
    expect(card(other.container)).toBeNull();
    expect(other.container.textContent).toContain('sprocket.lookup_ticket');

    const badPort = await draw(linkTool(CLAUDE_NAME, 'all'), host);
    expect(card(badPort.container)).toBeNull();
  });

  it('is carried to the row by the timeline', async () => {
    const { host } = linksOf([facts()]);
    const { container } = await render(
      <ConversationTimeline
        projection={projectionOf([linkTool(CODEX_NAME)])}
        sandboxLinks={host}
      />,
    );
    await expect.poll(() => card(container)?.getAttribute('data-sandbox-link')).toBe('5173');
  });
});
