import { MessagesSquare } from 'lucide-react';
import type { Session } from '../../../shared/workspace';
import { useHeldSideChats } from '../../hooks/useHeldSideChats';
import type { SessionSideChats } from '../../hooks/useHeldSideChats';
import { sideChatLabels } from '../../infoPanel/sideChatLines';
import { useSidePanelStore } from '../../stores/sidePanelStore';
import { InfoRow } from './InfoRow';
import { InfoSection } from './InfoSection';

const ICON_SIZE = 14;

/**
 * The conversation's side chats (`/side`, `/btw`), oldest first, as the Side chats tab lists them.
 * There only while the session's conversation has any. It reads the list the window already holds
 * and asks the host nothing; a row opens the Side chats tab on that side chat.
 */
export function SideChatsSection({ session }: { session: Session }) {
  const sideChats = useHeldSideChats(session);
  if (sideChats === null || sideChats.list.length === 0) return null;
  return (
    <InfoSection id="side-chats" title="Side chats" note={String(sideChats.list.length)}>
      <SideChatRows sessionId={session.id} sideChats={sideChats} />
    </InfoSection>
  );
}

function SideChatRows({
  sessionId,
  sideChats,
}: {
  sessionId: string;
  sideChats: SessionSideChats;
}) {
  const openKind = useSidePanelStore((state) => state.openKind);
  const labels = sideChatLabels(sideChats.list);
  return (
    <>
      {sideChats.list.map((chat, index) => {
        const label = labels[index] ?? chat.title;
        return (
          <InfoRow
            key={chat.threadId}
            icon={<MessagesSquare size={ICON_SIZE} />}
            label={label}
            title={label}
            ariaLabel={`${label}. Open Side chats`}
            onActivate={() => {
              // The tab shows the chosen one, so choose first: it then opens on this side chat.
              sideChats.select(chat.threadId);
              openKind(sessionId, 'side-chats');
            }}
          />
        );
      })}
    </>
  );
}
