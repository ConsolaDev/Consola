import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { keptAppZoom, readAppZoomFrom, stepAppZoom, zoomFromMenu } from './appZoom';
import type { AppZoomDeps } from './appZoom';

/** A web contents with a zoom level, as Chromium holds one: within what it can show. */
function contents(id: number, type: 'window' | 'webview' = 'window', level = 0) {
  const fake = {
    id,
    level,
    destroyed: false,
    getType: () => type,
    isDestroyed: () => fake.destroyed,
    getZoomLevel: () => fake.level,
    setZoomLevel: vi.fn((next: number) => {
      fake.level = Math.min(9, Math.max(-8, next));
    }),
  };
  return fake;
}

const asContents = (fake: ReturnType<typeof contents>) => fake as unknown as WebContents;

function deps(
  windows: Array<ReturnType<typeof contents>>,
  focused: ReturnType<typeof contents> | null,
  tabs: Record<number, string> = {},
) {
  const stepped: Array<[string, string]> = [];
  const kept: number[] = [];
  const reapplyTabs = vi.fn();
  const wired: AppZoomDeps = {
    windows: () => windows.map(asContents),
    focused: () => (focused ? asContents(focused) : null),
    stepTab: (guestId, step) => {
      const tabId = tabs[guestId];
      if (!tabId) return false;
      stepped.push([tabId, step]);
      return true;
    },
    keep: (level) => kept.push(level),
    reapplyTabs,
  };
  return { wired, stepped, kept, reapplyTabs };
}

describe('stepAppZoom', () => {
  it('steps half a level and resets to 0', () => {
    expect(stepAppZoom(0, 'in')).toBe(0.5);
    expect(stepAppZoom(0.5, 'out')).toBe(0);
    expect(stepAppZoom(3, 'reset')).toBe(0);
    expect(stepAppZoom(Number.NaN, 'out')).toBe(-0.5);
  });
});

describe('View › Zoom In', () => {
  it('steps every Consola window to one level, keeps it, and puts the tabs’ zoom back', () => {
    const one = contents(1, 'window', 0.5);
    const two = contents(2, 'window', 0.5);
    const { wired, kept, reapplyTabs } = deps([one, two], one);
    zoomFromMenu('in', wired);
    expect([one.level, two.level]).toEqual([1, 1]);
    expect(kept).toEqual([1]);
    expect(reapplyTabs).toHaveBeenCalledOnce();
    zoomFromMenu('reset', wired);
    expect([one.level, two.level]).toEqual([0, 0]);
    expect(kept).toEqual([1, 0]);
  });

  it('keeps the level Chromium holds, at the end of what it can show', () => {
    const one = contents(1, 'window', 9);
    const { wired, kept } = deps([one], null);
    zoomFromMenu('in', wired);
    expect(kept).toEqual([9]);
  });

  it('steps the zoom of the tab whose page has the keyboard, and no window', () => {
    const window = contents(1);
    const page = contents(7, 'webview');
    const { wired, stepped, kept, reapplyTabs } = deps([window], page, { 7: 'tab-a' });
    zoomFromMenu('out', wired);
    expect(stepped).toEqual([['tab-a', 'out']]);
    expect(window.setZoomLevel).not.toHaveBeenCalled();
    expect(page.setZoomLevel).not.toHaveBeenCalled();
    expect(kept).toEqual([]);
    expect(reapplyTabs).not.toHaveBeenCalled();
  });

  it('steps anything else with the keyboard alone, as Electron’s roles did', () => {
    const window = contents(1);
    const popup = contents(9, 'window', 0);
    const unbound = contents(8, 'webview', 0.5);
    const { wired, kept } = deps([window], popup);
    zoomFromMenu('in', wired);
    expect(popup.level).toBe(0.5);
    expect(window.setZoomLevel).not.toHaveBeenCalled();
    zoomFromMenu('in', deps([window], unbound).wired);
    expect(unbound.level).toBe(1);
    expect(kept).toEqual([]);
  });

  it('does nothing with no window open', () => {
    const { wired, kept, reapplyTabs } = deps([], null);
    expect(() => zoomFromMenu('in', wired)).not.toThrow();
    expect(kept).toEqual([]);
    expect(reapplyTabs).not.toHaveBeenCalled();
  });
});

describe('the kept level', () => {
  it('is read from where main wires it, and is none until then', () => {
    expect(keptAppZoom()).toBeNull();
    readAppZoomFrom(() => 1.5);
    expect(keptAppZoom()).toBe(1.5);
    readAppZoomFrom(() => null);
  });
});
