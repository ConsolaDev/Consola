/**
 * Seeds a browser test as the app starts: what main would hold goes into the
 * fake bridge's world, then the stores load it through their own hydrate and
 * subscribe functions, exactly as `main.tsx` does before its first render.
 * State that only the renderer keeps (the side panel's layout, the navigation)
 * is set through each store's own actions, after this.
 */
import { hydrateAttention, subscribeToAttention } from '../stores/attentionStore';
import { subscribeToBrowser } from '../stores/browserStore';
import { hydrateHarnessStore } from '../stores/harnessStore';
import { hydratePreferences, subscribeToPreferences } from '../stores/preferencesStore';
import { hydrateTerminalStatus } from '../stores/terminalStore';
import { hydrateUsageLimits, subscribeToUsageLimits } from '../stores/usageLimitsStore';
import { hydrateWorkspaceStore } from '../stores/workspaceStore';
import { fake } from './bridge';
import { harnessFixture } from './builders';
import type { FakeWorld } from './fakeBridge';

/**
 * Puts `world` into the fake bridge (a harness is added when it names none),
 * then hydrates the stores as `main.tsx`'s `bootstrap` does.
 */
export async function seed(world: Partial<FakeWorld> = {}): Promise<void> {
  Object.assign(fake.world, structuredClone(world));
  if (fake.world.harnesses.length === 0) fake.world.harnesses = [harnessFixture()];
  subscribeToAttention();
  subscribeToPreferences();
  subscribeToUsageLimits();
  subscribeToBrowser();
  await Promise.all([
    hydrateWorkspaceStore(),
    hydrateHarnessStore(),
    hydrateTerminalStatus(),
    hydrateAttention(),
    hydratePreferences(),
    hydrateUsageLimits(),
  ]);
}
