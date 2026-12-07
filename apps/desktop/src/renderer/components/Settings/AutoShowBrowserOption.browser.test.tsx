/**
 * Settings → Browser → Show the browser when an agent opens a page
 * (`AutoShowBrowserOption`): a switch, on until the person turns it off, which
 * goes to main and comes back on its push; a reset button after the label
 * while it is off, which turns it back on and hands the keyboard to the
 * switch.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fake } from '../../testing/bridge';
import { renderSettings } from '../../testing/mount';

const toggle = () =>
  page.getByRole('switch', { name: 'Show the browser when an agent opens a page' });
const reset = () => page.getByRole('button', { name: 'Reset auto-show browser to default' });

it('is on until the person turns it off, and resets to on', async () => {
  await renderSettings({ section: 'appBrowser' });
  await expect.element(toggle()).toBeChecked();
  await expect
    .element(toggle())
    .toHaveAccessibleDescription(
      "Bring the session's Browser tab forward when an agent opens a page, unless the agent asks not to. It never takes your keyboard.",
    );
  expect(reset().query()).toBeNull();

  await userEvent.click(toggle());
  expect(fake.calls('preferencesAPI', 'setAutoShowBrowser')).toEqual([[false]]);
  await expect.element(toggle()).not.toBeChecked();
  await expect.element(reset()).toBeVisible();

  await userEvent.click(reset());
  expect(fake.calls('preferencesAPI', 'setAutoShowBrowser')).toEqual([[false], [true]]);
  await expect.element(toggle()).toBeChecked();
  await expect.element(toggle()).toHaveFocus();
  expect(reset().query()).toBeNull();
});

it('shows a stored off with its reset, and the keyboard turns it on', async () => {
  const preferences = { ...fake.world.preferences, autoShowBrowser: false };
  await renderSettings({ section: 'appBrowser', world: { preferences } });
  await expect.element(toggle()).not.toBeChecked();
  await expect.element(reset()).toBeVisible();

  toggle().element().focus();
  await userEvent.keyboard(' ');
  expect(fake.calls('preferencesAPI', 'setAutoShowBrowser')).toEqual([[true]]);
  await expect.element(toggle()).toBeChecked();
  expect(reset().query()).toBeNull();
});
