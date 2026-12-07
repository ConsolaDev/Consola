import { describe, expect, it } from 'vitest';
import { closeTarget } from './closeShortcut';
import type { CloseState } from './closeShortcut';

/**
 * A session pane with its side panel hidden, nothing else open, and the
 * keyboard outside the browser and the side panel.
 */
function state(overrides: Partial<CloseState> = {}): CloseState {
  return {
    overlay: null,
    activeSessionId: 's1',
    activePreviewTabId: null,
    shownBrowserTabId: null,
    sidePanelGroups: [],
    pressedGroupId: null,
    modalOpen: false,
    keyboard: { in: 'elsewhere' },
    ...overrides,
  };
}

/** Two groups side by side: Files in front of g1, the second terminal in front of g2. */
const twoGroups = [
  { id: 'g1', active: 'files' },
  { id: 'g2', active: 'terminal:2' },
];
const inFiles = { in: 'side-panel', groupId: 'g1', filesTab: true } as const;

describe('closeTarget', () => {
  it('closes the Inbox or Automations before anything under it', () => {
    expect(
      closeTarget(state({ overlay: 'inbox', activePreviewTabId: '/a.ts', keyboard: inFiles })),
    ).toBe('overlay');
    expect(
      closeTarget(
        state({ overlay: 'automations', activeSessionId: null, sidePanelGroups: twoGroups }),
      ),
    ).toBe('overlay');
  });

  it('closes the active preview with the keyboard in the Files tab', () => {
    expect(
      closeTarget(
        state({ activePreviewTabId: '/a.ts', sidePanelGroups: twoGroups, keyboard: inFiles }),
      ),
    ).toBe('preview-tab');
  });

  it('closes the Files tab itself with the keyboard in it and no preview open', () => {
    expect(closeTarget(state({ sidePanelGroups: twoGroups, keyboard: inFiles }))).toEqual({
      sidePanelTab: 'files',
      groupId: 'g1',
    });
  });

  it('leaves a preview alone with the keyboard outside the Files tab', () => {
    // The side panel's front tab of the group last pressed in goes instead.
    expect(
      closeTarget(
        state({ activePreviewTabId: '/a.ts', sidePanelGroups: twoGroups, pressedGroupId: 'g2' }),
      ),
    ).toEqual({ sidePanelTab: 'terminal:2', groupId: 'g2' });
    // With the side panel hidden, nothing.
    expect(closeTarget(state({ activePreviewTabId: '/a.ts' }))).toBeNull();
  });

  it('leaves tabs alone when no session pane is showing them', () => {
    expect(
      closeTarget(state({ activeSessionId: null, sidePanelGroups: twoGroups, keyboard: inFiles })),
    ).toBeNull();
  });

  it('closes nothing, and never the session, when nothing else is open', () => {
    expect(closeTarget(state())).toBeNull();
  });
});

describe('closeTarget in the side panel', () => {
  it('closes the front tab of the group the keyboard is in', () => {
    expect(
      closeTarget(
        state({
          sidePanelGroups: twoGroups,
          pressedGroupId: 'g1',
          keyboard: { in: 'side-panel', groupId: 'g2', filesTab: false },
        }),
      ),
    ).toEqual({ sidePanelTab: 'terminal:2', groupId: 'g2' });
  });

  it('else the front tab of the group last pressed in', () => {
    expect(closeTarget(state({ sidePanelGroups: twoGroups, pressedGroupId: 'g2' }))).toEqual({
      sidePanelTab: 'terminal:2',
      groupId: 'g2',
    });
  });

  it('else the first group on screen, when the pressed group is gone or none was', () => {
    expect(closeTarget(state({ sidePanelGroups: twoGroups }))).toEqual({
      sidePanelTab: 'files',
      groupId: 'g1',
    });
    expect(closeTarget(state({ sidePanelGroups: twoGroups, pressedGroupId: 'g7' }))).toEqual({
      sidePanelTab: 'files',
      groupId: 'g1',
    });
  });

  it('a group the keyboard names that is not on screen counts for nothing', () => {
    // Maximize hides g2; the keyboard cannot really be there, so the pressed group decides.
    expect(
      closeTarget(
        state({
          sidePanelGroups: [{ id: 'g1', active: 'files' }],
          keyboard: { in: 'side-panel', groupId: 'g2', filesTab: false },
        }),
      ),
    ).toEqual({ sidePanelTab: 'files', groupId: 'g1' });
  });

  it('closes the "+" list as a tab, and nothing in a group with no tab', () => {
    expect(closeTarget(state({ sidePanelGroups: [{ id: 'g1', active: 'new-tab' }] }))).toEqual({
      sidePanelTab: 'new-tab',
      groupId: 'g1',
    });
    expect(closeTarget(state({ sidePanelGroups: [{ id: 'g1', active: null }] }))).toBeNull();
  });
});

