import { useState } from 'react';
import { ArrowUp } from 'lucide-react';
import {
  isSubagentActive,
  SubagentAvatar,
  SubagentElapsed,
  subagentStatusWord,
} from '@consola/conversation-ui';
import type { Session } from '../../../shared/workspace';
import type { SessionSubagents } from '../../hooks/useHeldSubagents';
import { glanceOf } from '../../infoPanel/subagentLines';
import { InfoRow } from '../InfoPanel/InfoRow';

const ICON_SIZE = 14;
/** Wider than a row's icon, so its ring shows, and no wider than their column's room. */
const AVATAR_SIZE = 18;

/** A conversation's state, in a subagent's words. */
const CONVERSATION_WORDS = { working: 'Working', waiting: 'Waiting', idle: 'Idle' } as const;

/**
 * What a row opens or goes back to puts another row in its place, under the pointer: the second
 * press of a double-click is none of that row's. The keyboard's press counts none.
 */
const firstPress =
  (act: () => void) =>
  (event: Pick<MouseEvent, 'detail'>): void => {
    if (event.detail <= 1) act();
  };

type Row = SessionSubagents['list'][number];

/**
 * The info panel's Subagents section: a row for each subagent of what the pane shows, which opens
 * it, and, inside a subagent, its parent first, which goes back. Loaded with the conversation's
 * view, whose avatar and clock it draws (`Conversation/index.tsx`).
 */
export default function SubagentRows({
  session,
  subagents,
}: {
  session: Session;
  subagents: SessionSubagents;
}) {
  const { list, path, offered, actions } = subagents;
  const [all, setAll] = useState(false);
  const glance = glanceOf(list, (row) => isSubagentActive(row.status));
  const rows = all ? list : glance;
  return (
    <>
      {path.length > 0 && <ParentRow session={session} subagents={subagents} />}
      {rows.map((row) => (
        <SubagentRow key={row.id} row={row} onOpen={offered ? actions.open : undefined} />
      ))}
      {glance.length < list.length && (
        <button type="button" className="info-subagents-more" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${list.length}`}
        </button>
      )}
    </>
  );
}

/** The conversation or the subagent that started the one shown: where Open parent goes. */
function ParentRow({ session, subagents }: { session: Session; subagents: SessionSubagents }) {
  const parent = subagents.path.at(-2);
  const name = parent?.title ?? session.name;
  const word =
    parent === undefined
      ? CONVERSATION_WORDS[subagents.conversation]
      : parent.record && subagentStatusWord(parent.record.status);
  return (
    <InfoRow
      icon={<ArrowUp size={ICON_SIZE} />}
      label={
        <>
          <span className="info-row-muted">Parent </span>
          <span className="info-subagent-name">{name}</span>
        </>
      }
      value={word}
      title={name}
      ariaLabel={`Back to ${name}`}
      aria-description={word ?? undefined}
      onActivate={firstPress(subagents.actions.back)}
    />
  );
}

function SubagentRow({
  row,
  onOpen,
}: {
  row: Row;
  onOpen: ((threadId: NonNullable<Row['childThreadId']>) => void) | undefined;
}) {
  const { childThreadId, status, title } = row;
  const word = subagentStatusWord(status);
  // The ring says the rest, and its time that it works or is done.
  const timed = status === 'running' || status === 'waiting' || status === 'completed';
  const opens = onOpen !== undefined && childThreadId !== null;
  return (
    <InfoRow
      icon={
        <span className="info-subagent-avatar">
          <SubagentAvatar driver={row.driver} status={status} size={AVATAR_SIZE} />
        </span>
      }
      label={<span className="info-subagent-name">{title}</span>}
      value={
        <>
          {timed ? <SubagentElapsed agent={row} /> : word}
          {!opens && timed && <span className="sr-only">{word}</span>}
        </>
      }
      title={`${title}: ${word}`}
      ariaLabel={opens ? `Open ${title}` : undefined}
      aria-description={opens ? word : undefined}
      onActivate={opens ? firstPress(() => onOpen(childThreadId)) : undefined}
    />
  );
}
