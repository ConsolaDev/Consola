import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appHostOf } from './appHost';

const conversation = {
  appDocumentUrl: vi.fn(async () => undefined),
  runAppCommand: vi.fn(),
} as unknown as Parameters<typeof appHostOf>[0];

describe('appHostOf', () => {
  const windowOpen = vi.fn();

  beforeEach(() => {
    windowOpen.mockReset();
    vi.stubGlobal('window', { open: windowOpen, location: { origin: 'file://' } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens a link the person let an app open in their own browser', () => {
    // Without `openLink` the view refuses every link an app asks for, and its button does nothing.
    const { openLink } = appHostOf(conversation);
    expect(openLink).toBeDefined();
    openLink?.('https://tickets.sprocket.example/browse/CAT-57');
    // The address itself goes to `window.open`: main's window-open handler refuses the window and
    // hands that address to the person's browser (`shell.openExternal`, `window-manager.ts`).
    expect(windowOpen).toHaveBeenCalledTimes(1);
    expect(windowOpen).toHaveBeenCalledWith(
      'https://tickets.sprocket.example/browse/CAT-57',
      '_blank',
    );
  });
});
