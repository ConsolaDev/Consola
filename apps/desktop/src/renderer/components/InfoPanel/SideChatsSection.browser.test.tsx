/**
 * The info panel's Side chats section (`docs/side-panel.md`, "The Info Panel States Facts"): there only while
 * the session's conversation has side chats, a row each, and a row chooses its side chat and opens
 * the side panel's Side chats tab on it.
 */
import { ThreadId } from '@consola/conversation';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { isInFront } from '../../sidePanel/layout';
import { layoutOf, useSidePanelStore } from '../../stores/sidePanelStore';
import { workspaceWithSessions } from '../../testing/builders';
import { renderContentView } from '../../testing/mount';

const MUTEX = ThreadId.make('thread-side-mutex');
const FLAG = ThreadId.make('thread-side-flag');
const SIDE_CHATS = [
  { threadId: MUTEX, title: 'Why a mutex?', createdAt: '2026-12-08T09:00:00.000Z' },
  { threadId: FLAG, title: 'Rename the flag', createdAt: '2026-12-08T09:05:00.000Z' },
];

const section = () => document.querySelector('.info-section[data-section="side-chats"]');
const rows = () =>
  Array.from(section()?.querySelectorAll('.info-row-label') ?? [], (row) => row.textContent);

/** A conversation session's pane, and the fake conversation the window holds for it. */
async function renderConversation() {
  const view = await renderContentView({
    world: { workspaces: [workspaceWithSessions([{ onMachineHost: true, hasStarted: false }])] },
  });
  const sessionId = view.session().id;
  const conversation = view.conversations.get(sessionId);
  if (!conversation) throw new Error('The window holds no conversation for the session.');
  await expect.poll(() => document.querySelector('.info-panel')).not.toBeNull();
  return { sessionId, conversation };
}

describe('the info panel’s Side chats section', () => {
  it('is there only while the conversation has side chats, a row each, oldest first', async () => {
    const { conversation } = await renderConversation();
    expect(section()).toBeNull();

    conversation.setView({ sideChats: SIDE_CHATS });
    await expect.poll(rows).toEqual(['Why a mutex?', 'Rename the flag']);
    expect(section()?.querySelector('.info-section-note')?.textContent).toContain('2');

    conversation.setView({ sideChats: [] });
    await expect.poll(section).toBeNull();
  });

  it('opens the Side chats tab on the side chat whose row is pressed', async () => {
    const { sessionId, conversation } = await renderConversation();
    conversation.setView({ sideChats: SIDE_CHATS });

    await page.getByRole('button', { name: 'Why a mutex?. Open Side chats' }).click();

    // Not the newest, which the tab would show with nothing chosen.
    expect(conversation.view().selectedSideChat).toBe(MUTEX);
    expect(isInFront(layoutOf(useSidePanelStore.getState(), sessionId), 'side-chats')).toBe(true);
  });
});
