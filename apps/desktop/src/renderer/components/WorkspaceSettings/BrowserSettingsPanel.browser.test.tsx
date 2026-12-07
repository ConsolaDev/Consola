/**
 * The workspace's Browser page (`BrowserSettingsPanel`): its agents' access
 * follows the app's setting, which the choice says, until the person picks On
 * or Off; Inherit removes the workspace's answer again. Each choice goes to
 * main as the workspace's `browserAgentAccess` and comes back on its push.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fake } from '../../testing/bridge';
import { workspaceWithSessions } from '../../testing/builders';
import { renderSettings } from '../../testing/mount';
import type { MountSeed } from '../../testing/mount';

/**
 * Settings, on the workspace's Browser page. The dialog closes a workspace
 * page as the window's session settles on mount, so it opens on the app's
 * Browser page and the person moves to the workspace's, as they would.
 */
async function renderWorkspaceBrowser(options: MountSeed = {}) {
  const mounted = await renderSettings({ ...options, section: 'appBrowser' });
  await userEvent.click(
    page
      .getByRole('group', { name: /^Workspace/ })
      .getByRole('button', { name: 'Browser', exact: true }),
  );
  return mounted;
}

const group = () => page.getByRole('radiogroup', { name: 'Agent browser access' });
const choice = (name: RegExp) => group().getByRole('radio', { name });
const INHERIT = /^Inherit/;
const ON = /^On/;
const OFF = /^Off/;

it("follows the app's setting, saying what it is, until the person picks On or Off", async () => {
  const mounted = await renderWorkspaceBrowser();
  await expect.element(choice(INHERIT)).toHaveAttribute('aria-checked', 'true');
  await expect
    .element(choice(INHERIT))
    .toHaveTextContent('Use Agent browser access in Settings → Browser, which is on.');
  await expect.element(choice(ON)).toHaveAttribute('aria-checked', 'false');
  await expect.element(choice(OFF)).toHaveAttribute('aria-checked', 'false');

  await userEvent.click(choice(OFF));
  expect(fake.calls('workspaceAPI', 'updateWorkspace')).toEqual([
    [mounted.workspaceId, { browserAgentAccess: 'off' }],
  ]);
  await expect.element(choice(OFF)).toHaveAttribute('aria-checked', 'true');
  await expect.element(choice(INHERIT)).toHaveAttribute('aria-checked', 'false');

  await userEvent.click(choice(ON));
  expect(fake.calls('workspaceAPI', 'updateWorkspace').at(-1)).toEqual([
    mounted.workspaceId,
    { browserAgentAccess: 'on' },
  ]);
  await expect.element(choice(ON)).toHaveAttribute('aria-checked', 'true');
  expect(mounted.workspace().browserAgentAccess).toBe('on');

  // Inherit removes the workspace's answer, so it follows the app again.
  await userEvent.click(choice(INHERIT));
  const last = fake.calls('workspaceAPI', 'updateWorkspace').at(-1);
  expect(last?.[1]).toEqual({ browserAgentAccess: undefined });
  expect(last?.[1] && 'browserAgentAccess' in last[1]).toBe(true);
  await expect.element(choice(INHERIT)).toHaveAttribute('aria-checked', 'true');

  // Picking what is already picked writes nothing.
  await userEvent.click(choice(INHERIT));
  expect(fake.calls('workspaceAPI', 'updateWorkspace')).toHaveLength(3);
});

it("says the app's setting is off, and follows it as it changes", async () => {
  const preferences = { ...fake.world.preferences, agentBrowserAccess: false };
  await renderWorkspaceBrowser({ world: { preferences } });
  await expect
    .element(choice(INHERIT))
    .toHaveTextContent('Use Agent browser access in Settings → Browser, which is off.');
  // Another window turns the app's setting on; main pushes it to every window.
  fake.world.preferences.agentBrowserAccess = true;
  fake.emit('preferencesAPI', 'onChanged', structuredClone(fake.world.preferences));
  await expect.element(choice(INHERIT)).toHaveTextContent('which is on.');
});

it("shows a workspace's own answer", async () => {
  const workspace = workspaceWithSessions([{}], { browserAgentAccess: 'off' });
  await renderWorkspaceBrowser({ world: { workspaces: [workspace] } });
  await expect.element(choice(OFF)).toHaveAttribute('aria-checked', 'true');
  await expect.element(choice(INHERIT)).toHaveAttribute('aria-checked', 'false');
});
