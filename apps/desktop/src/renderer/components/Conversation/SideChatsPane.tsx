import type { ChatAttachment } from '@consola/conversation';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { SideChatView } from '@consola/conversation-ui';
import type { ComposerMenusSource } from '@consola/conversation-ui';
import '@consola/conversation-ui/styles.css';
import { CONVERSATION_IMAGE_ORIGINS } from '../../../shared/machineConversation';
import type { TabFacts } from '../../sidePanel/tabKinds';
import { conversationBridge } from '../../services/conversationBridge';
import { sessionConversationFor } from '../../services/sessionConversation';
import type { SideChatFollow } from '../../services/sessionConversation';
import { useSettingsStore } from '../../stores/settingsStore';
import { isMac } from '../../utils/platform';
import { useQuestionDrafts } from './composerDrafts';
import { conversationLinkHandler, conversationLinkMenu } from './conversationLinks';
import { useSessionFolder } from './sessionFolder';

/** What a side chat's own composer says of `/side`: side chats do not nest (t3's words). */
export const SIDE_CHATS_DO_NOT_NEST = 'Side chats cannot start side chats.';

/** What the tab says where the host offers no side chats. */
export const NO_SIDE_CHATS_ON_HOST = 'This conversation’s host does not offer side chats.';

/** The thread no side chat has. */
const NO_SIDE_CHAT = '';

const NOT_FOLLOWED: SideChatFollow = {
  view: () => null,
  subscribe: () => () => {},
};

/**
 * The session's side chats in the side panel (CON-262): `@consola/conversation-ui`'s
 * `SideChatView`, a tab per side chat (t3 gave each its own right-panel tab; the side panel holds
 * a kind once, so they share this one) and the chosen one's timeline and composer, the
 * conversation's own. The conversation the window holds for the session (the pane's) lists them
 * and follows the chosen one over its port, so a side chat goes on, and is followed, while this
 * tab is behind another. The newest is shown until the person chooses one, and `/side` chooses the
 * one it started. Nothing here takes the keyboard.
 *
 * Its composer runs its commands through the conversation, as the pane's do (each names the side
 * chat's thread, which the host serves to this session alone), with the same menus but `/side`,
 * which a side chat refuses, and attachments, which the host stores for a side chat too. Its
 * timeline reads an opened row, shortens its paths and opens an edited file as the pane's does:
 * a side chat works in the session's own folder. Its links open as the pane's do (`onOpenLink`,
 * by "Open links in"), with the same menu (`linkMenu`). An MCP app in a side chat draws as its tool's plain row: main serves an
 * app's document for the session's own thread alone.
 */
export default function SideChatsPane({ facts }: { facts: TabFacts }) {
  const { id, claudeSessionId } = facts.session;
  const folder = useSessionFolder(facts);
  const toolCallVisibility = useSettingsStore((state) => state.toolCallVisibility);
  const conversation = useMemo(
    () => sessionConversationFor({ id, claudeSessionId }),
    [id, claudeSessionId],
  );
  const view = useSyncExternalStore(conversation.subscribe, conversation.view);
  const selected = view.selectedSideChat ?? view.sideChats.at(-1)?.threadId ?? null;
  const follow = selected === null ? NOT_FOLLOWED : conversation.sideChat(selected);
  const thread = useSyncExternalStore(follow.subscribe, follow.view);
  const [questionDrafts, changeQuestionDrafts] = useQuestionDrafts(id, selected ?? NO_SIDE_CHAT);
  const loadLocalImage = useCallback(
    (path: string) => conversationBridge.readImage(id, path),
    [id],
  );
  const openLink = useMemo(() => conversationLinkHandler(id), [id]);
  const linkMenu = useMemo(() => conversationLinkMenu(id), [id]);
  const loadAttachmentImage = useCallback(
    async (attachment: ChatAttachment) =>
      selected === null ? undefined : conversation.loadAttachmentImage(selected, attachment),
    [conversation, selected],
  );
  const providerDriver = view.provider?.driver;
  const menus = useMemo<ComposerMenusSource | undefined>(
    () =>
      providerDriver === undefined
        ? undefined
        : {
            provider: providerDriver,
            catalog: view.composerCatalog,
            checkCatalog: conversation.checkComposerCatalog,
            reloadCatalog: conversation.reloadComposerCatalog,
            searchPaths: conversation.searchComposerPaths,
            freshContext: view.freshContext,
            sideChat: {
              disabledReason: SIDE_CHATS_DO_NOT_NEST,
              start: async () => ({ started: false, reason: SIDE_CHATS_DO_NOT_NEST }),
            },
          },
    [conversation, providerDriver, view.composerCatalog, view.freshContext],
  );

  if (view.sideChatsOffered === false) {
    return (
      <div className="conversation-pane side-chats-pane" data-side-chats-pane>
        <p className="conversation-notice">{NO_SIDE_CHATS_ON_HOST}</p>
      </div>
    );
  }
  const phase = view.conversation?.phase ?? 'live';
  const projection = thread?.stream.projection ?? null;
  return (
    <div className="conversation-pane side-chats-pane" data-side-chats-pane>
      <SideChatView
        sideChats={view.sideChats}
        selected={selected}
        onSelect={conversation.selectSideChat}
        timeline={
          selected === null
            ? null
            : {
                projection,
                status: thread?.status ?? 'loading',
                error: thread?.error ?? null,
                imageOrigins: CONVERSATION_IMAGE_ORIGINS,
                loadLocalImage,
                loadAttachmentImage,
                skills: view.composerCatalog.skills,
                itemSource: view.itemSource,
                toolCallVisibility,
                onOpenLink: openLink,
                linkMenu,
                ...folder,
                'aria-label': 'Side chat',
              }
        }
        composer={
          selected === null
            ? null
            : {
                threadId: selected,
                projection,
                phase,
                status: thread?.status ?? null,
                runCommand: conversation.runCommand,
                questionDrafts,
                onQuestionDraftsChange: changeQuestionDrafts,
                allowAttachments: true,
                keys: isMac ? 'mac' : 'other',
                menus: phase === 'live' ? menus : undefined,
                'aria-label': 'Message to the side chat',
              }
        }
      />
    </div>
  );
}