describe('closeTarget under a modal dialog', () => {
  it('closes no side panel tab behind Settings, the palette or a confirmation', () => {
    // The keyboard is in the dialog, so no group holds it; the pressed group would decide.
    expect(
      closeTarget(state({ sidePanelGroups: twoGroups, pressedGroupId: 'g2', modalOpen: true })),
    ).toBeNull();
    expect(closeTarget(state({ sidePanelGroups: twoGroups, modalOpen: true }))).toBeNull();
  });

  it('closes no preview and no page behind one, a page’s forwarded ⌘W included', () => {
    expect(
      closeTarget(
        state({
          activePreviewTabId: '/a.ts',
          sidePanelGroups: twoGroups,
          keyboard: inFiles,
          modalOpen: true,
        }),
      ),
    ).toBeNull();
    expect(
      closeTarget(
        state({
          shownBrowserTabId: 'tab-b',
          sidePanelGroups: [{ id: 'g1', active: 'browser' }],
          keyboard: { in: 'page', tabId: 'tab-b' },
          modalOpen: true,
        }),
      ),
    ).toBeNull();
  });

  it('still closes the Inbox or Automations, as it always has', () => {
    expect(closeTarget(state({ overlay: 'inbox', modalOpen: true }))).toBe('overlay');
  });
});

describe('closeTarget with the browser', () => {
  it('closes the page the keyboard is in, before the preview and the side panel’s tabs', () => {
    expect(
      closeTarget(
        state({
          shownBrowserTabId: 'tab-b',
          activePreviewTabId: '/a.ts',
          sidePanelGroups: [{ id: 'g1', active: 'browser' }],
          keyboard: { in: 'page', tabId: 'tab-b' },
        }),
      ),
    ).toBe('browser-tab');
  });

  it('closes the shown tab from the panel’s toolbar or tab strip', () => {
    expect(
      closeTarget(
        state({
          shownBrowserTabId: 'tab-b',
          sidePanelGroups: [{ id: 'g1', active: 'browser' }],
          keyboard: { in: 'browser-panel' },
        }),
      ),
    ).toBe('browser-tab');
  });

  it('closes the shown tab from a page main has not bound to its tab yet', () => {
    expect(
      closeTarget(state({ shownBrowserTabId: 'tab-b', keyboard: { in: 'page', tabId: null } })),
    ).toBe('browser-tab');
  });

  it('never closes a page the keyboard is not in', () => {
    // The keyboard in the terminal, or anywhere else: the side panel's front tab goes.
    expect(
      closeTarget(
        state({ shownBrowserTabId: 'tab-b', sidePanelGroups: [{ id: 'g1', active: 'browser' }] }),
      ),
    ).toEqual({ sidePanelTab: 'browser', groupId: 'g1' });
    expect(closeTarget(state({ shownBrowserTabId: 'tab-b' }))).toBeNull();
    // A page that is not the one showing is not the browser beside the session.
    expect(
      closeTarget(state({ shownBrowserTabId: 'tab-b', keyboard: { in: 'page', tabId: 'tab-a' } })),
    ).toBeNull();
  });

  it('closes the Inbox or Automations first, wherever the keyboard is', () => {
    expect(
      closeTarget(
        state({
          overlay: 'inbox',
          shownBrowserTabId: 'tab-b',
          keyboard: { in: 'page', tabId: 'tab-b' },
        }),
      ),
    ).toBe('overlay');
  });

  it('closes nothing from the panel once its last page is gone: not the Browser tab, nor the next', () => {
    // A run of ⌘W in the browser ends with the browser's pages.
    expect(
      closeTarget(
        state({
          activePreviewTabId: '/a.ts',
          sidePanelGroups: [{ id: 'g1', active: 'browser' }],
          keyboard: { in: 'browser-panel' },
        }),
      ),
    ).toBeNull();
  });

  it('closes no browser tab without a session pane', () => {
    expect(
      closeTarget(
        state({
          activeSessionId: null,
          shownBrowserTabId: 'tab-b',
          keyboard: { in: 'page', tabId: 'tab-b' },
        }),
      ),
    ).toBeNull();
  });
});
