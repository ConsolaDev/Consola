/**
 * The session pane's layout, by the app's own CSS and react-resizable-panels
 * in a real page (`infoPanel/stepAside.ts`): with the side panel open on a
 * pane too narrow for the conversation and both panels, the info panel steps
 * aside, and is back once the pane has room; while all three show, the
 * conversation keeps its 60 columns; and the separators are as wide as the
 * rule reckons them. The rule's arithmetic is `stepAside.test.ts`'s; this is
 * what only a laid-out page can show.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import {
  CONVERSATION_ROOM_PX,
  INFO_PANEL_ROOM_PX,
  PANEL_SEPARATOR_PX,
} from '../../infoPanel/stepAside';
import { useSidePanelStore } from '../../stores/sidePanelStore';
import { renderContentView } from '../../testing/mount';
import { frames } from '../../testing/render';

/** The window the browser project opens (`vitest.config.ts`). */
const WINDOW = { width: 1280, height: 800 };
/** The workspace rail beside the pane, the side bar hidden (`.layout`). */
const RAIL_PX = 56;

const width = (selector: string) =>
  document.querySelector(selector)?.getBoundingClientRect().width ?? 0;
const terminal = '[data-conversation-terminal] .xterm';
const shown = (selector: string) => () => document.querySelector(selector) !== null;

afterEach(async () => {
  await page.viewport(WINDOW.width, WINDOW.height);
});

describe('the session pane', () => {
  it('lets the info panel step aside for the side panel on a narrow pane, and back with room', async () => {
    const { sessionId } = await renderContentView();
    await expect.poll(shown(terminal)).toBe(true);
    expect(width('.workspace-view-content')).toBe(WINDOW.width - RAIL_PX);
    expect(WINDOW.width - RAIL_PX).toBeGreaterThanOrEqual(INFO_PANEL_ROOM_PX);

    useSidePanelStore.getState().openKind(sessionId, 'changes');
    await expect.poll(shown('.side-panel')).toBe(true);
    await expect.poll(shown('.info-panel')).toBe(true);
    const held = document.querySelector(terminal);

    // One pixel short of the room for all three: it steps aside.
    await page.viewport(INFO_PANEL_ROOM_PX + RAIL_PX - 1, WINDOW.height);
    await expect.poll(shown('.info-panel')).toBe(false);
    expect(useSidePanelStore.getState().infoVisible).toBe(true);

    // Exactly the room: it is back, and the conversation was never replaced.
    await page.viewport(INFO_PANEL_ROOM_PX + RAIL_PX, WINDOW.height);
    await expect.poll(shown('.info-panel')).toBe(true);
    expect(document.querySelector(terminal)).toBe(held);
  });

  it('keeps the conversation’s 60 columns while both panels show beside it', async () => {
    const { sessionId } = await renderContentView();
    await expect.poll(shown(terminal)).toBe(true);
    useSidePanelStore.getState().openKind(sessionId, 'changes');
    await expect.poll(shown('.info-panel')).toBe(true);
    await expect.poll(shown('.side-panel')).toBe(true);
    await frames();
    // The side panel's default share would leave the conversation less: the panels give way.
    await expect
      .poll(() => width('[data-conversation-terminal]'))
      .toBeGreaterThanOrEqual(CONVERSATION_ROOM_PX - 1);
  });

  it('draws each separator as wide as the rule reckons it', async () => {
    const { sessionId } = await renderContentView();
    useSidePanelStore.getState().openKind(sessionId, 'changes');
    await expect.poll(() => document.querySelectorAll('.resize-handle').length).toBe(2);
    for (const separator of document.querySelectorAll('.resize-handle')) {
      expect(separator.getBoundingClientRect().width).toBe(PANEL_SEPARATOR_PX);
    }
  });
});
