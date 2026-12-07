/**
 * A click on a web link the view draws, handed to the embedding app (`onOpenLink`), which may open
 * it where its own setting says (the desktop's in-app browser, as t3's "Open links in" does)
 * instead of apart from the page. The view reads no setting: it says which keys were held and which
 * button was pressed, and the app decides. A link the app does not take opens apart from the page
 * (`target="_blank"`), as every link does when the app hands no `onOpenLink`. A middle-click fires
 * no `click`, so it always keeps the link's own way.
 */
import type { MouseEvent, MouseEventHandler } from 'react';

import { useConversationView } from '../context.ts';
import { webAddress } from '../markdown/imagePolicy.ts';

/** What a click on a link held and pressed, so the app can tell a plain click from the rest. */
export interface LinkClick {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly button: number;
}

/** A click's keys and button, as `onOpenLink` is told them. */
export const linkClickOf = (event: MouseEvent): LinkClick => ({
  metaKey: event.metaKey,
  ctrlKey: event.ctrlKey,
  shiftKey: event.shiftKey,
  altKey: event.altKey,
  button: event.button,
});

/**
 * The click handler of a link to `href`: the app's `onOpenLink` is asked, and when it answers that
 * it opened the link itself, the page's own opening is stopped. Only a web address (`webAddress`:
 * http or https, written out in full) is handed over, never an email. Undefined without
 * `onOpenLink`, so the link is drawn as it always is.
 */
export function useLinkClick(
  href: string | undefined,
): MouseEventHandler<HTMLAnchorElement> | undefined {
  const { onOpenLink } = useConversationView();
  if (onOpenLink === undefined || href === undefined || webAddress(href) === null) return undefined;
  return (event) => {
    if (onOpenLink(href, linkClickOf(event))) event.preventDefault();
  };
}
