/**
 * The menu a web link the view draws opens, as t3's chat opens one on its links
 * (`externalLinkContextMenu.ts`): on a right-click, or on the keyboard's menu key or Shift+F10 while
 * the link has the keyboard. "Open in integrated browser" where the app has one, "Open in system
 * browser" and "Copy Link", each with the address exactly as the link holds it. Only when the
 * embedding app hands the view `linkMenu` (the desktop does; cloud-web hands none), and only on a
 * web address (`webAddress`), never an email. Without it the link is drawn as it always is.
 *
 * The view opens nothing itself: each item is the app's way to open the address, but for the copy,
 * which goes through `copy/useCopy.ts` and is said politely to a screen reader, as the copy
 * buttons say theirs. Choosing an item closes the menu, and the keyboard goes back to the link.
 * The view reads no setting: the person chose where the link opens.
 */
import { ContextMenu } from '@radix-ui/themes';
import { useCallback, useRef } from 'react';
import type { KeyboardEvent, ReactElement, SyntheticEvent } from 'react';

import { useConversationView } from '../context.ts';
import { useCopy } from '../copy/useCopy.ts';
import { webAddress } from '../markdown/imagePolicy.ts';

/** How the embedding app opens a web link the person chose a way for, from its menu. */
export interface ConversationLinkMenu {
  /**
   * Opens the address in the app's own browser (the desktop's Browser tab). Without it, the menu
   * offers no such item.
   */
  readonly openInApp?: ((url: string) => void) | undefined;
  /** Opens the address in the person's default browser. */
  readonly openInSystem: (url: string) => void;
}

/** What the menu's items say, in t3's words. */
export const LINK_MENU_WORDS = {
  openInApp: 'Open in integrated browser',
  openInSystem: 'Open in system browser',
  copy: 'Copy Link',
} as const;

/** What a screen reader is told once a copy is done, or refused. */
export const LINK_COPY_SAID = {
  idle: '',
  copied: 'Link copied',
  failed: 'Could not copy the link',
} as const;

/** Whether a key asks for the menu of what has the keyboard: the menu key, or Shift+F10. */
export const asksForMenu = (event: Pick<KeyboardEvent, 'key' | 'shiftKey'>): boolean =>
  event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');

/**
 * Opens a link's menu from the keyboard. Chromium on a Mac turns neither key into a `contextmenu`,
 * and elsewhere the one it sends comes after the key, so the view sends its own, from the link's
 * lower left corner (where the menu opens, as t3's does), and stops the page's.
 */
function openFromKeyboard(event: KeyboardEvent<HTMLElement>): void {
  if (!asksForMenu(event)) return;
  event.preventDefault();
  const link = event.currentTarget;
  const bounds = link.getBoundingClientRect();
  link.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: bounds.left,
      clientY: bounds.bottom,
    }),
  );
}

/**
 * The menu is drawn in a portal, but React carries its events on to the link's own ancestors: a
 * folded message would open as the keyboard reached an item under it. They end at the menu.
 */
const endHere = (event: SyntheticEvent) => event.stopPropagation();

/**
 * `link`, an anchor to `href`, with its menu when the app hands the view `linkMenu` and `href` is a
 * web address; otherwise `link` as it is.
 */
export function WithLinkMenu({
  href,
  children,
}: {
  readonly href: string | undefined;
  readonly children: ReactElement;
}) {
  const { linkMenu } = useConversationView();
  if (linkMenu === undefined || href === undefined || webAddress(href) === null) return children;
  return (
    <LinkMenu href={href} menu={linkMenu}>
      {children}
    </LinkMenu>
  );
}

function LinkMenu({
  href,
  menu,
  children,
}: {
  readonly href: string;
  readonly menu: ConversationLinkMenu;
  readonly children: ReactElement;
}) {
  const { state, copy } = useCopy();
  // The link itself, which the keyboard goes back to as the menu closes.
  const link = useRef<HTMLElement | null>(null);
  const holdLink = useCallback((element: HTMLElement | null) => {
    link.current = element;
  }, []);
  const { openInApp, openInSystem } = menu;
  return (
    <>
      <ContextMenu.Root>
        <ContextMenu.Trigger onKeyDown={openFromKeyboard} ref={holdLink}>
          {children}
        </ContextMenu.Trigger>
        <ContextMenu.Content
          className="consola-conversation cui-link-menu"
          color="gray"
          onBlur={endHere}
          onClick={endHere}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            link.current?.focus({ preventScroll: true });
          }}
          onFocus={endHere}
          onKeyDown={endHere}
          size="2"
          variant="soft"
        >
          {openInApp === undefined ? null : (
            <ContextMenu.Item onSelect={() => openInApp(href)}>
              {LINK_MENU_WORDS.openInApp}
            </ContextMenu.Item>
          )}
          <ContextMenu.Item onSelect={() => openInSystem(href)}>
            {LINK_MENU_WORDS.openInSystem}
          </ContextMenu.Item>
          <ContextMenu.Item onSelect={() => void copy(() => href)}>
            {LINK_MENU_WORDS.copy}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Root>
      <span aria-live="polite" className="cui-visually-hidden">
        {LINK_COPY_SAID[state]}
      </span>
    </>
  );
}
