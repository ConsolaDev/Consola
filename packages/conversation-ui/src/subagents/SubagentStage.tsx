/**
 * Where a conversation and its subagents take each other's place: what is shown slides in a little
 * as it fades, from the right on the way in and from the left on the way back. What was there
 * first does not move, nor does anything when the person prefers less motion.
 *
 * The second press of a double-click lands on what took the place of what the first one pressed
 * (Send, where Open parent was): it is no press there.
 */
import { useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';

export interface SubagentStageProps {
  /** What is shown: the thread's id. A new one is drawn anew. */
  readonly viewKey: string;
  /** How deep it is: 0 for the conversation, 1 for a subagent of it, 2 for a subagent of that. */
  readonly depth: number;
  readonly children: ReactNode;
}

export function SubagentStage({ viewKey, depth, children }: SubagentStageProps) {
  const [shown, setShown] = useState({ viewKey, depth, way: undefined as string | undefined });
  if (shown.viewKey !== viewKey || shown.depth !== depth) {
    const way = shown.viewKey === viewKey ? shown.way : depth < shown.depth ? 'back' : 'in';
    setShown({ viewKey, depth, way });
  }
  /** The view in which a press has begun, or the one there at first. */
  const pressedIn = useRef(viewKey);
  const onMouseDownCapture = (event: MouseEvent) => {
    if (event.detail <= 1) pressedIn.current = viewKey;
  };
  const onClickCapture = (event: MouseEvent) => {
    if (event.detail <= 1 || pressedIn.current === viewKey) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div
      className="consola-conversation cui-agent-stage"
      data-way={shown.way}
      key={viewKey}
      onClickCapture={onClickCapture}
      onMouseDownCapture={onMouseDownCapture}
    >
      {children}
    </div>
  );
}
