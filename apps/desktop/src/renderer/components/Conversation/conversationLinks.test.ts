import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkClick } from '@consola/conversation-ui';
import type { LinkTarget } from '../../../shared/browser';

const open = vi.fn();
const openKind = vi.fn();
let linkTarget: LinkTarget = 'system';

vi.mock('../../services/browserBridge', () => ({
  browserBridge: { open: (...args: unknown[]) => open(...args) },
}));
vi.mock('../../stores/preferencesStore', () => ({
  usePreferencesStore: { getState: () => ({ linkTarget }) },
}));
vi.mock('../../stores/sidePanelStore', () => ({
  useSidePanelStore: { getState: () => ({ openKind }) },
}));

import {
  conversationLinkHandler,
  conversationLinkMenu,
  openConversationLink,
} from './conversationLinks';

const click = (held: Partial<LinkClick> = {}): LinkClick => ({
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  button: 0,
  ...held,
});

describe('openConversationLink', () => {
  beforeEach(() => {
    linkTarget = 'system';
    open.mockReset().mockResolvedValue({ id: 'tab' });
    openKind.mockReset();
  });

  it('leaves a link to the default browser by default, opening nothing itself', () => {
    expect(openConversationLink('session-1', 'https://example.com/', click())).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(openKind).not.toHaveBeenCalled();
  });

  it("opens a plain click in the session's Browser tab once the person chose Consola", () => {
    linkTarget = 'consola';
    expect(openConversationLink('session-1', 'https://example.com/', click())).toBe(true);
    expect(openKind).toHaveBeenCalledWith('session-1', 'browser');
    expect(open).toHaveBeenCalledWith('session-1', 'https://example.com/');
  });

  it('leaves ⌘, Ctrl, Shift, Alt or a middle-click to the default browser, even under Consola', () => {
    linkTarget = 'consola';
    const clicks = [
      click({ metaKey: true }),
      click({ ctrlKey: true }),
      click({ shiftKey: true }),
      click({ altKey: true }),
      click({ button: 1 }),
    ];
    for (const each of clicks) {
      expect(openConversationLink('session-1', 'https://example.com/', each)).toBe(false);
    }
    expect(open).not.toHaveBeenCalled();
    expect(openKind).not.toHaveBeenCalled();
  });

  it('follows the choice in the preferences at the moment of the click', () => {
    const openLink = conversationLinkHandler('session-2');
    linkTarget = 'consola';
    expect(openLink('https://example.com/', click())).toBe(true);
    linkTarget = 'system';
    expect(openLink('https://example.com/', click())).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('session-2', 'https://example.com/');
  });

  it('never puts a link that is not a web page into the browser', () => {
    linkTarget = 'consola';
    expect(openConversationLink('session-1', 'mailto:someone@example.com', click())).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('logs a page the browser could not open, and still says it took the click', async () => {
    linkTarget = 'consola';
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    open.mockRejectedValueOnce(new Error('refused'));
    expect(openConversationLink('session-1', 'https://example.com/', click())).toBe(true);
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    error.mockRestore();
  });
});

describe('conversationLinkMenu', () => {
  const windowOpen = vi.fn();

  beforeEach(() => {
    linkTarget = 'system';
    open.mockReset().mockResolvedValue({ id: 'tab' });
    openKind.mockReset();
    windowOpen.mockReset();
    vi.stubGlobal('window', { open: windowOpen });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens in the session's Browser tab from the menu, though links open in the default browser", () => {
    const menu = conversationLinkMenu('session-1');
    expect(menu.openInApp).toBeDefined();
    menu.openInApp?.('https://example.com/');
    expect(openKind).toHaveBeenCalledTimes(1);
    expect(openKind).toHaveBeenCalledWith('session-1', 'browser');
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('session-1', 'https://example.com/');
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it('opens in the default browser from the menu, though links open in Consola', () => {
    linkTarget = 'consola';
    conversationLinkMenu('session-1').openInSystem('https://example.com/');
    // The address goes to `window.open`: main's window-open handler refuses the window and hands
    // the address to the person's browser (`shell.openExternal`, `window-manager.ts`).
    expect(windowOpen).toHaveBeenCalledTimes(1);
    expect(windowOpen).toHaveBeenCalledWith(
      'https://example.com/',
      '_blank',
      'noopener,noreferrer',
    );
    expect(open).not.toHaveBeenCalled();
    expect(openKind).not.toHaveBeenCalled();
  });

  it('logs a page the Browser tab could not open', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    open.mockRejectedValueOnce(new Error('refused'));
    conversationLinkMenu('session-2').openInApp?.('https://example.com/');
    expect(openKind).toHaveBeenCalledWith('session-2', 'browser');
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    error.mockRestore();
  });
});
