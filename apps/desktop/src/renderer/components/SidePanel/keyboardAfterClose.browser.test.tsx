/**
 * Where the keyboard goes when the side panel takes away the place it was in
 * (`keyboardAfterClose.ts`), on a hand-built side panel first, then through
 * the real one beside a session's terminal: the tab now in front, else the
 * front tab of a group still on screen, else the conversation's terminal,
 * else the side panel's toggle, never the body; and a key held to close a tab
 * never repeats where the keyboard went.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { groupsOf } from '../../sidePanel/layout';
import { layoutOf, useSidePanelStore } from '../../stores/sidePanelStore';
import { fake } from '../../testing/bridge';
import { holdKey, releaseKey } from '../../testing/keys';
import { renderContentView } from '../../testing/mount';
import { frames } from '../../testing/render';
import {
  CONVERSATION_INPUT,
  keyboardAfterClose,
  keyboardToConversation,
} from './keyboardAfterClose';

/** A session's view as the side panel lays it out: the terminal, two groups, the toggle. */
function sessionView({ terminal = true }: { terminal?: boolean } = {}) {
  const view = document.createElement('div');
  view.className = 'workspace-view';
  view.innerHTML = `
    ${terminal ? '<div data-conversation-terminal><div class="terminal-surface"><textarea aria-label="Conversation"></textarea></div></div>' : ''}
    <div class="side-panel">
      <div class="side-panel-group" data-group="top">
        <button class="side-panel-tab-trigger" data-state="active" data-tab="changes">Changes</button>
        <button class="side-panel-tab-trigger" data-state="inactive" data-tab="files">Files</button>
      </div>
      <div class="side-panel-group" data-group="bottom">
        <button class="side-panel-tab-trigger" data-state="active" data-tab="terminal">Terminal</button>
        <button class="side-panel-tab-trigger" data-state="inactive" data-tab="browser">Browser</button>
      </div>
    </div>
    <button class="side-panel-toggle">Side panel</button>`;
  document.body.append(view);
  const get = (selector: string) => {
    const element = view.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`No ${selector} in the view.`);
    return element;
  };
  return { view, get };
}

afterEach(() => {
  for (const view of document.querySelectorAll('.workspace-view')) view.remove();
});

describe('keyboardAfterClose', () => {
  it('goes to the tab now in front of the closed tab’s group', () => {
    const { get } = sessionView();
    const closing = get('[data-tab="terminal"]');
    closing.focus();
    const handOn = keyboardAfterClose(closing);
    // The close renders: the tab goes, Browser comes to the front of its group.
    closing.remove();
    get('[data-tab="browser"]').dataset.state = 'active';
    expect(handOn()).toBe(true);
    expect(document.activeElement).toBe(get('[data-tab="browser"]'));
  });

  it('goes to the front tab of a group still on screen when the group went with its tab', () => {
    const { get } = sessionView();
    const closing = get('[data-tab="terminal"]');
    const handOn = keyboardAfterClose(closing);
    get('[data-group="bottom"]').remove();
    expect(handOn()).toBe(true);
    expect(document.activeElement).toBe(get('[data-tab="changes"]'));
  });

  it('goes to the conversation’s terminal when the side panel hid with its last tab', () => {
    const { get } = sessionView();
    const handOn = keyboardAfterClose(get('[data-tab="terminal"]'));
    get('.side-panel').remove();
    expect(handOn()).toBe(true);
    expect(document.activeElement).toBe(document.querySelector(CONVERSATION_INPUT));
  });

  it('goes to the side panel’s toggle with no terminal, and never to the body', () => {
    const { get, view } = sessionView({ terminal: false });
    const handOn = keyboardAfterClose(get('[data-tab="terminal"]'));
    get('.side-panel').remove();
    expect(handOn()).toBe(true);
    expect(document.activeElement).toBe(get('.side-panel-toggle'));

    const toggle = get('.side-panel-toggle');
    const nothingLeft = keyboardAfterClose(toggle);
    view.remove();
    toggle.blur();
    expect(nothingLeft()).toBe(false);
    expect(keyboardToConversation()).toBe(false);
  });
});

