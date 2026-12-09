/**
 * Settings › Browser (`BrowserSection`): what a new tab starts with (viewport, zoom, appearance)
 * is folded under Advanced, closed as the page opens, as t3code's Browser page folds it; the
 * rows above it stay in sight.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { renderSettings } from '../../testing/mount';

const advanced = () => page.getByRole('button', { name: 'Advanced', exact: true });
const FOLDED = ['Default browser viewport', 'Default browser zoom', 'Default browser appearance'];

it('folds the new tab defaults under Advanced, closed until the person opens it', async () => {
  await renderSettings({ section: 'appBrowser' });
  await expect.element(page.getByRole('combobox', { name: 'Open links in' })).toBeVisible();
  await expect.element(advanced()).toHaveAttribute('aria-expanded', 'false');
  for (const name of FOLDED) expect(page.getByRole('combobox', { name }).query()).toBeNull();

  await userEvent.click(advanced());
  await expect.element(advanced()).toHaveAttribute('aria-expanded', 'true');
  for (const name of FOLDED) {
    await expect.element(page.getByRole('combobox', { name })).toBeVisible();
  }

  await userEvent.click(advanced());
  await expect.element(advanced()).toHaveAttribute('aria-expanded', 'false');
  for (const name of FOLDED) expect(page.getByRole('combobox', { name }).query()).toBeNull();
});
