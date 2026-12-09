/**
 * An MCP app drawn in its frame, against hostile apps: documents served by the tests' server of app
 * documents (`testing/appDocuments.ts`, on another origin than the page's, answered as every such
 * server answers them) and a runner standing in for the app's host, which records every command the
 * frame sends. Each app says what it could do as its context for the model (`testing/apps.ts`'
 * `report`), which the runner records. The replayed app, from a real host, is
 * `McpAppReplay.browser.test.tsx`.
 */
import { MCP_APP_FRAME_SANDBOX } from '@consola/conversation/mcpApp';
import type { McpAppCommand } from '@consola/conversation-client/state/mcp-apps';
import type { ReactNode } from 'react';
import { describe, expect, inject, it } from 'vite-plus/test';
import { page, server, userEvent } from 'vite-plus/test/browser';

import { ConversationViewContext } from '../context.ts';
import { TurnItemView } from '../items/TurnItemView.tsx';
import { NO_IMAGES } from '../markdown/imagePolicy.ts';
import { appDocument } from '../testing/apps.ts';
import { APP_HOST_KEY } from '../testing/hostSessionKey.ts';
import type { ProvidedAppHost } from '../testing/hostSessionKey.ts';
import { ITEM_FIXTURES, MCP_APP_TOOL } from '../testing/items.ts';
import { render } from '../testing/render.tsx';
import type { ConversationAppHost, McpAppCommandRunner } from './appHost.ts';
import { ASK_ARMING_MS, ASK_COOLDOWN_MS, DOCUMENT_CHECK_MS } from './McpAppFrame.tsx';

const provided = inject as unknown as <A>(key: string) => A;
const { appDocumentsOrigin } = provided<ProvidedAppHost>(APP_HOST_KEY);

type DocumentCommands = {
  /** The config's command: registers an app with the tests' server, and answers its address. */
  appDocument(document: {
    readonly html: string;
    readonly csp: object | undefined;
    readonly leaveNotice: 'off' | undefined;
  }): Promise<string>;
};
const documentCommands = server.commands as unknown as DocumentCommands;

/**
 * Where the tests' server serves `scenario`'s app, registered with it first: with `markup` at the
 * top of its body, under `csp`, and without its bootstrap's notice that it left its page when
 * `leaveNotice` is off.
 */
const served = (
  scenario: string,
  options: {
    readonly markup?: string;
    readonly csp?: object;
    readonly leaveNotice?: 'off';
  } = {},
): Promise<string> =>
  documentCommands.appDocument({
    html: appDocument(scenario, options.markup),
    csp: options.csp,
    leaveNotice: options.leaveNotice,
  });

type ToolInfo = { readonly callable: boolean; readonly readOnly: boolean };

/** What the sprocket app's server says of its tools. */
const SPROCKET_TOOLS: Readonly<Record<string, ToolInfo>> = {
  show_dashboard: { callable: true, readOnly: true },
  read_report: { callable: true, readOnly: true },
  delete_report: { callable: true, readOnly: false },
};

/** A runner standing in for the app's host: it records each command and answers it. */
function fakeHost(documentUrl: string | undefined, drawn: unknown = null, addressAfterMs = 0) {
  const commands: McpAppCommand[] = [];
  const answer = async (command: McpAppCommand): Promise<unknown> => {
    commands.push(command);
    switch (command.type) {
      case 'tool-info':
        return SPROCKET_TOOLS[command.input.name] ?? { callable: false, readOnly: false };
      case 'drawn-call':
        return { item: drawn };
      case 'call-tool':
        return { content: [{ type: 'text', text: `ran ${command.input.name}` }] };
      case 'read-resource':
        return { contents: [] };
      case 'update-model-context':
        return undefined;
      case 'send-message':
        return { sequence: 1 };
    }
  };
  const host: ConversationAppHost = {
    // An address that comes late, as main's does on the desktop, mounts the frame after the row.
    documentUrl: () =>
      addressAfterMs === 0
        ? documentUrl
        : new Promise((resolve) => setTimeout(() => resolve(documentUrl), addressAfterMs)),
    run: answer as McpAppCommandRunner,
    pageOrigin: window.location.origin,
  };
  const ran = <T extends McpAppCommand['type']>(type: T) =>
    commands.filter(
      (command): command is Extract<McpAppCommand, { readonly type: T }> => command.type === type,
    );
  /** What the app said, as `key: value` lines (`testing/apps.ts`' `report`). */
  const reports = () =>
    ran('update-model-context').flatMap((command) => reportLines(command.input));
  /** Waits for the app to say `line`. */
  const said = (line: string) => expect.poll(reports, { timeout: 30_000 }).toContain(line);
  return { host, commands, ran, reports, said };
}

