import { describe, expect, it } from 'vitest';
import {
  BROWSER_VIEWPORT_MAX_AREA,
  BROWSER_VIEWPORT_MAX_DIMENSION,
  BROWSER_VIEWPORT_MIN_DIMENSION,
  presetViewport,
  rotateViewport,
} from '../../../shared/browserViewport';
import {
  BROWSER_DEVICE_TOOLBAR_HEIGHT,
  BROWSER_VIEWPORT_GUTTER,
  resizeAtAspectRatio,
  resolveBrowserLayoutZoomFactor,
  resolveBrowserViewportLayout,
  resolveBrowserViewportTransform,
  responsiveViewportSize,
  viewportForDeviceToolbar,
} from './browserViewportLayout';

const box = { width: 820, height: 610 };

describe('resolveBrowserViewportLayout', () => {
  it('lets a page that fills the panel take the whole box, unscaled', () => {
    expect(resolveBrowserViewportLayout({ width: 640.4, height: 480.6 }, { kind: 'fill' })).toEqual(
      {
        x: 0,
        y: 0,
        shownWidth: 640,
        shownHeight: 481,
        pageWidth: 640,
        pageHeight: 481,
        scale: 1,
        fillsPanel: true,
      },
    );
  });

  it('lays a page that fits out at its own size, centred, never enlarged', () => {
    expect(
      resolveBrowserViewportLayout({ width: 820, height: 700 }, presetViewport('iphone-se')),
    ).toMatchObject({
      scale: 1,
      shownWidth: 375,
      shownHeight: 667,
      pageWidth: 375,
      pageHeight: 667,
      fillsPanel: false,
    });
    const small = resolveBrowserViewportLayout(
      { width: 820, height: 700 },
      {
        kind: 'freeform',
        width: 400,
        height: 300,
      },
    );
    expect(small.scale).toBe(1);
    // Centred in the room the gutters leave: (800 - 400) / 2 from the side gutter, (690 - 300) / 2 down.
    expect(small.x).toBe(BROWSER_VIEWPORT_GUTTER + 200);
    expect(small.y).toBe(195);
  });

  it('shrinks a page that does not fit to the side that runs out first, and centres it', () => {
    const layout = resolveBrowserViewportLayout(box, {
      kind: 'freeform',
      width: 1600,
      height: 900,
    });
    // The width runs out first: 800 of room for 1600.
    expect(layout.scale).toBe(0.5);
    expect(layout.pageWidth).toBe(1600);
    expect(layout.pageHeight).toBe(900);
    expect(layout.shownWidth).toBe(800);
    expect(layout.shownHeight).toBe(450);
    expect(layout.x).toBe(BROWSER_VIEWPORT_GUTTER);
    expect(layout.y).toBe(75);

    const tall = resolveBrowserViewportLayout(box, presetViewport('ipad-pro'));
    // The height runs out first: 600 of room for 1366.
    expect(tall.scale).toBeCloseTo(600 / 1366);
    expect(tall.shownHeight).toBeCloseTo(600);
    expect(tall.y).toBe(0);
    expect(tall.x).toBe(BROWSER_VIEWPORT_GUTTER + Math.round((800 - tall.shownWidth) / 2));
  });

  it('turns with the page: a rotated device is laid out the other way round', () => {
    const upright = resolveBrowserViewportLayout(box, presetViewport('ipad-mini'));
    const turned = resolveBrowserViewportLayout(box, rotateViewport(presetViewport('ipad-mini')));
    expect([upright.pageWidth, upright.pageHeight]).toEqual([768, 1024]);
    expect([turned.pageWidth, turned.pageHeight]).toEqual([1024, 768]);
    expect(turned.scale).toBeGreaterThan(upright.scale);
  });

  it('grows a zoomed page’s element so the page still lays out at its viewport', () => {
    const layout = resolveBrowserViewportLayout(
      { width: 2000, height: 2000 },
      { kind: 'freeform', width: 400, height: 300 },
      1.5,
    );
    expect([layout.pageWidth, layout.pageHeight, layout.scale]).toEqual([600, 450, 1]);
  });

  it('grows a page by its tab’s zoom over the window’s, as t3 does', () => {
    expect(resolveBrowserLayoutZoomFactor(1.5, 1)).toBe(1.5);
    expect(resolveBrowserLayoutZoomFactor(1.5, 1.25)).toBeCloseTo(1.2);
    // A window zoomed in as far as the tab draws the page's element at its viewport's size.
    expect(resolveBrowserLayoutZoomFactor(2, 2)).toBe(1);
    // A zoom that is no zoom counts as 100%.
    expect(resolveBrowserLayoutZoomFactor(Number.NaN, 0)).toBe(1);
    const layout = resolveBrowserViewportLayout(
      { width: 2000, height: 2000 },
      presetViewport('iphone-se'),
      resolveBrowserLayoutZoomFactor(1.5, 1.25),
    );
    expect(layout.pageWidth).toBeCloseTo(375 * 1.2);
    expect(layout.pageHeight).toBeCloseTo(667 * 1.2);
  });

  it('never divides by nothing in a box with no size', () => {
    const layout = resolveBrowserViewportLayout({ width: 0, height: 0 }, presetViewport('pixel-7'));
    expect(layout.scale).toBeGreaterThan(0);
    expect(Number.isFinite(layout.x)).toBe(true);
  });
});

