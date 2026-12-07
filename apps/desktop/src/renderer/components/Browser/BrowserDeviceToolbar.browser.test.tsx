/**
 * The device toolbar (`BrowserDeviceToolbar`) in the Browser panel, over the
 * fake bridge: the More menu shows it at a size, and each control sends the
 * tab's new viewport to main, which keeps it with the tab and pushes it back.
 * A device from the list, a typed size kept only once the keyboard leaves the
 * toolbar (or on Enter), rotate, the ratio lock, and × to fill the panel again.
 */
import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { BrowserViewport } from '../../../shared/browserViewport';
import { fake } from '../../testing/bridge';
import { workspaceWithSessions } from '../../testing/builders';
import { render } from '../../testing/render';
import { seed } from '../../testing/seed';
import { BrowserPanel } from './BrowserPanel';

const toolbar = () => page.getByRole('toolbar', { name: 'Browser device toolbar' });
const preset = () => page.getByRole('combobox', { name: 'Browser device preset' });
const width = () => page.getByRole('spinbutton', { name: 'Viewport width' });
const height = () => page.getByRole('spinbutton', { name: 'Viewport height' });
const more = () => page.getByRole('button', { name: 'More', exact: true });

/** What the panel's tab was sized at, call by call. */
const sizes = (): BrowserViewport[] =>
  fake.calls('browserAPI', 'setViewport').map(([, viewport]) => viewport);

/** A session with one page open, its Browser panel drawn. */
async function openPanel(world: Parameters<typeof seed>[0] = {}): Promise<string> {
  const workspace = workspaceWithSessions([{}]);
  await seed({ workspaces: [workspace], ...world });
  const session = workspace.sessions[0];
  if (!session) throw new Error('no session');
  const tab = await window.browserAPI.open(session.id, 'https://catalog-portal.sprocket.dev/');
  if (!tab) throw new Error('no tab');
  await render(
    <>
      <BrowserPanel sessionId={session.id} instanceId={session.instanceId} cwd="/tmp/sprocket" />
      <button type="button">Elsewhere</button>
    </>,
  );
  return tab.id;
}

async function showDeviceToolbar(): Promise<void> {
  await userEvent.click(more());
  await userEvent.click(page.getByRole('menuitem', { name: 'Show device toolbar' }));
  await expect.element(toolbar()).toBeVisible();
}

it('is hidden while the page fills the panel, and the More menu shows it at what the slot holds', async () => {
  const tabId = await openPanel();
  expect(toolbar().query()).toBeNull();

  await showDeviceToolbar();
  const [shown] = sizes();
  expect(fake.calls('browserAPI', 'setViewport')[0]?.[0]).toBe(tabId);
  expect(shown?.kind).toBe('freeform');
  await expect.element(preset()).toHaveDisplayValue('Responsive');
  if (shown?.kind !== 'freeform') throw new Error('not responsive');
  await expect.element(width()).toHaveValue(shown.width);
  await expect.element(height()).toHaveValue(shown.height);

  await userEvent.click(more());
  await expect.element(page.getByRole('menuitem', { name: 'Hide device toolbar' })).toBeVisible();
});

it('starts at the person’s default size when it is one', async () => {
  const preferences = {
    ...fake.world.preferences,
    browserDefaultViewport: {
      kind: 'preset' as const,
      width: 412,
      height: 915,
      presetId: 'pixel-7' as const,
    },
  };
  await openPanel({ preferences });
  await showDeviceToolbar();
  expect(sizes()).toEqual([preferences.browserDefaultViewport]);
  await expect.element(preset()).toHaveDisplayValue('Pixel 7');
});

it('sizes the page as a device from the list, and Responsive keeps its size', async () => {
  await openPanel();
  await showDeviceToolbar();

  await userEvent.selectOptions(preset(), 'iPhone SE');
  await expect.element(width()).toHaveValue(375);
  await expect.element(height()).toHaveValue(667);
  expect(sizes().at(-1)).toEqual({
    kind: 'preset',
    width: 375,
    height: 667,
    presetId: 'iphone-se',
  });

  await userEvent.selectOptions(preset(), 'Responsive');
  await expect.element(preset()).toHaveDisplayValue('Responsive');
  expect(sizes().at(-1)).toEqual({ kind: 'freeform', width: 375, height: 667 });
});

