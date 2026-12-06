import { expect } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { MOVED_ROW_PRESS_MS } from '../../../src/renderer/sidebar/shiftGuard';

/**
 * Waits until the sidebar has left `row` where it is for longer than its shift
 * guard holds a row it moved (`MOVED_ROW_PRESS_MS`). A press on a row that just
 * moved, or just arrived, is dropped by design, so a click cannot land on a row
 * that slid under the pointer; Playwright's own "stable" is two frames, too
 * short for that rule. A list still settling (a relaunch, a session changing
 * section) moves rows with nobody's input, so a press on one waits for this.
 */
export async function untilRowSettles(row: Locator): Promise<void> {
  let last = '';
  let since = Date.now();
  await expect
    .poll(
      async () => {
        const box = JSON.stringify(await row.boundingBox());
        if (box !== last) {
          last = box;
          since = Date.now();
        }
        return Date.now() - since;
      },
      { intervals: [100], timeout: 15_000 },
    )
    .toBeGreaterThan(MOVED_ROW_PRESS_MS + 100);
}
