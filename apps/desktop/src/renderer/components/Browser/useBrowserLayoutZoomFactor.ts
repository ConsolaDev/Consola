import { useSyncExternalStore } from 'react';
import { DEFAULT_BROWSER_ZOOM } from '../../../shared/browserTools';
import { browserBridge } from '../../services/browserBridge';
import { resolveBrowserLayoutZoomFactor } from './browserViewportLayout';

// The window's zoom changes its CSS viewport, so a resize is how a change of it
// is heard too, as in t3's `useBrowserLayoutZoomFactor`.
function subscribeToWindowZoom(onChange: () => void): () => void {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

function readWindowZoomFactor(): number {
  return browserBridge.windowZoomFactor();
}

/**
 * A tab's layout zoom: its own zoom over the window's
 * (`resolveBrowserLayoutZoomFactor`), followed as either changes. A tab from
 * before tabs kept a zoom is at 100%.
 */
export function useBrowserLayoutZoomFactor(tabZoom: number | undefined): number {
  const windowZoom = useSyncExternalStore(subscribeToWindowZoom, readWindowZoomFactor);
  return resolveBrowserLayoutZoomFactor(tabZoom ?? DEFAULT_BROWSER_ZOOM, windowZoom);
}
