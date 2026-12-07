import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

import { openTerminalLink } from './terminalLinks';

const click = (init: Partial<MouseEvent> = {}) => ({ button: 0, ...init }) as MouseEvent;

describe('openTerminalLink', () => {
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

  it('hands the URL itself to window.open for the default browser, so the window-open handler in main can forward it', () => {
    // xterm's own activation opens a blank window first and assigns the URL
    // afterwards; the handler only ever sees "about:blank" and denies it.
    openTerminalLink('session-1', click(), 'http://localhost:5173/');
    expect(windowOpen).toHaveBeenCalledTimes(1);
    expect(windowOpen).toHaveBeenCalledWith('http://localhost:5173/', '_blank');
    expect(open).not.toHaveBeenCalled();
    expect(openKind).not.toHaveBeenCalled();
  });

  it('opens a link in the session browser and its tab once the person chose Consola, local or not', () => {
    linkTarget = 'consola';
    openTerminalLink('session-1', click(), 'http://localhost:5173/');
    expect(open).toHaveBeenCalledWith('session-1', 'http://localhost:5173/');
    expect(openKind).toHaveBeenCalledWith('session-1', 'browser');
    openTerminalLink('session-1', click(), 'https://github.com/example/repo/pull/1');
    expect(open).toHaveBeenLastCalledWith('session-1', 'https://github.com/example/repo/pull/1');
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it('sends the link to the default browser for ⌘, Ctrl, Shift, Alt or a middle-click, even under Consola', () => {
    linkTarget = 'consola';
    const clicks = [
      click({ metaKey: true }),
      click({ ctrlKey: true }),
      click({ shiftKey: true }),
      click({ altKey: true }),
      click({ button: 1 }),
    ];
    for (const each of clicks) openTerminalLink('session-1', each, 'http://localhost:5173/');
    expect(windowOpen).toHaveBeenCalledTimes(clicks.length);
    expect(windowOpen).toHaveBeenCalledWith('http://localhost:5173/', '_blank');
    expect(open).not.toHaveBeenCalled();
    expect(openKind).not.toHaveBeenCalled();
  });

  it('follows the choice in the preferences at the moment of the click', () => {
    linkTarget = 'consola';
    openTerminalLink('session-1', click(), 'https://example.com/');
    expect(open).toHaveBeenCalledWith('session-1', 'https://example.com/');
    linkTarget = 'system';
    openTerminalLink('session-1', click(), 'https://example.com/');
    expect(windowOpen).toHaveBeenCalledWith('https://example.com/', '_blank');
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('never puts a link that is not a web page into the browser', () => {
    linkTarget = 'consola';
    openTerminalLink('session-1', click(), 'mailto:someone@example.com');
    expect(open).not.toHaveBeenCalled();
    expect(windowOpen).toHaveBeenCalledWith('mailto:someone@example.com', '_blank');
  });
});
