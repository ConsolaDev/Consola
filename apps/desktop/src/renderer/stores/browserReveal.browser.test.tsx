/**
 * A page an agent opened, brought forward (`revealAgentTab`): main's push
 * names the tab (`BrowserSnapshotMessage.reveal`), and while the person's
 * "Show the browser when an agent opens a page" is on, the session's side
 * panel shows its Browser tab on that tab, with the keyboard left where it
 * was and no other session's panel moved. Off, nothing changes.
 */
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { BrowserTab } from '../../shared/browser';
import { DEFAULT_PREFERENCES } from '../../shared/preferences';
import { CONVERSATION_INPUT } from '../components/SidePanel/keyboardAfterClose';
import { isInFront } from '../sidePanel/layout';
import { fake } from '../testing/bridge';
import { workspaceWithSessions } from '../testing/builders';
import { renderContentView } from '../testing/mount';
import { frames } from '../testing/render';
import { layoutOf, useSidePanelStore } from './sidePanelStore';

/** The session the window shows, and one it does not. */
const SHOWN = 'fix-search';
const OTHER = 'review-cart';

function world(autoShowBrowser: boolean) {
  return {
    workspaces: [
      workspaceWithSessions([{ id: SHOWN }, { id: OTHER, name: 'Review the cart page' }]),
    ],
    preferences: { ...structuredClone(DEFAULT_PREFERENCES), autoShowBrowser },
  };
}

/** The conversation's terminal, where the person's keys go. */
const conversation = () => document.querySelector<HTMLElement>(CONVERSATION_INPUT);
const browserPanel = () => page.getByTestId('browser-panel');
const layoutFor = (sessionId: string) => layoutOf(useSidePanelStore.getState(), sessionId);

/** The person's tab showing in a session, and a tab behind it, as an agent's opens. */
async function tabsIn(sessionId: string): Promise<{ person: BrowserTab; agent: BrowserTab }> {
  const person = await window.browserAPI.open(sessionId, 'https://catalog-portal.test/cart');
  const agent = await window.browserAPI.open(sessionId, 'http://localhost:5173/');
  if (!person || !agent) throw new Error('The browser stand-in opened no tab.');
  await window.browserAPI.activate(person.id);
  return { person, agent };
}

/** Main's push that adds the agent's tab and asks to show it. */
async function pushReveal(sessionId: string, tabId: string): Promise<void> {
  const snapshot = await window.browserAPI.get(sessionId);
  fake.emit('browserAPI', 'onSnapshot', { sessionId, snapshot, reveal: tabId });
}

/** The session's tabs as main holds them now. */
const activeTab = async (sessionId: string) => (await window.browserAPI.get(sessionId)).activeTabId;

/** The keyboard in the conversation's terminal, as the person left it. */
async function keyboardInTerminal(): Promise<HTMLElement> {
  await expect.poll(conversation).not.toBeNull();
  const terminal = conversation();
  if (!terminal) throw new Error('No conversation terminal.');
  terminal.focus();
  expect(document.activeElement).toBe(terminal);
  return terminal;
}

describe('a page an agent opened', () => {
  it("brings the session's Browser tab forward on that tab, and the keyboard stays in the terminal", async () => {
    await renderContentView({ world: world(true), sessionId: SHOWN });
    const terminal = await keyboardInTerminal();
    const { agent } = await tabsIn(SHOWN);
    // Another session's own arrangement, which must not move.
    useSidePanelStore.getState().openKind(OTHER, 'changes');
    useSidePanelStore.setState({ focusRequest: null });
    const other = layoutFor(OTHER);
    expect(browserPanel().query()).toBeNull();

    await pushReveal(SHOWN, agent.id);

    await expect.element(browserPanel()).toBeVisible();
    await expect
      .element(page.getByRole('tablist', { name: 'Side panel tabs' }).getByRole('tab'))
      .toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => activeTab(SHOWN)).toBe(agent.id);
    await expect
      .poll(() =>
        document
          .querySelector(`.browser-tab[data-tab-id="${agent.id}"]`)
          ?.getAttribute('aria-selected'),
      )
      .toBe('true');
    expect(isInFront(layoutFor(SHOWN), 'browser')).toBe(true);
    // Nobody asked for the keyboard, and nothing took it.
    await frames();
    expect(document.activeElement).toBe(terminal);
    expect(useSidePanelStore.getState().focusRequest).toBeNull();
    expect(useSidePanelStore.getState().uses.browser).toBeUndefined();
    expect(layoutFor(OTHER)).toBe(other);
  });

  it('shows nothing while the setting is off', async () => {
    await renderContentView({ world: world(false), sessionId: SHOWN });
    const terminal = await keyboardInTerminal();
    const { person, agent } = await tabsIn(SHOWN);
    const activations = fake.calls('browserAPI', 'activate').length;

    await pushReveal(SHOWN, agent.id);
    await frames();

    expect(browserPanel().query()).toBeNull();
    expect(layoutFor(SHOWN).visible).toBe(false);
    expect(fake.calls('browserAPI', 'activate')).toHaveLength(activations);
    expect(await activeTab(SHOWN)).toBe(person.id);
    expect(document.activeElement).toBe(terminal);
  });

  it('in a session the window is not showing, changes that session’s panel alone', async () => {
    await renderContentView({ world: world(true), sessionId: SHOWN });
    const terminal = await keyboardInTerminal();
    const shown = layoutFor(SHOWN);
    const { agent } = await tabsIn(OTHER);

    await pushReveal(OTHER, agent.id);

    await expect.poll(() => isInFront(layoutFor(OTHER), 'browser')).toBe(true);
    await expect.poll(() => activeTab(OTHER)).toBe(agent.id);
    await frames();
    // What the person is looking at stays: the shown session's panel, and the keyboard.
    expect(layoutFor(SHOWN)).toBe(shown);
    expect(browserPanel().query()).toBeNull();
    expect(document.activeElement).toBe(terminal);
    expect(useSidePanelStore.getState().focusRequest).toBeNull();
  });
});
