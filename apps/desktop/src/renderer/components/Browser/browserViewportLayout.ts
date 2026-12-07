import {
  BROWSER_VIEWPORT_MAX_AREA,
  BROWSER_VIEWPORT_MAX_DIMENSION,
  BROWSER_VIEWPORT_MIN_DIMENSION,
} from '../../../shared/browserViewport';
import type { BrowserViewport, SizedBrowserViewport } from '../../../shared/browserViewport';

/**
 * Where a tab's page is drawn in its box, by t3code's rules
 * (`apps/web/src/browser/browserViewportLayout.ts`). A page that fills the
 * panel takes the box. A sized one is laid out at its own width and height in
 * CSS pixels (so the page's `innerWidth` and `innerHeight` are those), then
 * scaled down until it fits, never up, and centred. Pure, so it is tested
 * without a page.
 */

/** The device toolbar's height, as t3's. */
export const BROWSER_DEVICE_TOOLBAR_HEIGHT = 38;

/**
 * The room a sized page keeps from the box's sides and foot: t3's resize
 * rails, which Consola leaves as a margin. The toolbar is the top's.
 */
export const BROWSER_VIEWPORT_GUTTER = 10;

export interface Size {
  width: number;
  height: number;
}

export interface BrowserViewportLayout {
  /** Where the page's frame sits in the box, in the box's pixels. */
  x: number;
  y: number;
  /** The frame's size: the page as it is seen, after scaling. */
  shownWidth: number;
  shownHeight: number;
  /** The page's own size, before scaling: what it is laid out at. */
  pageWidth: number;
  pageHeight: number;
  /** At most 1: a page is shrunk to fit, never enlarged. */
  scale: number;
  fillsPanel: boolean;
}

const zoomOf = (zoomFactor: number): number =>
  Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;

/**
 * How many of the window's CSS pixels one of a page's CSS pixels takes: the
 * tab's own zoom over the window's (View › Zoom In). A page's zoom is its own,
 * not relative to the window's, while its element is sized in the window's
 * pixels, so a page at 150% in a window at 100% needs an element half as wide
 * again to lay out at its viewport's width. t3's `resolveBrowserLayoutZoomFactor`.
 */
export function resolveBrowserLayoutZoomFactor(tabZoom: number, windowZoom: number): number {
  return zoomOf(tabZoom) / zoomOf(windowZoom);
}

/**
 * The page's place in a box of `container`'s size. `zoomFactor` is the
 * layout zoom (`resolveBrowserLayoutZoomFactor`), which a zoomed page's
 * element is grown by so that the page still lays out at its viewport's size.
 */
export function resolveBrowserViewportLayout(
  container: Size,
  viewport: BrowserViewport,
  zoomFactor = 1,
): BrowserViewportLayout {
  const boxWidth = Math.max(1, Math.round(container.width));
  const boxHeight = Math.max(1, Math.round(container.height));
  if (viewport.kind === 'fill') {
    return {
      x: 0,
      y: 0,
      shownWidth: boxWidth,
      shownHeight: boxHeight,
      pageWidth: boxWidth,
      pageHeight: boxHeight,
      scale: 1,
      fillsPanel: true,
    };
  }
  const area = {
    width: Math.max(1, boxWidth - BROWSER_VIEWPORT_GUTTER * 2),
    height: Math.max(1, boxHeight - BROWSER_VIEWPORT_GUTTER),
  };
  const zoom = zoomOf(zoomFactor);
  const pageWidth = viewport.width * zoom;
  const pageHeight = viewport.height * zoom;
  const scale = Math.min(1, area.width / pageWidth, area.height / pageHeight);
  const shownWidth = pageWidth * scale;
  const shownHeight = pageHeight * scale;
  return {
    x: BROWSER_VIEWPORT_GUTTER + Math.max(0, Math.round((area.width - shownWidth) / 2)),
    y: Math.max(0, Math.round((area.height - shownHeight) / 2)),
    shownWidth,
    shownHeight,
    pageWidth,
    pageHeight,
    scale,
    fillsPanel: false,
  };
}

/**
 * The CSS transform that scales a page down, or none at full size.
 *
 * t3's note: Chromium rasters a CSS-scaled guest at its on-screen scale, so a
 * capture of it loses detail. Its raster scale also counts x/y-to-z terms,
 * which a `preserve-3d` parent keeps and the screen drops, so `fullDetail`
 * draws like `scale()` but keeps full-resolution frames, for a page an agent
 * is reading.
 */
