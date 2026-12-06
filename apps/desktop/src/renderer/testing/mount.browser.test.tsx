import { expect, it } from 'vitest';
import { fake } from './bridge';
import { workspaceWithSessions } from './builders';
import { renderApp, renderContentView, renderSettings, renderSidebar } from './mount';

it('draws a terminal session’s pane, its terminal attached', async () => {
  const view = await renderContentView();
  await expect.poll(() => view.container.querySelector('.xterm')).not.toBeNull();
  expect(fake.calls('terminalAPI', 'create')).toHaveLength(1);
});

it('draws a conversation session’s pane over its fake conversation', async () => {
  const view = await renderContentView({
    world: { workspaces: [workspaceWithSessions([{ onMachineHost: true, hasStarted: false }])] },
  });
  await expect.poll(() => view.container.querySelector('[data-conversation-pane]')).not.toBeNull();
  expect(fake.calls('terminalAPI', 'create')).toHaveLength(0);
  expect(fake.calls('conversationAPI', 'openPort')).toHaveLength(0);
});

it('draws the sidebar', async () => {
  const view = await renderSidebar();
  await expect.poll(() => view.container.textContent).toContain('Fix the search results page');
});

it('draws Settings', async () => {
  await renderSettings({ section: 'appearance' });
  await expect.poll(() => document.querySelector('[role="dialog"]')).not.toBeNull();
});

it('draws the whole window', async () => {
  const view = await renderApp();
  await expect.poll(() => view.container.querySelector('.xterm')).not.toBeNull();
  expect(view.container.querySelector('.app-header')).not.toBeNull();
});
