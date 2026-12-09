/**
 * The size a browser tab's page is drawn at, as t3code's in-app browser has
 * it: filling the panel, or a size of the person's own ("Responsive") or a
 * device's, which the page is laid out at and then scaled down to fit. Main
 * keeps one per tab and the person's default for new tabs; the renderer draws
 * it. No IO and no Node or DOM imports: main, the renderer and tests all read
 * it.
 *
 * The limits and the device list are t3's (`packages/contracts/src/preview.ts`
 * and `packages/shared/src/previewViewport.ts`), which took the devices from
 * Chromium DevTools' own list (`EmulatedDevices.ts`), in its order.
 */

/** No side of a sized page is shorter than this, in CSS pixels. */
export const BROWSER_VIEWPORT_MIN_DIMENSION = 240;
/** No side of a sized page is longer than this. */
export const BROWSER_VIEWPORT_MAX_DIMENSION = 3840;
/** Nor is a sized page larger than a 4K screen. */
export const BROWSER_VIEWPORT_MAX_AREA = 3840 * 2160;

export const BROWSER_VIEWPORT_PRESET_IDS = [
  'iphone-se',
  'iphone-xr',
  'iphone-12-pro',
  'iphone-14-pro-max',
  'pixel-7',
  'samsung-galaxy-s8-plus',
  'samsung-galaxy-s20-ultra',
  'ipad-mini',
  'ipad-air',
  'ipad-pro',
  'surface-pro-7',
  'surface-duo',
  'galaxy-z-fold-5',
  'asus-zenbook-fold',
  'samsung-galaxy-a51-71',
  'nest-hub',
  'nest-hub-max',
] as const;

export type BrowserViewportPresetId = (typeof BROWSER_VIEWPORT_PRESET_IDS)[number];

/**
 * How a tab's page is sized. `fill` follows the panel. `freeform` (shown as
 * "Responsive") and `preset` lay the page out at their width and height; a
 * preset keeps its device's id, rotated or not.
 */
export type BrowserViewport =
  | { kind: 'fill' }
  | { kind: 'freeform'; width: number; height: number }
  | { kind: 'preset'; width: number; height: number; presetId: BrowserViewportPresetId };

/** A viewport with a size of its own: every kind but `fill`. */
export type SizedBrowserViewport = Exclude<BrowserViewport, { kind: 'fill' }>;

/** A device's viewport. */
export type PresetBrowserViewport = Extract<BrowserViewport, { kind: 'preset' }>;

export interface BrowserViewportPreset {
  id: BrowserViewportPresetId;
  label: string;
  category: 'Desktop' | 'Tablet' | 'Phone';
  /** Its size, as the list writes it. */
  detail: string;
  width: number;
  height: number;
}

type PresetDefinition = Omit<BrowserViewportPreset, 'id'>;

// Chromium EmulatedDevices.ts CSS viewport sizes in Chrome DevTools default-device order.
const PRESET_DEFINITIONS = {
  'iphone-se': {
    label: 'iPhone SE',
    category: 'Phone',
    detail: '375 × 667',
    width: 375,
    height: 667,
  },
  'iphone-xr': {
    label: 'iPhone XR',
    category: 'Phone',
    detail: '414 × 896',
    width: 414,
    height: 896,
  },
  'iphone-12-pro': {
    label: 'iPhone 12 Pro',
    category: 'Phone',
    detail: '390 × 844',
    width: 390,
    height: 844,
  },
  'iphone-14-pro-max': {
    label: 'iPhone 14 Pro Max',
    category: 'Phone',
    detail: '430 × 932',
    width: 430,
    height: 932,
  },
  'pixel-7': {
    label: 'Pixel 7',
    category: 'Phone',
    detail: '412 × 915',
    width: 412,
    height: 915,
  },
  'samsung-galaxy-s8-plus': {
    label: 'Samsung Galaxy S8+',
    category: 'Phone',
    detail: '360 × 740',
    width: 360,
    height: 740,
  },
  'samsung-galaxy-s20-ultra': {
    label: 'Samsung Galaxy S20 Ultra',
    category: 'Phone',
    detail: '412 × 915',
    width: 412,
    height: 915,
  },
  'ipad-mini': {
    label: 'iPad Mini',
    category: 'Tablet',
    detail: '768 × 1024',
    width: 768,
    height: 1024,
  },
  'ipad-air': {
    label: 'iPad Air',
    category: 'Tablet',
    detail: '820 × 1180',
    width: 820,
    height: 1180,
  },
  'ipad-pro': {
    label: 'iPad Pro',
    category: 'Tablet',
    detail: '1024 × 1366',
    width: 1024,
    height: 1366,
  },
  'surface-pro-7': {
    label: 'Surface Pro 7',
    category: 'Tablet',
    detail: '912 × 1368',
    width: 912,
    height: 1368,
  },
  'surface-duo': {
    label: 'Surface Duo',
    category: 'Phone',
    detail: '540 × 720',
    width: 540,
    height: 720,
  },
  'galaxy-z-fold-5': {
    label: 'Galaxy Z Fold 5',
    category: 'Phone',
    detail: '344 × 882',
    width: 344,
    height: 882,
  },
  'asus-zenbook-fold': {
    label: 'Asus Zenbook Fold',
    category: 'Tablet',
    detail: '853 × 1280',
    width: 853,
    height: 1280,
  },
  'samsung-galaxy-a51-71': {
    label: 'Samsung Galaxy A51/71',
    category: 'Phone',
    detail: '412 × 914',
    width: 412,
    height: 914,
  },
  'nest-hub': {
    label: 'Nest Hub',
    category: 'Tablet',
    detail: '1024 × 600',
    width: 1024,
    height: 600,
  },
  'nest-hub-max': {
    label: 'Nest Hub Max',
    category: 'Tablet',
    detail: '1280 × 800',
    width: 1280,
    height: 800,
  },
} as const satisfies Record<BrowserViewportPresetId, PresetDefinition>;

