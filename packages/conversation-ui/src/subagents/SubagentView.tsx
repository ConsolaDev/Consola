/**
 * A subagent's own thread, in its parent conversation's place: a line that says whose subagent it
 * is and goes back, its task, its work, drawn by the conversation's own timeline, and the bar where
 * the composer would be. The app follows the thread and hands the timeline its props, as it does
 * the conversation's; this view opens no connection.
 */
import type { ThreadId } from '@consola/conversation';
import { cleanLabel } from '@consola/harness-core/shared/hiddenCharacters';
import { useLayoutEffect, useRef } from 'react';

import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import type { ConversationTimelineProps } from '../timeline/ConversationTimeline.tsx';
import { onlyOwnPress } from './heldKeys.ts';
import { AgentIcon } from './icons.tsx';
import { SubagentBar } from './SubagentBar.tsx';
import type { SubagentBarProps } from './SubagentBar.tsx';

export interface SubagentViewProps extends SubagentBarProps {
  /** The subagent's thread. */
  readonly threadId: ThreadId;
  /** The subagent's name. */
  readonly title: string;
  /** The conversation that started it, or the subagent that did: where `onOpenParent` goes. */
  readonly parentTitle: string;
  /**
   * What it was asked (its record's `prompt`), drawn only where its thread holds no message of it:
   * a Codex subagent's may not.
   */
  readonly task?: string | undefined;
  /** Its thread's timeline, as the app draws the conversation's; null until it follows it. */
  readonly timeline: ConversationTimelineProps | null;
  /** The person opened it, so the keyboard goes to the way back. */
  readonly takeFocus?: boolean | undefined;
}

const LOADING: ConversationTimelineProps = { projection: null, status: 'loading' };

/** The line across the top: whose subagent this is. It goes back there. */
function SubagentOf({
  parentTitle,
  onOpenParent,
  takeFocus,
}: {
  readonly parentTitle: string;
  readonly onOpenParent: () => void;
  readonly takeFocus: boolean;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const taken = useRef(false);
  // Once, as it is opened: an app that goes on saying so never takes the keyboard back.
  useLayoutEffect(() => {
    if (!takeFocus || taken.current) return;
    taken.current = true;
    back.current?.focus({ preventScroll: true });
  }, [takeFocus]);
  return (
    <div className="cui-agent-of">
      <button
        className="cui-agent-of-button"
        onClick={onOpenParent}
        onKeyDown={onlyOwnPress}
        ref={back}
        type="button"
      >
        <AgentIcon />
        <span className="cui-agent-of-words">Subagent of</span>
        <span aria-hidden="true">·</span>
        <span className="cui-agent-of-title">{cleanLabel(parentTitle)}</span>
      </button>
    </div>
  );
}

export function SubagentView({
  threadId,
  title,
  parentTitle,
  task,
  timeline,
  takeFocus = false,
  onOpenParent,
  ...bar
}: SubagentViewProps) {
  const props = timeline ?? LOADING;
  const name = cleanLabel(title);
  // As the timeline reads it: a stored record, and a thread its host refused, run nothing here.
  const live = props.status !== undefined && props.status !== 'failed';
  return (
    <div className="consola-conversation cui-agent-view" key={threadId}>
      <ConversationTimeline
        aria-label={name}
        {...props}
        lead={
          <SubagentOf onOpenParent={onOpenParent} parentTitle={parentTitle} takeFocus={takeFocus} />
        }
        task={task}
        taskTitle={name}
      />
      <SubagentBar live={live} {...bar} onOpenParent={onOpenParent} />
    </div>
  );
}
