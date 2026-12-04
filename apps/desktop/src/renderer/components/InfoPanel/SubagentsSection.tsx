import type { Session } from '../../../shared/workspace';
import { useHeldSubagents } from '../../hooks/useHeldSubagents';
import { runningNote } from '../../infoPanel/subagentLines';
import { SessionSubagentRows } from '../Conversation';
import { InfoSection } from './InfoSection';

/**
 * The subagents of a session's conversation, under the heading Lineage (t3's word: who started
 * whom), only while it has any. It reads what the window holds
 * of the conversation, and never opens one; its rows are loaded, and drawn, while it is open.
 */
export function SubagentsSection({ session }: { session: Session }) {
  const subagents = useHeldSubagents(session);
  if (subagents === null || (subagents.list.length === 0 && subagents.path.length === 0)) {
    return null;
  }
  return (
    <InfoSection id="subagents" title="Lineage" note={runningNote(subagents.running)}>
      <SessionSubagentRows
        // A list shown whole is the one the person opened.
        key={subagents.path.at(-1)?.threadId ?? session.id}
        session={session}
        subagents={subagents}
      />
    </InfoSection>
  );
}