/** The devices a page can be sized as, in Chrome DevTools' order. */
export const BROWSER_VIEWPORT_PRESETS: readonly BrowserViewportPreset[] =
  BROWSER_VIEWPORT_PRESET_IDS.map((id) => ({ id, ...PRESET_DEFINITIONS[id] }));

export const FILL_VIEWPORT: BrowserViewport = { kind: 'fill' };

/** What a new tab starts at until the person picks another default: the panel. */
export const DEFAULT_BROWSER_VIEWPORT: BrowserViewport = FILL_VIEWPORT;

/** Where "Responsive" starts when nothing gives it a size: t3's seed. */
export const RESPONSIVE_SEED_SIZE = { width: 1280, height: 800 } as const;

export function isBrowserViewportPresetId(value: unknown): value is BrowserViewportPresetId {
  return BROWSER_VIEWPORT_PRESET_IDS.some((id) => id === value);
}

/** One side of a sized page: a whole number of CSS pixels within the limits. */
export function isViewportDimension(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= BROWSER_VIEWPORT_MIN_DIMENSION &&
    value <= BROWSER_VIEWPORT_MAX_DIMENSION
  );
}

/** Both sides within the limits, and the page no larger than the area allows. */
export function isViewportSize(width: unknown, height: unknown): boolean {
  return (
    isViewportDimension(width) &&
    isViewportDimension(height) &&
    width * height <= BROWSER_VIEWPORT_MAX_AREA
  );
}

export function isSizedViewport(
  viewport: BrowserViewport | undefined,
): viewport is SizedBrowserViewport {
  return viewport !== undefined && viewport.kind !== 'fill';
}

/**
 * Reads a viewport from a file or another process: a fresh object of the
 * three kinds, or null when the value is none of them, a size is out of
 * bounds, or a preset is unknown. Never throws.
 */
export function readBrowserViewport(value: unknown): BrowserViewport | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { kind, width, height, presetId } = value as Record<string, unknown>;
  if (kind === 'fill') return { kind: 'fill' };
  if (!isViewportDimension(width) || !isViewportDimension(height)) return null;
  if (width * height > BROWSER_VIEWPORT_MAX_AREA) return null;
  const size = { width, height };
  if (kind === 'freeform') return { kind: 'freeform', ...size };
  if (kind === 'preset' && isBrowserViewportPresetId(presetId)) {
    return { kind: 'preset', ...size, presetId };
  }
  return null;
}

/** A device's own viewport, the way it is held upright. */
export function presetViewport(id: BrowserViewportPresetId): PresetBrowserViewport {
  const { width, height } = PRESET_DEFINITIONS[id];
  return { kind: 'preset', width, height, presetId: id };
}

/** The device a viewport names, if it names one. */
export function presetOf(viewport: BrowserViewport): BrowserViewportPreset | undefined {
  if (viewport.kind !== 'preset') return undefined;
  return BROWSER_VIEWPORT_PRESETS.find((preset) => preset.id === viewport.presetId);
}

/** The same page turned on its side: width and height swap, the device stays. */
export function rotateViewport<T extends SizedBrowserViewport>(viewport: T): T {
  return { ...viewport, width: viewport.height, height: viewport.width };
}

/** Whether two viewports draw the page the same way. */
export function sameViewport(a: BrowserViewport, b: BrowserViewport): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'fill' || b.kind === 'fill') return true;
  if (a.width !== b.width || a.height !== b.height) return false;
  return a.kind !== 'preset' || (b.kind === 'preset' && a.presetId === b.presetId);
}
