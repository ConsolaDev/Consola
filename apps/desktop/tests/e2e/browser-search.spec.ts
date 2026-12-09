import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import type { BrowserSearchEngine } from '../../src/shared/browser';
import { closeAgentWorkspace, launchAgentWorkspace, showBrowser } from './helpers/agentWorkspace';
import type { AgentWorkspace } from './helpers/agentWorkspace';
import { connectAgent } from './helpers/sessionMcp';

/**
 * What the address bar, and an agent's `consola_browser_open`, search with:
 * the engine the person chose (Settings › Browser › Search engine), which
 * main keeps and pushes to the window, read at each search. Every https
 * request of the workspace's pages is answered by a stub page in main, so no
 * search leaves this machine: what is asserted is the tab's address, as main
 * records it, never what a search engine answered.
 */

const SESSION = 'Search session';

test.describe('the search engine', () => {
  // The tests share the one app `beforeAll` launches: one worker runs them, in order.
  test.describe.configure({ mode: 'default' });

  let workspace: AgentWorkspace;

  test.beforeAll(async () => {
    workspace = await launchAgentWorkspace('Search', [SESSION]);
    await answerEveryHttpsPage(workspace.app, workspace.workspaceId);
    await showBrowser(workspace.page);
  });

  test.afterAll(async () => {
    await closeAgentWorkspace(workspace);
  });

  test("typing words opens the chosen engine's search for them", async () => {
    const { page } = workspace;
    // DuckDuckGo until the person picks another.
    await typeAddress(page, 'catalog portal docs');
    await expect
      .poll(() => activeTabUrl(page, workspace.sessions[SESSION]))
      .toBe('https://duckduckgo.com/?q=catalog%20portal%20docs');

    await chooseEngine(page, 'bing');
    await typeAddress(page, 'sprocket release notes');
    await expect
      .poll(() => activeTabUrl(page, workspace.sessions[SESSION]))
      .toBe('https://www.bing.com/search?q=sprocket%20release%20notes');
    // The stub answered it, not Bing.
    await expect.poll(() => activeTabTitle(page, workspace.sessions[SESSION])).toBe('Search stub');

    await chooseEngine(page, 'kagi');
    await typeAddress(page, 'catalog portal');
    await expect
      .poll(() => activeTabUrl(page, workspace.sessions[SESSION]))
      .toBe('https://kagi.com/search?q=catalog%20portal');
    // Each search took the place of the last, in the one tab the first opened.
    expect(await tabCount(page, workspace.sessions[SESSION])).toBe(1);
  });

  test('a valid custom search URL is used, and one that is not falls back to DuckDuckGo', async () => {
    const { page } = workspace;
    await chooseEngine(page, 'custom', 'https://search.sprocket.test/find?terms=%s');
    await typeAddress(page, 'catalog portal');
    await expect
      .poll(() => activeTabUrl(page, workspace.sessions[SESSION]))
      .toBe('https://search.sprocket.test/find?terms=catalog%20portal');

    // %s in the host would never reach a search page.
    await chooseEngine(page, 'custom', 'https://%s.sprocket.test/');
    await typeAddress(page, 'catalog portal again');
    await expect
      .poll(() => activeTabUrl(page, workspace.sessions[SESSION]))
      .toBe('https://duckduckgo.com/?q=catalog%20portal%20again');
  });

  test("an agent's search uses the person's engine, which main reads at each call", async () => {
    const { app, page } = workspace;
    const agent = await connectAgent(app, workspace.sessions[SESSION]);
    try {
      await chooseEngine(page, 'ecosia');
      const opened = await agent.call('consola_browser_open', { url: 'catalog portal' });
      expect(opened.isError, opened.text).toBe(false);
      expect(JSON.parse(opened.text)).toMatchObject({
        url: 'https://www.ecosia.org/search?q=catalog%20portal',
      });

      await chooseEngine(page, 'brave');
      const again = await agent.call('consola_browser_open', { url: 'catalog portal' });
      expect(JSON.parse(again.text)).toMatchObject({
        url: 'https://search.brave.com/search?q=catalog%20portal',
      });
    } finally {
      await agent.close();
    }
  });
});

/**
 * Answers every https request in the workspace's pages with a stub page, in
 * main, so a search's page loads and commits its address without the network.
 */
async function answerEveryHttpsPage(app: ElectronApplication, workspaceId: string): Promise<void> {
  await app.evaluate(({ session }, partition) => {
    session.fromPartition(partition).protocol.handle(
      'https',
      () =>
        new Response('<!doctype html><title>Search stub</title><p>Search stub</p>', {
          headers: { 'content-type': 'text/html' },
        }),
    );
  }, `persist:consola-browser-${workspaceId}`);
}

/**
 * The person's choice, through main as Settings sends it; returns once main
 * holds it. Main pushes a change to the window before it answers the write,
 * so the address bar, which reads the window's copy, has it too.
 */
async function chooseEngine(
  page: Page,
  engine: BrowserSearchEngine,
  customUrl = '',
): Promise<void> {
  await page.evaluate(
    async ({ engine, customUrl }) => {
      await window.preferencesAPI.setBrowserCustomSearchUrl(customUrl);
      await window.preferencesAPI.setBrowserSearchEngine(engine);
    },
    { engine, customUrl },
  );
  await expect
    .poll(() => page.evaluate(() => window.preferencesAPI.get()))
    .toMatchObject({ browserSearchEngine: engine, browserCustomSearchUrl: customUrl });
}

async function typeAddress(page: Page, text: string): Promise<void> {
  const field = page.getByTestId('browser-panel').getByRole('textbox', { name: 'Address' });
  await field.click();
  await field.fill(text);
  await field.press('Enter');
}

/** The address main records for the session's active tab. */
async function activeTabUrl(page: Page, sessionId: string): Promise<string | undefined> {
  const snapshot = await page.evaluate((id) => window.browserAPI.get(id), sessionId);
  return snapshot.tabs.find((tab) => tab.id === snapshot.activeTabId)?.url;
}

/** The title main records for the session's active tab. */
async function activeTabTitle(page: Page, sessionId: string): Promise<string | undefined> {
  const snapshot = await page.evaluate((id) => window.browserAPI.get(id), sessionId);
  return snapshot.tabs.find((tab) => tab.id === snapshot.activeTabId)?.title;
}

async function tabCount(page: Page, sessionId: string): Promise<number> {
  const snapshot = await page.evaluate((id) => window.browserAPI.get(id), sessionId);
  return snapshot.tabs.length;
}
