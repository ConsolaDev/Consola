import { describe, expect, it } from 'vitest';
import {
  BROWSER_VIEWPORT_MAX_AREA,
  BROWSER_VIEWPORT_MAX_DIMENSION,
  BROWSER_VIEWPORT_MIN_DIMENSION,
  BROWSER_VIEWPORT_PRESETS,
  isViewportSize,
  presetOf,
  presetViewport,
  readBrowserViewport,
  rotateViewport,
  sameViewport,
} from './browserViewport';

describe('the devices', () => {
  it('are t3’s seventeen, in Chrome DevTools’ order, with their sizes', () => {
    expect(
      BROWSER_VIEWPORT_PRESETS.map(({ label, width, height }) => `${label} ${width}×${height}`),
    ).toEqual([
      'iPhone SE 375×667',
      'iPhone XR 414×896',
      'iPhone 12 Pro 390×844',
      'iPhone 14 Pro Max 430×932',
      'Pixel 7 412×915',
      'Samsung Galaxy S8+ 360×740',
      'Samsung Galaxy S20 Ultra 412×915',
      'iPad Mini 768×1024',
      'iPad Air 820×1180',
      'iPad Pro 1024×1366',
      'Surface Pro 7 912×1368',
      'Surface Duo 540×720',
      'Galaxy Z Fold 5 344×882',
      'Asus Zenbook Fold 853×1280',
      'Samsung Galaxy A51/71 412×914',
      'Nest Hub 1024×600',
      'Nest Hub Max 1280×800',
    ]);
  });

  it('each write their size as it is', () => {
    for (const preset of BROWSER_VIEWPORT_PRESETS) {
      expect(preset.detail).toBe(`${preset.width} × ${preset.height}`);
    }
  });

  it('size a page upright, and name the device', () => {
    const se = presetViewport('iphone-se');
    expect(se).toEqual({ kind: 'preset', width: 375, height: 667, presetId: 'iphone-se' });
    expect(presetOf(se)?.label).toBe('iPhone SE');
    expect(presetOf({ kind: 'freeform', width: 375, height: 667 })).toBeUndefined();
  });
});

describe('the limits', () => {
  it('take 240 to 3840 a side, and no more than a 4K screen', () => {
    expect(BROWSER_VIEWPORT_MIN_DIMENSION).toBe(240);
    expect(BROWSER_VIEWPORT_MAX_DIMENSION).toBe(3840);
    expect(BROWSER_VIEWPORT_MAX_AREA).toBe(3840 * 2160);
    expect(isViewportSize(240, 240)).toBe(true);
    expect(isViewportSize(3840, 2160)).toBe(true);
    expect(isViewportSize(239, 800)).toBe(false);
    expect(isViewportSize(800, 3841)).toBe(false);
    expect(isViewportSize(3840, 2161)).toBe(false);
    expect(isViewportSize(800.5, 600)).toBe(false);
    expect(isViewportSize('800', 600)).toBe(false);
  });
});

describe('reading a viewport', () => {
  it('reads each of the three kinds as a fresh object', () => {
    const stored = { kind: 'freeform', width: 1280, height: 800, extra: 'dropped' };
    expect(readBrowserViewport({ kind: 'fill' })).toEqual({ kind: 'fill' });
    expect(readBrowserViewport(stored)).toEqual({ kind: 'freeform', width: 1280, height: 800 });
    expect(readBrowserViewport(stored)).not.toBe(stored);
    expect(
      readBrowserViewport({ kind: 'preset', width: 667, height: 375, presetId: 'iphone-se' }),
    ).toEqual({ kind: 'preset', width: 667, height: 375, presetId: 'iphone-se' });
  });

  it('refuses anything else, without throwing', () => {
    for (const value of [
      null,
      undefined,
      'fill',
      [],
      { kind: 'device', width: 800, height: 600 },
      { kind: 'freeform', width: 100, height: 600 },
      { kind: 'freeform', width: 3840, height: 3840 },
      { kind: 'freeform', width: 800 },
      { kind: 'preset', width: 375, height: 667, presetId: 'iphone-15-pro' },
      { kind: 'preset', width: 375, height: 667 },
    ]) {
      expect(readBrowserViewport(value)).toBeNull();
    }
  });
});

describe('rotating', () => {
  it('swaps the sides and keeps the device', () => {
    expect(rotateViewport(presetViewport('pixel-7'))).toEqual({
      kind: 'preset',
      width: 915,
      height: 412,
      presetId: 'pixel-7',
    });
    expect(rotateViewport({ kind: 'freeform', width: 1280, height: 800 })).toEqual({
      kind: 'freeform',
      width: 800,
      height: 1280,
    });
  });
});

describe('sameViewport', () => {
  it('compares the kind, the size and the device', () => {
    const se = presetViewport('iphone-se');
    expect(sameViewport({ kind: 'fill' }, { kind: 'fill' })).toBe(true);
    expect(sameViewport(se, { ...se })).toBe(true);
    expect(sameViewport(se, { kind: 'freeform', width: 375, height: 667 })).toBe(false);
    expect(sameViewport(se, rotateViewport(se))).toBe(false);
    expect(sameViewport(se, { ...se, presetId: 'iphone-xr' })).toBe(false);
  });
});