it('keeps a typed size only once the keyboard leaves the toolbar, or on Enter', async () => {
  await openPanel();
  await showDeviceToolbar();
  await userEvent.selectOptions(preset(), 'iPhone SE');
  await expect.element(width()).toHaveValue(375);
  const before = sizes().length;

  await userEvent.clear(width());
  await userEvent.type(width(), '800');
  // Moving to the other field is still in the toolbar: nothing is kept yet.
  await userEvent.click(height());
  expect(sizes()).toHaveLength(before);
  await userEvent.clear(height());
  await userEvent.type(height(), '600');
  expect(sizes()).toHaveLength(before);

  await userEvent.click(page.getByRole('button', { name: 'Elsewhere' }));
  await expect.poll(() => sizes().at(-1)).toEqual({ kind: 'freeform', width: 800, height: 600 });
  await expect.element(preset()).toHaveDisplayValue('Responsive');

  await userEvent.clear(width());
  await userEvent.type(width(), '1024{Enter}');
  await expect.poll(() => sizes().at(-1)).toEqual({ kind: 'freeform', width: 1024, height: 600 });

  // A size out of bounds is not kept: the fields go back to the one held.
  const kept = sizes().length;
  await userEvent.clear(width());
  await userEvent.type(width(), '12');
  await expect.element(width()).toHaveAttribute('aria-invalid', 'true');
  await userEvent.click(page.getByRole('button', { name: 'Elsewhere' }));
  await expect.element(width()).toHaveValue(1024);
  expect(sizes()).toHaveLength(kept);
});

it('rotates the page, keeping the device', async () => {
  await openPanel();
  await showDeviceToolbar();
  await userEvent.selectOptions(preset(), 'Pixel 7');
  await expect.element(width()).toHaveValue(412);

  await userEvent.click(page.getByRole('button', { name: 'Rotate viewport' }));
  await expect.element(width()).toHaveValue(915);
  await expect.element(height()).toHaveValue(412);
  expect(sizes().at(-1)).toEqual({ kind: 'preset', width: 915, height: 412, presetId: 'pixel-7' });
  await expect.element(preset()).toHaveDisplayValue('Pixel 7');
});

it('keeps the ratio while locked: the other side follows what is typed', async () => {
  await openPanel();
  await showDeviceToolbar();
  await userEvent.selectOptions(preset(), 'Nest Hub Max');
  await expect.element(width()).toHaveValue(1280);

  const lock = page.getByRole('button', { name: 'Lock viewport aspect ratio' });
  await expect.element(lock).toHaveAttribute('aria-pressed', 'false');
  await userEvent.click(lock);
  const unlock = page.getByRole('button', { name: 'Unlock viewport aspect ratio' });
  await expect.element(unlock).toHaveAttribute('aria-pressed', 'true');

  await userEvent.clear(width());
  await userEvent.type(width(), '1920');
  await expect.element(height()).toHaveValue(1200);
  await userEvent.click(page.getByRole('button', { name: 'Elsewhere' }));
  await expect.poll(() => sizes().at(-1)).toEqual({ kind: 'freeform', width: 1920, height: 1200 });

  // Unlocked, a side moves alone.
  await userEvent.click(unlock);
  await userEvent.clear(width());
  await userEvent.type(width(), '1000');
  await expect.element(height()).toHaveValue(1200);
});

it('× fills the panel again, and the toolbar goes', async () => {
  await openPanel();
  await showDeviceToolbar();
  await userEvent.click(page.getByRole('button', { name: 'Close device toolbar' }));
  await expect.element(toolbar()).not.toBeInTheDocument();
  expect(sizes().at(-1)).toEqual({ kind: 'fill' });

  await userEvent.click(more());
  await expect.element(page.getByRole('menuitem', { name: 'Show device toolbar' })).toBeVisible();
});
