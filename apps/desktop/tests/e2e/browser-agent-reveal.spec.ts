import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import {
  closeAgentWorkspace,
  inPage,
  launchAgentWorkspace,
  openSession,
} from './helpers/agentWorkspace';
import type { AgentWorkspace } from './helpers/agentWorkspace';
import { browserPanel, sidePanelToggle } from './helpers/browserTab';
import { settingsChord } from './helpers/electron';
import { startFixtureServer } from './helpers/fixtureServer';
import type { FixtureServer } from './helpers/fixtureServer';
import { connectAgent } from './helpers/sessionMcp';
import type { AgentClient } from './helpers/sessionMcp';
import { openTab, plainAnswer } from './helpers/toolAnswers';

/**
 * A page an agent opens with `consola_browser_open`, through the session's
 * real MCP endpoint: with Settings › Browser › "Show the browser when an agent
 * opens a page" on (the default), the session's side panel comes forward on
 * the Browser tab, showing the agent's new tab, and the person's keyboard
 * stays in the terminal. With `open: false`, or the setting off, nothing is
 * shown: the tab opens behind the person's, as main opened it.
 */

let fixtures: FixtureServer;

test.beforeAll(async () => {
  fixtures = await startFixtureServer();
});

test.afterAll(async () => {
  await fixtures.close();
});

const WORKSPACE = 'Reveal';
const SESSIONS = ['Reveal kept', 'Reveal off', 'Reveal shown'];

/** What has the keyboard in the host document, which is where the person's keys go. */
function hostFocus(page: Page): Promise<string> {
  return page.evaluate(() => {
    const element = document.activeElement;
    return element ? `${element.tagName}.${element.className}` : 'none';
  });
}

/** The person's keyboard on the shown session's terminal, the element kept to compare with later. */
async function keyboardInTerminal(page: Page): Promise<void> {
  await page.locator('.terminal-panel .terminal-surface').click();
  await expect.poll(() => hostFocus(page)).toBe('TEXTAREA.xterm-helper-textarea');
  await page.evaluate(() => {
    (window as unknown as { __terminal?: Element | null }).__terminal = document.activeElement;
  });
}

/** Whether the keyboard is still on the very element it was on. */
function keyboardStayed(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.activeElement === (window as unknown as { __terminal?: Element }).__terminal,
  );
}

/** The person's own tab, showing in the session's browser, which the side panel does not show. */
async function personTab(page: Page, sessionId: string, url: string): Promise<string> {
  const tab = await page.evaluate(({ id, url }) => window.browserAPI.open(id, url), {
    id: sessionId,
    url,
  });
  if (!tab) throw new Error('The person’s tab did not open.');
  return tab.id;
}

const activeTabOf = async (page: Page, sessionId: string) =>
  (await page.evaluate((id) => window.browserAPI.get(id), sessionId)).activeTabId;

/** Waits until the page at `url` has loaded the fixture. */
async function loaded(app: ElectronApplication, url: string): Promise<void> {
  await expect
    .poll(() => inPage<string>(app, url, 'document.title').catch(() => ''))
    .toBe('Act fixture');
}

test.describe('a page an agent opens', () => {
  // The tests share the one app `beforeAll` launches: one worker runs them, in order.
  test.describe.configure({ mode: 'default' });

  let workspace: AgentWorkspace;
  const agents: Record<string, AgentClient> = {};

  test.beforeAll(async () => {
    workspace = await launchAgentWorkspace(WORKSPACE, SESSIONS);
    for (const name of SESSIONS) {
      agents[name] = await connectAgent(workspace.app, workspace.sessions[name]);
    }
  });

  test.afterAll(async () => {
    await Promise.all(Object.values(agents).map((agent) => agent.close()));
    await closeAgentWorkspace(workspace);
  });

  /** Shows the named session, with the person's own tab in its browser and the keyboard in its terminal. */
  async function ready(name: string): Promise<{ sessionId: string; person: string }> {
    const { app, page } = workspace;
    const sessionId = workspace.sessions[name];
    await openSession(app, page, WORKSPACE, { name, id: sessionId });
    const person = await personTab(page, sessionId, fixtures.url(`/a.html?for=${name}`));
    await expect(browserPanel(page)).toHaveCount(0);
    await keyboardInTerminal(page);
    return { sessionId, person };
  }

  test('shows the Browser tab on the new tab, and the keyboard stays in the terminal', async () => {
    const { app, page } = workspace;
    const { sessionId } = await ready('Reveal shown');
    const url = fixtures.url('/agent-act.html?t=reveal');

    const agentTab = await openTab(agents['Reveal shown'], url);

    await expect(browserPanel(page)).toBeVisible();
    await expect(
      page.getByRole('tablist', { name: 'Side panel tabs' }).getByRole('tab', { name: /^Browser/ }),
    ).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`.browser-tab[data-tab-id="${agentTab}"]`)).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect.poll(() => activeTabOf(page, sessionId)).toBe(agentTab);
    await expect(page.locator(`.browser-page[data-tab-id="${agentTab}"]`)).toHaveAttribute(
      'data-presence',
      'shown',
    );
    await loaded(app, url);
    // Shown, loaded and painted, and the keyboard never left the terminal.
    expect(await keyboardStayed(page)).toBe(true);
    expect(await hostFocus(page)).toBe('TEXTAREA.xterm-helper-textarea');
  });

  test('shows nothing when the agent passes open: false', async () => {
    const { page } = workspace;
    const { sessionId, person } = await ready('Reveal kept');

    const answer = await plainAnswer(agents['Reveal kept'], 'consola_browser_open', {
      url: fixtures.url('/agent-act.html?t=kept'),
      open: false,
    });

    // The push that added the tab has reached the window: it marked the toggle.
    await expect(sidePanelToggle(page)).toHaveAttribute('data-agent-dot', 'true');
    expect(await activeTabOf(page, sessionId)).toBe(person);
    expect((await page.evaluate((id) => window.browserAPI.get(id), sessionId)).tabs).toEqual([
      expect.objectContaining({ id: person }),
      expect.objectContaining({ id: answer.tabId, openedBy: 'agent' }),
    ]);
    await expect(browserPanel(page)).toHaveCount(0);
    expect(await keyboardStayed(page)).toBe(true);
  });

  test('shows nothing once the person turns the setting off', async () => {
    const { page } = workspace;
    // Off in Settings › Browser, as the person does.
    await page.keyboard.press(settingsChord());
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await modal
      .getByRole('group', { name: 'App', exact: true })
      .getByRole('button', { name: 'Browser', exact: true })
      .click();
    const toggle = modal.getByRole('switch', {
      name: 'Show the browser when an agent opens a page',
    });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(
      modal.getByRole('button', { name: 'Reset auto-show browser to default' }),
    ).toBeVisible();
    await modal.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(modal).toBeHidden();

    const { sessionId, person } = await ready('Reveal off');
    await openTab(agents['Reveal off'], fixtures.url('/agent-act.html?t=off'));

    await expect(sidePanelToggle(page)).toHaveAttribute('data-agent-dot', 'true');
    expect(await activeTabOf(page, sessionId)).toBe(person);
    await expect(browserPanel(page)).toHaveCount(0);
    expect(await keyboardStayed(page)).toBe(true);
  });
});
