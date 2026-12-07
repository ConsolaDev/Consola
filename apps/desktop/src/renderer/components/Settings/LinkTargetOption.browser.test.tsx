/**
 * Settings → Browser links → Open links in (`LinkTargetOption`): the default
 * browser until the person picks Consola, which goes to main and comes back on
 * its push; a reset button after the label while the choice is not the default,
 * which puts it back and hands the keyboard to the list.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fake } from '../../testing/bridge';
import { renderSettings } from '../../testing/mount';

const list = () => page.getByRole('combobox', { name: 'Open links in' });
const reset = () => page.getByRole('button', { name: 'Reset link target to default' });

it('opens links in the default browser until the person picks Consola, and resets to it', async () => {
  await renderSettings({ section: 'appBrowser' });
  await expect.element(list()).toHaveDisplayValue('Your default browser');
  await expect
    .element(list())
    .toHaveAccessibleDescription(/Hold ⌘, Ctrl, Shift or Alt while you click a link/);
  expect(reset().query()).toBeNull();

  await userEvent.selectOptions(list(), 'Consola');
  expect(fake.calls('preferencesAPI', 'setLinkTarget')).toEqual([['consola']]);
  await expect.element(list()).toHaveDisplayValue('Consola');
  await expect.element(reset()).toBeVisible();

  await userEvent.click(reset());
  expect(fake.calls('preferencesAPI', 'setLinkTarget')).toEqual([['consola'], ['system']]);
  await expect.element(list()).toHaveDisplayValue('Your default browser');
  await expect.element(list()).toHaveFocus();
  expect(reset().query()).toBeNull();
});

it('shows a stored choice of Consola with its reset', async () => {
  const preferences = { ...fake.world.preferences, linkTarget: 'consola' as const };
  await renderSettings({ section: 'appBrowser', world: { preferences } });
  await expect.element(list()).toHaveDisplayValue('Consola');
  await expect.element(reset()).toBeVisible();
});