describe('a key held to close', () => {
  it('stops its repeats at the window once the keyboard is placed, and the next press counts', async () => {
    const { get } = sessionView();
    const heard: string[] = [];
    // On capture, as xterm listens: a key it hears is a key the CLI is sent.
    get('textarea').addEventListener(
      'keydown',
      (event) => heard.push(event.repeat ? `${event.key} repeat` : event.key),
      true,
    );
    get('[data-tab="changes"]').focus();
    await holdKey('Backspace');
    expect(keyboardToConversation()).toBe(true);
    // The key is still held: the browser repeats it into the terminal.
    await holdKey('Backspace');
    await holdKey('Backspace');
    await releaseKey('Backspace');
    expect(heard).toEqual([]);
    // Pressed again, the key is the person's, meant for the conversation.
    await userEvent.keyboard('{Backspace}');
    expect(heard).toEqual(['Backspace']);
  });
});

describe('the side panel beside a session', () => {
  /** The conversation's terminal: the place a session's view takes typing. */
  const conversation = () => document.querySelector<HTMLElement>(CONVERSATION_INPUT);
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });

  /** A session's pane with its terminal drawn and the side panel showing these kinds. */
  async function sessionWithTabs(...kinds: Array<'changes' | 'files'>) {
    const view = await renderContentView();
    await expect.poll(conversation).not.toBeNull();
    for (const kind of kinds) useSidePanelStore.getState().openKind(view.sessionId, kind);
    await expect.element(tab('Changes')).toBeVisible();
    return view;
  }

  it('hands a tab closed by Delete to a tab still on screen, else to the conversation', async () => {
    const { sessionId } = await sessionWithTabs('changes', 'files');
    const [group] = groupsOf(layoutOf(useSidePanelStore.getState(), sessionId));
    if (!group) throw new Error('The side panel has no group.');
    useSidePanelStore.getState().splitWithTab(sessionId, group.id, 'files', 'bottom');
    await expect.element(page.getByRole('tablist', { name: 'Bottom group tabs' })).toBeVisible();

    // A group's only tab: its bar goes with it, and the keyboard goes to the group left.
    page.getByRole('tablist', { name: 'Bottom group tabs' }).getByRole('tab').element().focus();
    await userEvent.keyboard('{Delete}');
    await expect
      .element(page.getByRole('tablist', { name: 'Bottom group tabs' }))
      .not.toBeInTheDocument();
    await expect.element(tab('Changes')).toHaveFocus();

    // The last tab of all: the side panel hides, and the keyboard goes back to the conversation.
    await userEvent.keyboard('{Delete}');
    await expect.poll(() => document.querySelector('.side-panel')).toBeNull();
    await expect.poll(() => document.activeElement).toBe(conversation());
  });

  it('never lets a key held to close the last tab repeat into the conversation', async () => {
    await sessionWithTabs('changes');
    const heard: string[] = [];
    conversation()?.addEventListener(
      'keydown',
      (event) => heard.push(event.repeat ? `${event.key} repeat` : event.key),
      true,
    );

    tab('Changes').element().focus();
    await holdKey('Backspace');
    await expect.poll(() => document.activeElement).toBe(conversation());
    await holdKey('Backspace');
    await holdKey('Backspace');
    await releaseKey('Backspace');
    // Pressed again, the key is the person's: the terminal sends it to the CLI.
    await userEvent.keyboard('{Backspace}');
    expect(heard).toEqual(['Backspace']);
    await frames();
    await expect
      .poll(() =>
        fake
          .calls('terminalAPI', 'sendInput')
          .map(([, data]) => data)
          .join(''),
      )
      .toBe('\x7f');
  });
});