export function resolveBrowserViewportTransform(scale: number, fullDetail: boolean): string {
  if (scale >= 1) return 'none';
  if (!fullDetail) return `scale(${scale})`;
  // Positive depth keeps the guest in front of its parent for hit testing.
  const depth = Math.sqrt(1 - scale * scale);
  return `matrix3d(${scale}, 0, ${depth}, 0, 0, ${scale}, ${depth}, 0, 0, 0, 1, 0, 0, 0, 0, 1)`;
}

/**
 * A size kept at `aspectRatio` (width over height), from the side the person
 * set (`axis`), within the limits and the largest area. t3's
 * `resizeAtAspectRatio`.
 */
export function resizeAtAspectRatio(
  desired: number,
  aspectRatio: number,
  axis: 'width' | 'height',
): Size {
  const min = BROWSER_VIEWPORT_MIN_DIMENSION;
  const max = BROWSER_VIEWPORT_MAX_DIMENSION;
  const maxArea = BROWSER_VIEWPORT_MAX_AREA;
  if (axis === 'width') {
    const minimum = Math.ceil(Math.max(min, min * aspectRatio));
    const maximum = Math.floor(Math.min(max, max * aspectRatio, Math.sqrt(maxArea * aspectRatio)));
    let width = Math.min(maximum, Math.max(minimum, Math.round(desired)));
    let height = Math.round(width / aspectRatio);
    while (width * height > maxArea && width > minimum) {
      width -= 1;
      height = Math.round(width / aspectRatio);
    }
    return { width, height };
  }
  const minimum = Math.ceil(Math.max(min, min / aspectRatio));
  const maximum = Math.floor(Math.min(max, max / aspectRatio, Math.sqrt(maxArea / aspectRatio)));
  let height = Math.min(maximum, Math.max(minimum, Math.round(desired)));
  let width = Math.round(height * aspectRatio);
  while (width * height > maxArea && height > minimum) {
    height -= 1;
    width = Math.round(height * aspectRatio);
  }
  return { width, height };
}

const clampDimension = (value: number): number =>
  Math.min(BROWSER_VIEWPORT_MAX_DIMENSION, Math.max(BROWSER_VIEWPORT_MIN_DIMENSION, value));

/**
 * The size a page takes when the person turns the device toolbar on with no
 * size of their own as the default: what the slot holds once the toolbar and
 * the margins are taken from it, in the page's own pixels at its layout zoom
 * (`resolveBrowserLayoutZoomFactor`), within the limits. t3's
 * `resolveResponsiveBrowserViewportSize`.
 */
export function responsiveViewportSize(slot: Size, zoomFactor = 1): Size {
  const zoom = zoomOf(zoomFactor);
  let width = clampDimension(Math.round((slot.width - BROWSER_VIEWPORT_GUTTER * 2) / zoom));
  const height = clampDimension(
    Math.round((slot.height - BROWSER_DEVICE_TOOLBAR_HEIGHT - BROWSER_VIEWPORT_GUTTER) / zoom),
  );
  // Past the largest area, the width gives way, as t3's does.
  if (width * height > BROWSER_VIEWPORT_MAX_AREA) {
    width = Math.max(
      BROWSER_VIEWPORT_MIN_DIMENSION,
      Math.floor(BROWSER_VIEWPORT_MAX_AREA / height),
    );
  }
  return { width, height };
}

/**
 * What "Show device toolbar" sizes a page at: the person's default when it
 * is a size, else Responsive at what the slot holds (t3's
 * `browserResponsiveViewportForToggle`). With no slot measured, t3's 1024 × 768.
 * `zoomFactor` is the tab's layout zoom, so a zoomed page fills the slot too.
 */
export function viewportForDeviceToolbar(
  defaultViewport: BrowserViewport,
  slot: Size | null,
  zoomFactor = 1,
): SizedBrowserViewport {
  if (defaultViewport.kind !== 'fill') return defaultViewport;
  const size = slot ? responsiveViewportSize(slot, zoomFactor) : { width: 1024, height: 768 };
  return { kind: 'freeform', ...size };
}
