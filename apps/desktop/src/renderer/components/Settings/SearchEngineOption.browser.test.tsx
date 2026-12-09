/**
 * Settings → Browser → Search engine (`SearchEngineOption`): DuckDuckGo until
 * the person picks another, which goes to main and comes back on its push.
 * Custom brings a field for their own search URL, saved on Enter or as it
 * loses the keyboard, with a warning until it is valid; the URL stays when
 * they switch away, so switching back restores it. A reset button follows the
 * label while either differs from the default, puts both back and hands the
 * keyboard to the list.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fake } from '../../testing/bridge';
import { renderSettings } from '../../testing/mount';

const list = () => page.getByRole('combobox', { name: 'Search engine' });
const reset = () => page.getByRole('button', { name: 'Reset search engine to default' });
const field = () => page.getByRole('textbox', { name: 'Custom search URL' });
const WARNING = 'Enter an http or https URL containing %s. Searches use DuckDuckGo until then.';
const warning = () => page.getByText(WARNING);

it("searches DuckDuckGo until the person picks another of t3code's engines, and resets to it", async () => {
  await renderSettings({ section: 'appBrowser' });
  await expect.element(list()).toHaveDisplayValue('DuckDuckGo');
  await expect
    .element(list())
    .toHaveAccessibleDescription(
      "What the address bar searches when you type something that isn't a URL.",
    );
  const options = list().element().querySelectorAll('option');
  expect([...options].map((option) => option.textContent)).toEqual([
    'DuckDuckGo',
    'Google',
    'Bing',
    'Brave Search',
    'Kagi',
    'Ecosia',
    'Custom',
  ]);
  expect(reset().query()).toBeNull();
  expect(field().query()).toBeNull();

  await userEvent.selectOptions(list(), 'Brave Search');
  expect(fake.calls('preferencesAPI', 'setBrowserSearchEngine')).toEqual([['brave']]);
  await expect.element(list()).toHaveDisplayValue('Brave Search');
  await expect.element(reset()).toBeVisible();
  expect(field().query()).toBeNull();

  await userEvent.click(reset());
  expect(fake.calls('preferencesAPI', 'setBrowserSearchEngine')).toEqual([
    ['brave'],
    ['duckduckgo'],
  ]);
  expect(fake.calls('preferencesAPI', 'setBrowserCustomSearchUrl')).toEqual([['']]);
  await expect.element(list()).toHaveDisplayValue('DuckDuckGo');
  await expect.element(list()).toHaveFocus();
  expect(reset().query()).toBeNull();
});

it('takes a custom search URL, warning until it is valid, and keeps it across a switch', async () => {
  await renderSettings({ section: 'appBrowser' });
  await userEvent.selectOptions(list(), 'Custom');
  await expect.element(field()).toBeVisible();
  await expect.element(field()).toHaveValue('');
  await expect.element(field()).toHaveAttribute('placeholder', 'https://example.com/search?q=%s');
  await expect.element(field()).toHaveAccessibleDescription(/Use %s where the search terms go\./);
  await expect.element(warning()).toBeVisible();
  await expect.element(field()).toHaveAccessibleDescription(/Searches use DuckDuckGo until then\./);
  await expect.element(field()).toHaveAttribute('aria-invalid', 'true');

  // %s in the host is not a search page: saved, and still warned about.
  await userEvent.fill(field(), 'https://%s.sprocket.test/');
  expect(fake.calls('preferencesAPI', 'setBrowserCustomSearchUrl')).toEqual([]);
  await userEvent.keyboard('{Enter}');
  expect(fake.calls('preferencesAPI', 'setBrowserCustomSearchUrl')).toEqual([
    ['https://%s.sprocket.test/'],
  ]);
  await expect.element(warning()).toBeVisible();

  // A valid one, trimmed, saved as the field loses the keyboard: the warning goes.
  await userEvent.fill(field(), '  https://search.sprocket.test/find?terms=%s  ');
  await userEvent.tab();
  expect(fake.calls('preferencesAPI', 'setBrowserCustomSearchUrl').at(-1)).toEqual([
    'https://search.sprocket.test/find?terms=%s',
  ]);
  await expect.element(field()).toHaveValue('https://search.sprocket.test/find?terms=%s');
  expect(warning().query()).toBeNull();
  await expect.element(field()).toHaveAttribute('aria-invalid', 'false');

  // Another engine keeps the URL; Custom again shows it.
  await userEvent.selectOptions(list(), 'Google');
  expect(field().query()).toBeNull();
  expect(fake.world.preferences.browserCustomSearchUrl).toBe(
    'https://search.sprocket.test/find?terms=%s',
  );
  await expect.element(reset()).toBeVisible();
  await userEvent.selectOptions(list(), 'Custom');
  await expect.element(field()).toHaveValue('https://search.sprocket.test/find?terms=%s');
  expect(warning().query()).toBeNull();
});

it('shows a stored custom URL that is not valid with its warning and reset', async () => {
  const preferences = {
    ...fake.world.preferences,
    browserSearchEngine: 'custom' as const,
    browserCustomSearchUrl: 'https://search.sprocket.test/',
  };
  await renderSettings({ section: 'appBrowser', world: { preferences } });
  await expect.element(list()).toHaveDisplayValue('Custom');
  await expect.element(field()).toHaveValue('https://search.sprocket.test/');
  await expect.element(warning()).toBeVisible();
  await expect.element(reset()).toBeVisible();
});
