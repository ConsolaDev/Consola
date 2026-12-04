import { Fragment } from 'react';
import type { OpenSubagent } from '../../services/conversationSubagents';

/**
 * The header's trail while a subagent is open: the session's name, which goes
 * back to the conversation, then each open subagent. The last is the one
 * shown; each before it goes back to itself.
 */
export function SubagentTrail({
  sessionName,
  path,
  onGoTo,
}: {
  sessionName: string;
  path: readonly OpenSubagent[];
  /** Goes back to the subagent at a depth of the path; 0 is the conversation. */
  onGoTo: (depth: number) => void;
}) {
  return (
    <>
      <button
        type="button"
        className="workspace-view-session workspace-view-crumb"
        title={`Back to ${sessionName}`}
        onClick={() => onGoTo(0)}
      >
        {sessionName}
      </button>
      {path.map(({ threadId, title }, index) => (
        <Fragment key={threadId}>
          <span className="workspace-view-separator">/</span>
          {index < path.length - 1 ? (
            <button
              type="button"
              className="workspace-view-subagent workspace-view-crumb"
              title={`Back to ${title}`}
              onClick={() => onGoTo(index + 1)}
            >
              {title}
            </button>
          ) : (
            <span className="workspace-view-subagent" title={title} aria-current="page">
              {title}
            </span>
          )}
        </Fragment>
      ))}
    </>
  );
}
