/**
 * Settings → Browser → Default browser zoom (`BrowserZoomOption`): 100% until
 * the person picks another of t3code's levels, which goes to main and comes
 * back on its push; a reset button after the label while the choice is not
 * 100%, which puts it back and hands the keyboard to the list.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fake } from '../../testing/bridge';
import { renderSettings } from '../../testing/mount';

/** Settings › Browser folds what a new tab starts with under Advanced. */
const openAdvanced = () =>
  userEvent.click(page.getByRole('button', { name: 'Advanced', exact: true }));

const list = () => page.getByRole('combobox', { name: 'Default browser zoom' });
const reset = () => page.getByRole('button', { name: 'Reset default browser zoom to default' });

it('opens new tabs at 100% until the person picks another level, and resets to it', async () => {
  await renderSettings({ section: 'appBrowser' });
  await openAdvanced();
  await expect.element(list()).toHaveDisplayValue('100%');
  await expect
    .element(list())
    .toHaveAccessibleDescription(
      'Page zoom applied to new browser tabs. Each tab keeps its own zoom after that.',
    );
  expect(reset().query()).toBeNull();
  // t3code's seventeen levels, as percentages.
  const options = list().element().querySelectorAll('option');
  expect([...options].map((option) => option.textContent)).toEqual([
    '25%',
    '33%',
    '50%',
    '67%',
    '75%',
    '80%',
    '90%',
    '100%',
    '110%',
    '125%',
    '150%',
    '175%',
    '200%',
    '250%',
    '300%',
    '400%',
    '500%',
  ]);

  await userEvent.selectOptions(list(), '125%');
  expect(fake.calls('preferencesAPI', 'setBrowserDefaultZoom')).toEqual([[1.25]]);
  await expect.element(list()).toHaveDisplayValue('125%');
  await expect.element(reset()).toBeVisible();

  await userEvent.click(reset());
  expect(fake.calls('preferencesAPI', 'setBrowserDefaultZoom')).toEqual([[1.25], [1]]);
  await expect.element(list()).toHaveDisplayValue('100%');
  await expect.element(list()).toHaveFocus();
  expect(reset().query()).toBeNull();
});

it('shows a stored zoom with its reset', async () => {
  const preferences = { ...fake.world.preferences, browserDefaultZoom: 0.67 };
  await renderSettings({ section: 'appBrowser', world: { preferences } });
  await openAdvanced();
  await expect.element(list()).toHaveDisplayValue('67%');
  await expect.element(reset()).toBeVisible();
});
