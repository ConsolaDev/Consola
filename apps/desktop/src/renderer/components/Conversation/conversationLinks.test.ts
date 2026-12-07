import { beforeEach, describe, expect, it, vi } from 'vitest';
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

import { conversationLinkHandler, openConversationLink } from './conversationLinks';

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
