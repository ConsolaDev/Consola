import { ShowMessageMetaContext } from '../items/messageParts.tsx';
import { TurnItemView } from '../items/TurnItemView.tsx';
import { McpSignInGroupView } from '../items/notices.tsx';
import { FoldView, ThinkingView, WorkingView } from '../log/TurnLines.tsx';
import { WorkEntryView } from '../log/WorkEntry.tsx';
import { SubagentsEntryView } from '../subagents/SubagentsEntry.tsx';
import type { TimelineEntry } from './entries.ts';

/** One entry of the timeline's list. */
export function TimelineEntryView({ entry }: { readonly entry: TimelineEntry }) {
  switch (entry.kind) {
    case 'mcp_sign_in_group':
      return <McpSignInGroupView items={entry.items} />;
    case 'work':
      return entry.subagents ? (
        <SubagentsEntryView entry={entry} />
      ) : (
        <WorkEntryView entry={entry} />
      );
    case 'working':
      return <WorkingView entry={entry} />;
    case 'thinking':
      return <ThinkingView entry={entry} />;
    case 'turn_fold':
    case 'attempt_fold':
      return <FoldView entry={entry} />;
    default:
      return (
        // Only a turn's last answer has its copy button and its time.
        <ShowMessageMetaContext.Provider value={entry.endsTurn === true}>
          <TurnItemView item={entry.item} />
        </ShowMessageMetaContext.Provider>
      );
  }
}
