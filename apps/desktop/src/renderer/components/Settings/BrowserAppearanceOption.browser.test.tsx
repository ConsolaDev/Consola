/**
 * Settings → Browser → Default browser appearance (`BrowserAppearanceOption`):
 * System until the person picks Light or Dark, which goes to main and comes
 * back on its push; a reset button after the label while the choice is not
 * System, which puts it back and hands the keyboard to the list.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fake } from '../../testing/bridge';
import { renderSettings } from '../../testing/mount';

/** Settings › Browser folds what a new tab starts with under Advanced. */
const openAdvanced = () =>
  userEvent.click(page.getByRole('button', { name: 'Advanced', exact: true }));

const list = () => page.getByRole('combobox', { name: 'Default browser appearance' });
const reset = () =>
  page.getByRole('button', { name: 'Reset default browser appearance to default' });

it('tells new tabs’ pages the computer’s scheme until the person picks one, and resets to it', async () => {
  await renderSettings({ section: 'appBrowser' });
  await openAdvanced();
  await expect.element(list()).toHaveDisplayValue('System');
  await expect
    .element(list())
    .toHaveAccessibleDescription(/colour scheme pages in new browser tabs are told to prefer/);
  expect(reset().query()).toBeNull();

  await userEvent.selectOptions(list(), 'Dark');
  expect(fake.calls('preferencesAPI', 'setBrowserDefaultAppearance')).toEqual([['dark']]);
  await expect.element(list()).toHaveDisplayValue('Dark');
  await expect.element(reset()).toBeVisible();

  await userEvent.selectOptions(list(), 'Light');
  await expect.element(list()).toHaveDisplayValue('Light');

  await userEvent.click(reset());
  expect(fake.calls('preferencesAPI', 'setBrowserDefaultAppearance')).toEqual([
    ['dark'],
    ['light'],
    ['system'],
  ]);
  await expect.element(list()).toHaveDisplayValue('System');
  await expect.element(list()).toHaveFocus();
  expect(reset().query()).toBeNull();
});

it('shows a stored appearance with its reset', async () => {
  const preferences = { ...fake.world.preferences, browserDefaultAppearance: 'dark' as const };
  await renderSettings({ section: 'appBrowser', world: { preferences } });
  await openAdvanced();
  await expect.element(list()).toHaveDisplayValue('Dark');
  await expect.element(reset()).toBeVisible();
});