describe('resolveBrowserViewportTransform', () => {
  it('scales only a page shrunk to fit, keeping full detail on request', () => {
    expect(resolveBrowserViewportTransform(1, false)).toBe('none');
    expect(resolveBrowserViewportTransform(0.5, false)).toBe('scale(0.5)');
    const depth = Math.sqrt(1 - 0.25);
    expect(resolveBrowserViewportTransform(0.5, true)).toBe(
      `matrix3d(0.5, 0, ${depth}, 0, 0, 0.5, ${depth}, 0, 0, 0, 1, 0, 0, 0, 0, 1)`,
    );
  });
});

describe('resizeAtAspectRatio', () => {
  it('keeps the ratio from the side the person set', () => {
    expect(resizeAtAspectRatio(2560, 16 / 9, 'width')).toEqual({ width: 2560, height: 1440 });
    expect(resizeAtAspectRatio(1080, 16 / 9, 'height')).toEqual({ width: 1920, height: 1080 });
  });

  it('stays within the limits and the largest area', () => {
    const smallest = resizeAtAspectRatio(10, 16 / 9, 'width');
    expect(smallest.height).toBeGreaterThanOrEqual(BROWSER_VIEWPORT_MIN_DIMENSION);
    const largest = resizeAtAspectRatio(99_999, 16 / 9, 'width');
    expect(largest.width).toBeLessThanOrEqual(BROWSER_VIEWPORT_MAX_DIMENSION);
    expect(largest.width * largest.height).toBeLessThanOrEqual(BROWSER_VIEWPORT_MAX_AREA);
    const square = resizeAtAspectRatio(99_999, 1, 'height');
    expect(square.width * square.height).toBeLessThanOrEqual(BROWSER_VIEWPORT_MAX_AREA);
    // Ratios whose rounded other side would pass the largest area at the longest side.
    const tall = resizeAtAspectRatio(99_999, 249 / 300, 'height');
    expect(tall.width * tall.height).toBeLessThanOrEqual(BROWSER_VIEWPORT_MAX_AREA);
    const narrow = resizeAtAspectRatio(99_999, 240 / 255, 'width');
    expect(narrow.width * narrow.height).toBeLessThanOrEqual(BROWSER_VIEWPORT_MAX_AREA);
  });
});

describe('turning the device toolbar on', () => {
  it('takes the person’s default when it is a size', () => {
    const se = presetViewport('iphone-se');
    expect(viewportForDeviceToolbar(se, { width: 900, height: 700 })).toBe(se);
  });

  it('else sizes the page at what the slot holds under the toolbar, within the limits', () => {
    expect(viewportForDeviceToolbar({ kind: 'fill' }, { width: 900, height: 700 })).toEqual({
      kind: 'freeform',
      width: 900 - BROWSER_VIEWPORT_GUTTER * 2,
      height: 700 - BROWSER_DEVICE_TOOLBAR_HEIGHT - BROWSER_VIEWPORT_GUTTER,
    });
    expect(responsiveViewportSize({ width: 100, height: 100 })).toEqual({
      width: BROWSER_VIEWPORT_MIN_DIMENSION,
      height: BROWSER_VIEWPORT_MIN_DIMENSION,
    });
    const huge = responsiveViewportSize({ width: 9000, height: 9000 });
    expect(huge.width * huge.height).toBeLessThanOrEqual(BROWSER_VIEWPORT_MAX_AREA);
    expect(huge.height).toBe(BROWSER_VIEWPORT_MAX_DIMENSION);
  });

  it('sizes a zoomed page in its own pixels, so at its zoom it still fills the slot', () => {
    const slot = { width: 900, height: 700 };
    const room = {
      width: 900 - BROWSER_VIEWPORT_GUTTER * 2,
      height: 700 - BROWSER_DEVICE_TOOLBAR_HEIGHT - BROWSER_VIEWPORT_GUTTER,
    };
    expect(responsiveViewportSize(slot, 2)).toEqual({
      width: Math.round(room.width / 2),
      height: Math.round(room.height / 2),
    });
    expect(viewportForDeviceToolbar({ kind: 'fill' }, slot, 2)).toEqual({
      kind: 'freeform',
      width: Math.round(room.width / 2),
      height: Math.round(room.height / 2),
    });
    // The person's own default is theirs, whatever the zoom.
    const se = presetViewport('iphone-se');
    expect(viewportForDeviceToolbar(se, slot, 2)).toBe(se);
  });

  it('falls back to t3’s 1024 × 768 with no slot measured', () => {
    expect(viewportForDeviceToolbar({ kind: 'fill' }, null)).toEqual({
      kind: 'freeform',
      width: 1024,
      height: 768,
    });
  });
});
