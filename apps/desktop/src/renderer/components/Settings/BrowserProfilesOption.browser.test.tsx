/**
 * Settings → Browser → Browser profiles (`BrowserProfilesOption`): every
 * profile but Incognito, Default marked as the default; "Add profile" makes a
 * blank one main names; a person's profile is renamed in place; a row's menu
 * makes it the default, clears its data, and removes it once the person has
 * said yes. Each change goes to main and comes back on its push.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { useToastStore } from '../../stores/toastStore';
import { fake } from '../../testing/bridge';
import { renderSettings } from '../../testing/mount';

const list = () => page.getByRole('list', { name: 'Browser profiles' });
const rows = () => list().getByRole('listitem');
const add = () => page.getByRole('button', { name: 'Add profile' });
const options = (name: string) =>
  page.getByRole('button', { name: `${name} options`, exact: true });
const rename = (name: string) => page.getByRole('textbox', { name: `Rename ${name}`, exact: true });

it('adds, renames, makes default and removes a profile, asking before it removes', async () => {
  await renderSettings({ section: 'appBrowser' });
  await expect
    .element(list())
    .toHaveAccessibleDescription(
      'Profiles separate cookies and logins. Incognito data is cleared when the app closes.',
    );
  // Incognito is always there, never listed; Default is the default.
  await expect.poll(() => rows().all().length).toBe(1);
  await expect.element(rows().first()).toHaveTextContent('DefaultDefault');

  await userEvent.click(add());
  await userEvent.click(add());
  expect(fake.calls('preferencesAPI', 'addBrowserProfile')).toHaveLength(2);
  await expect.element(rename('New profile')).toHaveValue('New profile');
  await expect.element(rename('New profile 2')).toHaveValue('New profile 2');

  await userEvent.clear(rename('New profile'));
  await userEvent.type(rename('New profile'), 'Work{Enter}');
  await expect.element(rename('Work')).toHaveValue('Work');
  const [{ id: workId }] = fake.world.preferences.browserProfiles;
  expect(fake.calls('preferencesAPI', 'renameBrowserProfile')).toEqual([[workId, 'Work']]);

  await userEvent.click(options('Work'));
  await userEvent.click(page.getByRole('menuitem', { name: 'Set as default' }));
  expect(fake.calls('preferencesAPI', 'setBrowserDefaultProfile')).toEqual([[workId]]);
  // The badge moves to the default; it is no longer offered on that row.
  await expect.element(rows().nth(1).getByText('Default', { exact: true })).toBeVisible();
  await expect
    .poll(() => rows().first().getByText('Default', { exact: true }).all().length)
    .toBe(1);
  await userEvent.click(options('Work'));
  await expect
    .element(page.getByRole('menuitem', { name: 'Set as default' }))
    .toHaveAttribute('aria-disabled', 'true');
  await userEvent.click(page.getByRole('menuitem', { name: 'Remove profile and data' }));

  // Asked first: Cancel keeps it.
  const question = page.getByRole('dialog', { name: 'Remove “Work”?' });
  await expect
    .element(question)
    .toHaveTextContent(/Its cookies and logins are deleted in every workspace/);
  await userEvent.click(question.getByRole('button', { name: 'Cancel' }));
  expect(fake.calls('preferencesAPI', 'removeBrowserProfile')).toEqual([]);
  await expect.element(rename('Work')).toBeVisible();

  await userEvent.click(options('Work'));
  await userEvent.click(page.getByRole('menuitem', { name: 'Remove profile and data' }));
  await userEvent.click(question.getByRole('button', { name: 'Remove profile' }));
  expect(fake.calls('preferencesAPI', 'removeBrowserProfile')).toEqual([[workId]]);
  await expect.poll(() => rows().all().length).toBe(2);
  expect(rename('Work').query()).toBeNull();
  // Default is the default again.
  await expect.element(rows().first()).toHaveTextContent('DefaultDefault');
});

it('clears Default’s data without asking, never removes it, and says when a removal failed', async () => {
  const work = { id: 'work-1', name: 'Work', kind: 'persistent' as const };
  const preferences = { ...fake.world.preferences, browserProfiles: [work] };
  await renderSettings({ section: 'appBrowser', world: { preferences } });

  await userEvent.click(options('Default'));
  await expect
    .element(page.getByRole('menuitem', { name: 'Clear cookies and cache' }))
    .toBeVisible();
  expect(page.getByRole('menuitem', { name: 'Remove profile and data' }).query()).toBeNull();
  // Clearing asks nothing: its pages stay open, and it says when it is done.
  await userEvent.click(page.getByRole('menuitem', { name: 'Clear cookies and cache' }));
  expect(fake.calls('preferencesAPI', 'clearBrowserProfileData')).toEqual([['default']]);
  await expect
    .poll(() => useToastStore.getState().toasts.map((toast) => toast.message))
    .toEqual(['Cleared Default’s cookies and cache']);

  fake.script('preferencesAPI', {
    removeBrowserProfile: async () => {
      throw new Error("Error invoking remote method 'x': Error: disk full");
    },
  });
  await userEvent.click(options('Work'));
  await userEvent.click(page.getByRole('menuitem', { name: 'Remove profile and data' }));
  const question = page.getByRole('dialog', { name: 'Remove “Work”?' });
  await userEvent.click(question.getByRole('button', { name: 'Remove profile' }));
  await expect.element(question).toHaveTextContent(/Profile data could not be deleted. Try again./);
  // The question stays, to be tried again, and the profile with it.
  await userEvent.click(question.getByRole('button', { name: 'Cancel' }));
  await expect.element(rename('Work')).toBeVisible();
});

it('stops adding at the cap of 24', async () => {
  const browserProfiles = Array.from({ length: 24 }, (_, index) => ({
    id: `p-${index}`,
    name: `Profile ${index}`,
    kind: 'persistent' as const,
  }));
  const preferences = { ...fake.world.preferences, browserProfiles };
  await renderSettings({ section: 'appBrowser', world: { preferences } });
  await expect.element(add()).toBeDisabled();
});
