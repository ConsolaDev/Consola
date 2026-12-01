/**
 * A session's side chats (CON-262), as an app shows them beside the conversation: a row of tabs,
 * one per side chat (t3 gave each its own tab in its right panel, `RightPanelTabs.tsx`), oldest
 * first, and the chosen one's timeline and composer below, drawn with the conversation's own
 * (`ConversationTimeline`, `ConversationComposer`), inside a drop area of its own. The app follows
 * the chosen side chat's thread (`conversation-client`'s `followThread`) and hands both their
 * props as it does the conversation's; this view opens no connection.
 *
 * - **The tabs** are a `tablist`: ← and → move between them (Home and End to the ends), and moving
 *   chooses, as a tab list's keys do. The keyboard stays on the tab: the view takes it on no other
 *   occasion, so a side chat started from the conversation's composer leaves it there.
 * - **Nothing yet**: with no side chat the view says how to start one; with one chosen whose thread
 *   has not arrived, the timeline says it is loading, as the conversation's does.
 */
import type { ThreadId } from '@consola/conversation';
import { useId, useRef } from 'react';
import type { KeyboardEvent } from 'react';

import { ConversationComposer } from '../composer/ConversationComposer.tsx';
import type { ConversationComposerProps } from '../composer/ConversationComposer.tsx';
import { ConversationDropArea } from '../composer/dropArea.tsx';
import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import type { ConversationTimelineProps } from '../timeline/ConversationTimeline.tsx';

/** What the view says where the session has no side chat. */
export const NO_SIDE_CHATS_WORDS =
  'No side chats yet. Type /side or /btw and a question in the conversation to start one.';

/** One of the session's side chats, as its tab names it. */
export interface SideChatTab {
  readonly threadId: ThreadId;
  readonly title: string;
}

export interface SideChatViewProps {
  /** The session's side chats, oldest first (`conversation-client`'s `followSideChats`). */
  readonly sideChats: readonly SideChatTab[];
  /** The one shown, or null for none. */
  readonly selected: ThreadId | null;
  /** The person chose another tab. */
  readonly onSelect: (threadId: ThreadId) => void;
  /** The shown side chat's timeline, as the app draws the conversation's; null while none. */
  readonly timeline: ConversationTimelineProps | null;
  /** The shown side chat's composer, as the app draws the conversation's; null while none. */
  readonly composer: ConversationComposerProps | null;
}

/** Each tab's words: its title, numbered where several share it (t3's "Side chat" for every one). */
function tabLabels(sideChats: readonly SideChatTab[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const chat of sideChats) counts.set(chat.title, (counts.get(chat.title) ?? 0) + 1);
  const seen = new Map<string, number>();
  return sideChats.map((chat) => {
    if ((counts.get(chat.title) ?? 0) < 2) return chat.title;
    const nth = (seen.get(chat.title) ?? 0) + 1;
    seen.set(chat.title, nth);
    return `${chat.title} ${nth}`;
  });
}

export function SideChatView({
  sideChats,
  selected,
  onSelect,
  timeline,
  composer,
}: SideChatViewProps) {
  const listId = useId();
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const labels = tabLabels(sideChats);

  if (sideChats.length === 0) {
    return (
      <div className="consola-conversation cui-side-chats" data-side-chats="none">
        <p className="cui-side-chats-empty">{NO_SIDE_CHATS_WORDS}</p>
      </div>
    );
  }

  const shownIndex = sideChats.findIndex((chat) => chat.threadId === selected);
  const moveTo = (index: number) => {
    const chat = sideChats[index];
    if (chat === undefined) return;
    onSelect(chat.threadId);
    tabs.current[index]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = shownIndex === -1 ? 0 : shownIndex;
    const last = sideChats.length - 1;
    const to =
      event.key === 'ArrowRight'
        ? from === last
          ? 0
          : from + 1
        : event.key === 'ArrowLeft'
          ? from === 0
            ? last
            : from - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (to === null) return;
    event.preventDefault();
    moveTo(to);
  };

  return (
    <div className="consola-conversation cui-side-chats" data-side-chats="some">
      <div
        aria-label="Side chats"
        className="cui-side-chats-tabs"
        onKeyDown={onKeyDown}
        role="tablist"
      >
        {sideChats.map((chat, index) => {
          const shown = index === shownIndex;
          return (
            <button
              aria-controls={`${listId}-panel`}
              aria-selected={shown}
              className="cui-side-chats-tab"
              data-shown={shown ? '' : undefined}
              id={`${listId}-tab-${index}`}
              key={chat.threadId}
              onClick={() => onSelect(chat.threadId)}
              ref={(node) => {
                tabs.current[index] = node;
              }}
              role="tab"
              tabIndex={shown || (shownIndex === -1 && index === 0) ? 0 : -1}
              type="button"
            >
              {labels[index]}
            </button>
          );
        })}
      </div>
      <div
        aria-labelledby={shownIndex === -1 ? undefined : `${listId}-tab-${shownIndex}`}
        className="cui-side-chats-panel"
        id={`${listId}-panel`}
        role="tabpanel"
      >
        {timeline === null || composer === null ? null : (
          <ConversationDropArea className="cui-side-chats-body" key={selected ?? ''}>
            <ConversationTimeline {...timeline} />
            <ConversationComposer {...composer} />
          </ConversationDropArea>
        )}
      </div>
    </div>
  );
}
