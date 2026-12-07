/**
 * Settings → Browser → Agent browser access (`AgentBrowserAccessOption`): on
 * until the person turns it off, which goes to main and comes back on its
 * push; a reset button after the label while it is off, which turns it back
 * on and hands the keyboard to the switch.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fake } from '../../testing/bridge';
import { renderSettings } from '../../testing/mount';

const toggle = () => page.getByRole('switch', { name: 'Agent browser access' });
const reset = () => page.getByRole('button', { name: 'Reset agent browser access to default' });

it('lets agents use the browser until the person turns it off, and resets to on', async () => {
  await renderSettings({ section: 'appBrowser' });
  await expect.element(toggle()).toBeChecked();
  await expect
    .element(toggle())
    .toHaveAccessibleDescription(
      /Allow agents to use the shared browser\. Workspaces can override it\./,
    );
  expect(reset().query()).toBeNull();

  await userEvent.click(toggle());
  expect(fake.calls('preferencesAPI', 'setAgentBrowserAccess')).toEqual([[false]]);
  await expect.element(toggle()).not.toBeChecked();
  await expect.element(reset()).toBeVisible();

  await userEvent.click(reset());
  expect(fake.calls('preferencesAPI', 'setAgentBrowserAccess')).toEqual([[false], [true]]);
  await expect.element(toggle()).toBeChecked();
  await expect.element(toggle()).toHaveFocus();
  expect(reset().query()).toBeNull();
});

it('turns on from the label, and shows a stored off with its reset', async () => {
  const preferences = { ...fake.world.preferences, agentBrowserAccess: false };
  await renderSettings({ section: 'appBrowser', world: { preferences } });
  await expect.element(toggle()).not.toBeChecked();
  await expect.element(reset()).toBeVisible();

  await userEvent.click(page.getByText('Agent browser access', { exact: true }));
  expect(fake.calls('preferencesAPI', 'setAgentBrowserAccess')).toEqual([[true]]);
  await expect.element(toggle()).toBeChecked();
});
