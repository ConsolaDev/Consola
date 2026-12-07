import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appHostOf, LINK_COOLDOWN_MS, LINK_NEEDS_A_CLICK } from './appHost';

const conversation = {
  appDocumentUrl: vi.fn(async () => undefined),
  runAppCommand: vi.fn(),
} as unknown as Parameters<typeof appHostOf>[0];

const TICKET = 'https://tickets.sprocket.example/browse/CAT-57';

describe('appHostOf', () => {
  const windowOpen = vi.fn();

  beforeEach(() => {
    windowOpen.mockReset();
    vi.stubGlobal('window', { open: windowOpen, location: { origin: 'file://' } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The page's user activation, as Chromium says it: a click in the app's frame gives it. */
  const activation = (isActive: boolean | undefined) =>
    vi.stubGlobal(
      'navigator',
      isActive === undefined ? {} : { userActivation: { isActive, hasBeenActive: true } },
    );

  it("opens an app's link in the person's default browser while the page holds a click's activation", () => {
    activation(true);
    // Without `openLink` the view refuses every link an app asks for.
    const { openLink } = appHostOf(conversation);
    expect(openLink).toBeDefined();
    openLink?.(TICKET);
    // The address itself goes to `window.open`: main's window-open handler refuses the window and
    // hands that address to the person's browser (`shell.openExternal`, `window-manager.ts`).
    expect(windowOpen).toHaveBeenCalledTimes(1);
    expect(windowOpen).toHaveBeenCalledWith(TICKET, '_blank', 'noopener,noreferrer');
  });

  it('refuses a link with no click to open it, in t3’s words, and opens nothing', () => {
    const { openLink } = appHostOf(conversation);
    activation(false);
    expect(() => openLink?.(TICKET)).toThrow(LINK_NEEDS_A_CLICK);
    // A page that cannot say whether it was clicked opens nothing either.
    activation(undefined);
    expect(() => openLink?.(TICKET)).toThrow(LINK_NEEDS_A_CLICK);
    expect(LINK_NEEDS_A_CLICK).toBe('Links open only from a click in the app.');
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it('refuses a second link within the pause after one opens, even with the activation still held', () => {
    let now = 5_000;
    const { openLink } = appHostOf(conversation, () => now);
    // Chromium may not have spent the click's activation yet when main refused the window.
    activation(true);
    openLink?.(TICKET);
    now += LINK_COOLDOWN_MS - 1;
    expect(() => openLink?.(`${TICKET}?again`)).toThrow(LINK_NEEDS_A_CLICK);
    expect(windowOpen).toHaveBeenCalledTimes(1);
    expect(windowOpen).toHaveBeenCalledWith(TICKET, '_blank', 'noopener,noreferrer');
  });

  it('opens a link a new click asks for once the pause is over', () => {
    let now = 5_000;
    const { openLink } = appHostOf(conversation, () => now);
    activation(true);
    openLink?.(TICKET);
    now += LINK_COOLDOWN_MS;
    openLink?.(`${TICKET}?again`);
    expect(windowOpen).toHaveBeenCalledTimes(2);
    expect(windowOpen).toHaveBeenLastCalledWith(`${TICKET}?again`, '_blank', 'noopener,noreferrer');
    // The pause starts again from the second open.
    now += 1;
    expect(() => openLink?.(TICKET)).toThrow(LINK_NEEDS_A_CLICK);
    expect(windowOpen).toHaveBeenCalledTimes(2);
  });

  it('keeps the pause per app host: another conversation’s app is not held by it', () => {
    const now = 5_000;
    const first = appHostOf(conversation, () => now);
    const second = appHostOf(conversation, () => now);
    activation(true);
    first.openLink?.(TICKET);
    second.openLink?.(TICKET);
    expect(windowOpen).toHaveBeenCalledTimes(2);
    expect(LINK_COOLDOWN_MS).toBe(1000);
  });
});