const withApps = (host: ConversationAppHost, child: ReactNode) => (
  <ConversationViewContext.Provider value={{ imagePolicy: NO_IMAGES, appHost: host }}>
    {child}
  </ConversationViewContext.Provider>
);

/** The lines an app's context carries. */
const reportLines = (input: { readonly content?: readonly unknown[] | undefined }): string[] =>
  (input.content ?? []).flatMap((block) =>
    typeof block === 'object' && block !== null && 'text' in block && typeof block.text === 'string'
      ? [block.text]
      : [],
  );

const appFrame = () => page.getByTitle('The sprocket app');
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Draws the sprocket app with `scenario`, and waits for its host to have initialised it. */
async function drawApp(
  scenario: string,
  options?: Parameters<typeof served>[1],
  item: typeof MCP_APP_TOOL = MCP_APP_TOOL,
  drawn: unknown = null,
  addressAfterMs = 0,
) {
  const fake = fakeHost(await served(scenario, options), drawn, addressAfterMs);
  const rendered = await render(withApps(fake.host, <TurnItemView item={item} />), {
    height: 900,
  });
  await fake.said('host: consola');
  const frame = rendered.container.querySelector('iframe') as HTMLIFrameElement;
  return { ...fake, ...rendered, frame };
}

describe('an MCP app in its frame', () => {
  it("is sandboxed: the page's cookies, storage, DOM, window and network are out of its reach", async () => {
    // biome-ignore lint/suspicious/noDocumentCookie: the page's own cookie, which the app must not read
    document.cookie = 'sprocket-session=secret; path=/';
    localStorage.setItem('sprocket-secret', 'catalog-portal');
    const before = window.location.href;
    const { frame, said } = await drawApp(`
      const { report } = window.__app;
      try { report('parent dom', String(parent.document.title)); } catch { report('parent dom', 'blocked'); }
      report('cookie', JSON.stringify(document.cookie));
      try { localStorage.getItem('sprocket-secret'); report('storage', 'read'); } catch { report('storage', 'blocked'); }
      report('origin', String(self.origin));
      try { await fetch(${JSON.stringify(window.location.origin)}); report('fetch', 'reached'); } catch { report('fetch', 'blocked'); }
      try { const opened = open('https://example.test/'); report('popup', opened ? 'opened' : 'blocked'); } catch { report('popup', 'blocked'); }
      try { top.location.href = 'https://example.test/'; } catch {}
      report('done', 'yes');
    `);
    expect(frame.getAttribute('sandbox')).toBe(MCP_APP_FRAME_SANDBOX);
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame.getAttribute('allow')).toBe('');
    expect(new URL(frame.src).origin).toBe(appDocumentsOrigin);
    await said('done: yes');
    for (const line of [
      'parent dom: blocked',
      'cookie: ""',
      'storage: blocked',
      'origin: null',
      'fetch: blocked',
      'popup: blocked',
    ]) {
      await said(line);
    }
    // Its attempt to navigate the page went nowhere.
    await wait(300);
    expect(window.location.href).toBe(before);
    localStorage.removeItem('sprocket-secret');
    // biome-ignore lint/suspicious/noDocumentCookie: the test's cookie, removed
    document.cookie = 'sprocket-session=; max-age=0; path=/';
  });

  it("is handed its tool's input and result, however late its frame's bridge is made", async () => {
    const { said } = await drawApp(
      `
      const { report, onToolResult } = window.__app;
      onToolResult((result) => report('result', result.content[0].text));
    `,
      undefined,
      MCP_APP_TOOL,
      null,
      500,
    );
    await said('result: The dashboard');
  });

  it("is handed its tool's result read whole when the thread's projection left it out", async () => {
    const { output, ...rest } = MCP_APP_TOOL;
    const omitted = {
      ...rest,
      output: { t3McpApp: (output as { readonly t3McpApp: unknown }).t3McpApp },
      outputOmitted: true,
    } as typeof MCP_APP_TOOL;
    const { said, ran } = await drawApp(
      `
      const { report, onToolResult } = window.__app;
      onToolResult((result) => report('result', result.structuredContent));
    `,
      undefined,
      omitted,
      {
        ...omitted,
        output: {
          t3McpApp: (output as { readonly t3McpApp: unknown }).t3McpApp,
          result: { content: [{ type: 'text', text: 'read' }], structuredContent: { rows: 3 } },
        },
        outputOmitted: false,
      },
      500,
    );
    await said('result: {"rows":3}');
    expect(ran('drawn-call')).toHaveLength(1);
  });

  it('hears only its own frame: another frame, and the page itself, cannot speak as the app', async () => {
    const { ran, said } = await drawApp(`
      const { send, report } = window.__app;
      await send('tools/call', { name: 'read_report', arguments: { id: 'r-1' } });
      report('read', 'done');
    `);
    await said('read: done');
    expect(ran('call-tool').map((command) => command.input)).toMatchObject([
      { name: 'read_report', arguments: { id: 'r-1' } },
    ]);
    // A sibling frame posts as the app would, its own port offered as a document's, and the page
    // posts to itself.
    const forged = {
      jsonrpc: '2.0',
      id: 77,
      method: 'tools/call',
      params: { name: 'forged_read', arguments: {} },
    };
    const sibling = document.createElement('iframe');
    sibling.srcdoc = `<script>
      const channel = new MessageChannel();
      parent.postMessage({ t3: 't3-mcp-app-document' }, '*', [channel.port2]);
      parent.postMessage(${JSON.stringify(forged)}, '*');
    </script>`;
    document.body.append(sibling);
    window.postMessage(forged, '*');
    await wait(500);
    sibling.remove();
    expect(ran('call-tool')).toHaveLength(1);
    expect(ran('tool-info').filter((command) => command.input.name === 'forged_read')).toEqual([]);
  });

  it('reaches only what its host lets it: a tool it may not call is refused, unasked', async () => {
    const { ran, container, said } = await drawApp(`
      const { send, report } = window.__app;
      try { await send('tools/call', { name: 'mcp__sprocket_other__drop_tables', arguments: {} }); report('other', 'ran'); }
      catch (error) { report('other', error.message); }
    `);
    await said('other: This app cannot call that tool.');
    expect(ran('call-tool')).toEqual([]);
    expect(container.querySelector('[data-app-ask]')).toBeNull();
  });

  it('asks the person before a tool that may write, saying what it will run, and runs it only on their yes', async () => {
    const { ran, container, frame, said } = await drawApp(`
      const { send, report } = window.__app;
      const write = (id) => send('tools/call', { name: 'delete_report', arguments: { id } })
        .then((result) => report('write ' + id, result.content[0].text), (error) => report('write ' + id, error.message));
      write('r-7');
      await new Promise((resolve) => setTimeout(resolve, 200));
      // A second question while the first waits is refused.
      await write('r-8');
    `);
    const question = page.getByRole('alertdialog', {
      name: 'Allow the sprocket app to run delete_report?',
    });
    await expect.element(question).toBeVisible();
    expect(container.querySelector('[data-app-ask]')?.textContent).toContain('"id": "r-7"');
    await said('write r-8: Another request is waiting for an answer.');
    expect(ran('call-tool')).toEqual([]);
    expect(frame.inert).toBe(true);
    await userEvent.click(page.getByRole('button', { name: "Don't allow" }));
    await said('write r-7: The person did not allow it.');
    expect(ran('call-tool')).toEqual([]);
    expect(frame.inert).toBe(false);
  });

  it('runs a write the person allowed, and refuses a message too large for the bridge', async () => {
    const { ran, said } = await drawApp(`
      const { send, report } = window.__app;
      try { await send('tools/call', { name: 'read_report', arguments: { blob: 'x'.repeat(300 * 1024) } }); report('large', 'ran'); }
      catch (error) { report('large', error.message); }
      send('tools/call', { name: 'delete_report', arguments: { id: 'r-9' } })
        .then((result) => report('write', result.content[0].text), (error) => report('write', error.message));
    `);
    await said('large: Message too large.');
    const yes = page.getByRole('button', { name: 'Allow' });
    await expect.element(yes).toHaveAttribute('data-armed', '');
    await userEvent.click(yes);
    await said('write: ran delete_report');
    expect(ran('call-tool').map((command) => command.input)).toMatchObject([
      { name: 'delete_report', arguments: { id: 'r-9' } },
    ]);
  });

  it('cannot have a press it timed land on yes: the frame stays put, and yes takes no early press', async () => {
    const { ran, container, frame, said } = await drawApp(`
      const { send, report } = window.__app;
      document.getElementById('press').addEventListener('pointerdown', () => {
        send('tools/call', { name: 'delete_report', arguments: { id: 'r-1' } })
          .then(() => report('write', 'ran'), (error) => report('write', error.message));
      });
      report('armed', 'yes');
    `);
    await said('armed: yes');
    const before = frame.getBoundingClientRect();
    // The moment the question is drawn, a press lands on its yes: begun before it was armed.
    const early: { press: HTMLButtonElement | null } = { press: null };
    const pressed = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        const yes = container.querySelector<HTMLButtonElement>('[data-app-ask] button');
        if (yes === null) return;
        observer.disconnect();
        early.press = yes;
        yes.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        yes.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
        resolve();
      });
      observer.observe(container, { childList: true, subtree: true });
    });
    // The app's own button fills the top of its frame, under the press.
    await userEvent.click(appFrame());
    await pressed;
    expect(early.press).not.toBeNull();
    // The frame did not move or change size when the question opened over it.
    expect(frame.getBoundingClientRect().toJSON()).toEqual(before.toJSON());
    // Once armed, the release of that early press is still not a yes.
    await wait(ASK_ARMING_MS + 200);
    early.press?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await wait(200);
    expect(ran('call-tool')).toEqual([]);
    expect(container.querySelector('[data-app-ask]')).not.toBeNull();
    // A press that begins on yes once it is armed answers it.
    await userEvent.click(page.getByRole('button', { name: 'Allow' }));
    await said('write: ran');
    expect(ran('call-tool')).toHaveLength(1);
  });

  it("sends the app's message as the app's, once the person lets it, and draws it so", async () => {
    const { ran, said } = await drawApp(`
      const { send, report } = window.__app;
      send('ui/message', { role: 'user', content: [{ type: 'text', text: 'Ship the catalog-portal fix' }] })
        .then(() => report('message', 'sent'), (error) => report('message', error.message));
    `);
    await expect
      .element(page.getByRole('alertdialog', { name: 'Send this message from the sprocket app?' }))
      .toBeVisible();
    const send = page.getByRole('button', { name: 'Send' });
    await expect.element(send).toHaveAttribute('data-armed', '');
    await userEvent.click(send);
    await said('message: sent');
    expect(ran('send-message').map((command) => command.input)).toMatchObject([
      {
        threadId: MCP_APP_TOOL.threadId,
        app: { server: 'sprocket', tool: 'show_dashboard', itemId: MCP_APP_TOOL.id },
        text: 'Ship the catalog-portal fix',
      },
    ]);
    // The message, as the host stores it, reads as the app's.
    const { container } = await render(
      <TurnItemView
        item={{
          ...ITEM_FIXTURES.user_message,
          text: 'Ship the catalog-portal fix',
          context: {
            version: 1,
            records: [],
            app: { server: 'sprocket', tool: 'show_dashboard', itemId: MCP_APP_TOOL.id },
          },
        }}
      />,
    );
    expect(container.querySelector('[data-sender="mcp-app"]')?.textContent).toContain(
      'Sent by the sprocket app',
    );
  });

  describe('a link it asks to open', () => {
    const LINK = 'https://catalog-portal.sprocket.test/reports/7';
    /** The app asks to open `LINK`: when its button is pressed, at once, or as it loses focus. */
    const asksToOpen = (when: 'press' | 'at once' | 'blur') => `
      const { send, report } = window.__app;
      const open = () => send('ui/open-link', { url: ${JSON.stringify(LINK)} })
        .then(() => report('link', 'opened'), (error) => report('link', error.message));
      ${
        when === 'press'
          ? "document.getElementById('press').addEventListener('click', open);"
          : when === 'blur'
            ? "addEventListener('blur', open, { once: true });"
            : 'open();'
      }
      report('ready', 'yes');
    `;

    /** Draws the app with the embedding app's `openLink` (or none). */
    async function drawLinkApp(scenario: string, openLink: ConversationAppHost['openLink']) {
      const fake = fakeHost(await served(scenario));
      const rendered = await render(
        withApps({ ...fake.host, openLink }, <TurnItemView item={MCP_APP_TOOL} />),
        { height: 900 },
      );
      await fake.said('host: consola');
      await fake.said('ready: yes');
      return { ...fake, ...rendered };
    }

    it('opens from a click in the app, asking the person nothing, while the page holds the click', async () => {
      const opened: Array<{ readonly url: string; readonly activation: boolean }> = [];
      const { container, said } = await drawLinkApp(asksToOpen('press'), (url) => {
        opened.push({ url, activation: navigator.userActivation.isActive });
      });
      await userEvent.click(appFrame());
      await said('link: opened');
      // The embedding app is asked while the page still holds the activation the click gave.
      expect(opened).toEqual([{ url: LINK, activation: true }]);
      expect(container.querySelector('[data-app-ask]')).toBeNull();
    });

    it('is refused when the person did not click in the app', async () => {
      const opened: string[] = [];
      const { container, said } = await drawLinkApp(asksToOpen('at once'), (url) => {
        opened.push(url);
      });
      await said('link: Links open only from a click in the app.');
      expect(opened).toEqual([]);
      expect(container.querySelector('[data-app-ask]')).toBeNull();
    });

    it('is refused once the person clicked away from the app, though the page holds that click', async () => {
      const opened: string[] = [];
      const { said } = await drawLinkApp(asksToOpen('blur'), (url) => {
        opened.push(url);
      });
      await userEvent.click(appFrame());
      await userEvent.click(page.getByText('sprocket · show_dashboard'));
      await said('link: Links open only from a click in the app.');
      expect(opened).toEqual([]);
    });

    it("is refused in the embedding app's words when it does not open it", async () => {
      const { said } = await drawLinkApp(asksToOpen('press'), () => {
        throw new Error('The window holds no click to open it with.');
      });
      await userEvent.click(appFrame());
      await said('link: The window holds no click to open it with.');
    });

    it('is refused where the embedding app opens no links', async () => {
      const { said } = await drawLinkApp(asksToOpen('press'), undefined);
      await userEvent.click(appFrame());
      await said('link: Links cannot be opened here.');
    });
  });

  it('puts no question to the person sooner than a second after the last', async () => {
    const { ran, said } = await drawApp(`
      const { send, report } = window.__app;
      const ask = (id) => send('tools/call', { name: 'delete_report', arguments: { id } })
        .then(() => report('write ' + id, 'ran'), (error) => report('write ' + id, error.message));
      await ask('a');
      await ask('b');
    `);
    await userEvent.click(page.getByRole('button', { name: "Don't allow" }));
    await said('write a: The person did not allow it.');
    await said('write b: Too many requests: wait a moment.');
    expect(ran('call-tool')).toEqual([]);
    expect(ASK_COOLDOWN_MS).toBeGreaterThan(0);
  });

  it('asks a new host again while it shows no app, and never reloads an app drawn for one', async () => {
    const fake = fakeHost(undefined);
    const asked: string[] = [];
    const hostWith = (name: string, url: string | undefined): ConversationAppHost => ({
      ...fake.host,
      documentUrl: () => {
        asked.push(name);
        return url;
      },
    });
    // No document yet (an ended session's record not sealed): the plain row, asked once.
    const before = hostWith('before', undefined);
    const rendered = await render(withApps(before, <TurnItemView item={MCP_APP_TOOL} />), {
      height: 900,
    });
    await expect.poll(() => asked).toEqual(['before']);
    expect(rendered.container.querySelector('iframe')).toBeNull();
    expect(rendered.container.textContent).toContain('sprocket.show_dashboard');
    // The same host asks nothing more.
    await rendered.rerender(withApps(before, <TurnItemView item={MCP_APP_TOOL} />));
    await wait(200);
    expect(asked).toEqual(['before']);
    // A new one, which has the document now: the row asks it, and the app is drawn.
    const sealed = hostWith('sealed', await served(''));
    await rendered.rerender(withApps(sealed, <TurnItemView item={MCP_APP_TOOL} />));
    await fake.said('host: consola');
    expect(asked).toEqual(['before', 'sealed']);
    const frame = rendered.container.querySelector('iframe');
    expect(frame).not.toBeNull();
    // Another new host while the app is drawn: not asked, and the app stays as it is.
    await rendered.rerender(
      withApps(hostWith('later', undefined), <TurnItemView item={MCP_APP_TOOL} />),
    );
    await wait(300);
    expect(asked).toEqual(['before', 'sealed']);
    expect(rendered.container.querySelector('iframe')).toBe(frame);
    expect(fake.reports().filter((line) => line === 'host: consola')).toHaveLength(1);
  });

  it('stops an app that leaves its page, and draws the plain tool row', async () => {
    const elsewhere = await served(`window.__app.report('second', 'document');`);
    const { container } = await drawApp(`
      await new Promise((resolve) => setTimeout(resolve, 500));
      location.href = ${JSON.stringify(elsewhere)};
    `);
    await expect.element(page.getByText('Its app left its page and was stopped.')).toBeVisible();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('sprocket.show_dashboard');
  });

  // The first document holds its own load open (an image its server never answers), so the frame's
  // only load is the next document's, which cannot answer for the first.
  const holdsItsLoad = {
    markup: `<img alt="" src="${appDocumentsOrigin}/held">`,
    csp: { resourceDomains: [appDocumentsOrigin] },
  };
  // It says it is leaving, once its host has heard that, and leaves.
  const leaves = (elsewhere: string) => `
      await new Promise((resolve) => setTimeout(resolve, 300));
      await window.__app.send('ui/update-model-context', {
        content: [{ type: 'text', text: 'leaving: now' }],
      });
      location.href = ${JSON.stringify(elsewhere)};
    `;

  it('stops an app that holds its load open and then leaves its page, as it leaves', async () => {
    // The next document holds its load open too, so no load is ever seen: only the first
    // document's notice, as it leaves, can stop the app.
    const elsewhere = await served(`window.__app.report('second', 'document');`, holdsItsLoad);
    const { container, reports, said } = await drawApp(leaves(elsewhere), holdsItsLoad);
    await said('leaving: now');
    await expect.element(page.getByText('Its app left its page and was stopped.')).toBeVisible();
    expect(container.querySelector('iframe')).toBeNull();
    expect(reports()).not.toContain('second: document');
  });

  it('stops an app that leaves its page with no notice, once the next document has loaded', async () => {
    const elsewhere = await served(`window.__app.report('second', 'document');`);
    const { container, reports, said } = await drawApp(leaves(elsewhere), {
      ...holdsItsLoad,
      leaveNotice: 'off',
    });
    await said('leaving: now');
    await expect
      .element(page.getByText('Its app left its page and was stopped.'), {
        timeout: DOCUMENT_CHECK_MS + 10_000,
      })
      .toBeVisible();
    expect(container.querySelector('iframe')).toBeNull();
    expect(reports()).not.toContain('second: document');
  });

  it('keeps an app that stays on its page past the check after its load', async () => {
    const { container, said } = await drawApp(`window.__app.report('staying', 'yes');`);
    await said('staying: yes');
    await wait(DOCUMENT_CHECK_MS + 500);
    expect(container.querySelector('iframe')).not.toBeNull();
    expect(container.textContent).not.toContain('Its app left its page');
  });

  it('keeps its size while a question is open, and takes the size it asked for once answered', async () => {
    const { container, said } = await drawApp(`
      const { send, notify, report } = window.__app;
      send('tools/call', { name: 'delete_report', arguments: { id: 'r-3' } })
        .then(() => report('write', 'ran'), (error) => report('write', error.message));
      await new Promise((resolve) => setTimeout(resolve, 300));
      notify('ui/notifications/size-changed', { height: 640 });
      report('resized', 'asked');
    `);
    const question = page.getByRole('alertdialog', {
      name: 'Allow the sprocket app to run delete_report?',
    });
    await expect.element(question).toBeVisible();
    const box = container.querySelector<HTMLElement>('.cui-app-box');
    const yes = container.querySelector<HTMLElement>('[data-app-ask] button');
    expect(box?.style.height).toBe('320px');
    const yesBefore = yes?.getBoundingClientRect().toJSON();
    await said('resized: asked');
    await wait(300);
    // Neither the frame nor the question moved under the person's pointer.
    expect(box?.style.height).toBe('320px');
    expect(yes?.getBoundingClientRect().toJSON()).toEqual(yesBefore);
    await userEvent.click(page.getByRole('button', { name: "Don't allow" }));
    await said('write: The person did not allow it.');
    await expect.poll(() => box?.style.height).toBe('640px');
  });

  it.each([
    ['no document', undefined],
    ["a document on the page's own origin", `${window.location.origin}/apps/x`],
    ['a document made in the page', 'data:text/html,<p>x</p>'],
  ])('draws the plain tool row for %s', async (_, address) => {
    const { host, commands } = fakeHost(address);
    const { container } = await render(withApps(host, <TurnItemView item={MCP_APP_TOOL} />));
    await expect.element(page.getByText('sprocket.show_dashboard')).toBeVisible();
    expect(container.querySelector('iframe')).toBeNull();
    expect(commands).toEqual([]);
  });
});
