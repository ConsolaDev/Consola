import { useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import * as ContextMenu from '@radix-ui/react-context-menu';
import { otherGroup, tabMenuItems } from '../../sidePanel/layout';
import type { GroupId, TabId, TabMenuItem } from '../../sidePanel/layout';
import type { TabFacts } from '../../sidePanel/tabKinds';
import { layoutOf, useSidePanelStore } from '../../stores/sidePanelStore';
import { closeSidePanelTabs } from './closeTabs';
import {
  focusTrigger,
  keyboardAfterClose,
  keyboardInTab,
  keyboardInTabPage,
  keyboardToConversation,
} from './keyboardAfterClose';

const ITEM_LABELS: Record<TabMenuItem, string> = {
  close: 'Close',
  move: 'Move to other group',
  'split-down': 'Split down',
  'split-right': 'Split right',
};

/**
 * A tab's menu, in its session's layout: what `tabMenuItems` offers, from a
 * right-click on the tab, or
 * from Shift+F10 or the menu key while its trigger has the keyboard. Those
 * keys send the tab a `contextmenu` at the trigger's bottom-left, so the menu
 * opens under the tab rather than at the pointer.
 *
 * Every item takes the tab out of its bar, and this menu with it. When the
 * keyboard was in the tab, on it or in what it shows (the Files tree, the
 * shell), it follows the tab to its trigger in the bar it moved to, or, once
 * the tab closed, goes where `keyboardAfterClose` sends it: what the tab
 * shows goes with it, and is never given the keyboard itself. Otherwise it
 * goes back to where it was, as the menu always does: a right-click from the
 * conversation leaves the keyboard there. Close goes the way every close
 * goes (`closeSidePanelTabs`): a terminal's may ask first, and the keyboard
 * is placed once the tab is gone.
 *
 * The content draws over a page (`dropdown-content`): a page sits above the
 * layout, over its slot, and a menu beside the Browser tab would otherwise be
 * drawn beneath it.
 */
export function TabMenu({
  facts,
  groupId,
  tab,
  children,
}: {
  facts: TabFacts;
  groupId: GroupId;
  tab: TabId;
  children: ReactNode;
}) {
  const sessionId = facts.session.id;
  const layout = useSidePanelStore((state) => layoutOf(state, sessionId));
  const tabRef = useRef<HTMLElement>(null);
  // Set when the menu opens with the keyboard in the tab: where it goes should the tab close.
  const keyboardOnTab = useRef<(() => boolean) | null>(null);
  // Set when the menu opens with the keyboard in the page the tab shows.
  const keyboardInItsPage = useRef(false);
  // Where the keyboard was as the menu opened: a close's question gives it back there.
  const keyboardBefore = useRef<Element | null>(null);
  const chosen = useRef<TabMenuItem | null>(null);

  const act: Record<TabMenuItem, () => void> = {
    close: () =>
      void closeSidePanelTabs({
        facts,
        groupId,
        tabs: tab,
        keyboard: {
          handOn:
            keyboardOnTab.current ?? (keyboardInItsPage.current ? keyboardToConversation : null),
          before: keyboardBefore.current,
        },
      }),
    move: () => {
      const store = useSidePanelStore.getState();
      const other = otherGroup(layoutOf(store, sessionId), groupId);
      if (other) store.moveTab(sessionId, tab, other.id, other.tabs.length);
    },
    'split-down': () =>
      useSidePanelStore.getState().splitWithTab(sessionId, groupId, tab, 'bottom'),
    'split-right': () =>
      useSidePanelStore.getState().splitWithTab(sessionId, groupId, tab, 'right'),
  };

  const onOpenChange = (open: boolean) => {
    const wrapper = tabRef.current;
    if (!open || !wrapper) return;
    chosen.current = null;
    keyboardBefore.current = document.activeElement;
    keyboardOnTab.current = keyboardInTab(wrapper) ? keyboardAfterClose(wrapper) : null;
    keyboardInItsPage.current = keyboardInTabPage(wrapper);
  };

  // Once an item has taken the tab out of its bar. Dismissed, or opened with
  // the keyboard elsewhere, the menu hands it back to where it was itself, as
  // it also does should no place be found here. With the keyboard in the tab
  // or in the page it shows, Close leaves it to the close, which places it
  // once the tab is gone: the tab's own place after the close, or the
  // conversation for a page, which goes with its tab. Moved, the tab keeps
  // the keyboard on its trigger, and a page stays drawn, so the menu hands
  // the keyboard back as it does from anywhere else.
  const placeKeyboard = (event: Event) => {
    const afterClose = keyboardOnTab.current;
    const inItsPage = keyboardInItsPage.current;
    const item = chosen.current;
    keyboardOnTab.current = null;
    keyboardInItsPage.current = false;
    keyboardBefore.current = null;
    chosen.current = null;
    if (!item) return;
    if (item === 'close') {
      if (afterClose || inItsPage) event.preventDefault();
    } else if (afterClose && focusTrigger(tab)) {
      event.preventDefault();
    }
  };

  // macOS sends no `contextmenu` for these keys, so the tab is sent one.
  const openFromKeyboard = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    if (!(event.target instanceof HTMLElement)) return;
    event.preventDefault();
    const box = event.target.getBoundingClientRect();
    event.currentTarget.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: box.left,
        clientY: box.bottom,
      }),
    );
  };

  return (
    <ContextMenu.Root onOpenChange={onOpenChange}>
      <ContextMenu.Trigger asChild ref={tabRef} onKeyDown={openFromKeyboard}>
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className="dropdown-content dropdown-content-compact"
          onCloseAutoFocus={placeKeyboard}
        >
          {tabMenuItems(layout, groupId, tab).map((item) => (
            <ContextMenu.Item
              key={item}
              className="dropdown-item"
              onSelect={() => {
                chosen.current = item;
                act[item]();
              }}
            >
              {ITEM_LABELS[item]}
            </ContextMenu.Item>
          ))}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
