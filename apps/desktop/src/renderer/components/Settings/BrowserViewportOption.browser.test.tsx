/**
 * Settings → Browser → Default browser viewport (`BrowserViewportOption`):
 * Fill panel until the person picks Responsive or a device, which goes to
 * main and comes back on its push; a size's width and height, kept as the
 * keyboard leaves a field, with rotate beside them; and a reset after the
 * label while the choice is not the default.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fake } from '../../testing/bridge';
import { renderSettings } from '../../testing/mount';

/** Settings › Browser folds what a new tab starts with under Advanced. */
const openAdvanced = () =>
  userEvent.click(page.getByRole('button', { name: 'Advanced', exact: true }));

const list = () => page.getByRole('combobox', { name: 'Default browser viewport' });
const reset = () => page.getByRole('button', { name: 'Reset default browser viewport to default' });
const width = () => page.getByRole('spinbutton', { name: 'Default viewport width' });
const height = () => page.getByRole('spinbutton', { name: 'Default viewport height' });
const saved = () =>
  fake.calls('preferencesAPI', 'setBrowserDefaultViewport').map(([viewport]) => viewport);

it('fills the panel until the person picks a device, and resets to it', async () => {
  await renderSettings({ section: 'appBrowser' });
  await openAdvanced();
  await expect.element(list()).toHaveDisplayValue('Fill panel');
  await expect
    .element(list())
    .toHaveAccessibleDescription(
      'Tab size for you and agents. Fill fits the panel; other sizes show the device toolbar.',
    );
  expect(reset().query()).toBeNull();
  expect(width().query()).toBeNull();

  await userEvent.selectOptions(list(), 'iPhone SE');
  expect(saved()).toEqual([{ kind: 'preset', width: 375, height: 667, presetId: 'iphone-se' }]);
  await expect.element(list()).toHaveDisplayValue('iPhone SE');
  await expect.element(width()).toHaveValue(375);
  await expect.element(height()).toHaveValue(667);
  await expect.element(reset()).toBeVisible();

  await userEvent.click(reset());
  expect(saved().at(-1)).toEqual({ kind: 'fill' });
  await expect.element(list()).toHaveDisplayValue('Fill panel');
  await expect.element(list()).toHaveFocus();
  expect(reset().query()).toBeNull();
});

it('starts Responsive at 1280 × 800, keeps a typed side as the keyboard leaves it, and rotates', async () => {
  await renderSettings({ section: 'appBrowser' });
  await openAdvanced();
  await userEvent.selectOptions(list(), 'Responsive');
  expect(saved()).toEqual([{ kind: 'freeform', width: 1280, height: 800 }]);
  await expect.element(width()).toHaveValue(1280);

  await userEvent.clear(width());
  await userEvent.type(width(), '1440');
  expect(saved()).toHaveLength(1);
  await userEvent.click(height());
  expect(saved().at(-1)).toEqual({ kind: 'freeform', width: 1440, height: 800 });

  // A side out of bounds is not kept, and the field shows the held one again.
  await userEvent.clear(height());
  await userEvent.type(height(), '100{Enter}');
  await expect.element(height()).toHaveValue(800);
  expect(saved()).toHaveLength(2);

  await userEvent.click(page.getByRole('button', { name: 'Rotate to portrait' }));
  expect(saved().at(-1)).toEqual({ kind: 'freeform', width: 800, height: 1440 });
  await expect.element(width()).toHaveValue(800);
  await expect.element(height()).toHaveValue(1440);
  await expect.element(page.getByRole('button', { name: 'Rotate to landscape' })).toBeVisible();
});

it('shows a stored device, turned on its side, with its reset', async () => {
  const preferences = {
    ...fake.world.preferences,
    browserDefaultViewport: {
      kind: 'preset' as const,
      width: 915,
      height: 412,
      presetId: 'pixel-7' as const,
    },
  };
  await renderSettings({ section: 'appBrowser', world: { preferences } });
  await openAdvanced();
  await expect.element(list()).toHaveDisplayValue('Pixel 7');
  await expect.element(width()).toHaveValue(915);
  await expect.element(height()).toHaveValue(412);
  await expect.element(reset()).toBeVisible();
});
