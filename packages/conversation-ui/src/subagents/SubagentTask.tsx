/**
 * A subagent's task, which opens its thread: one line with the subagent's name in a message's
 * bubble, until the person opens it to the task itself.
 */
import { useId } from 'react';

import type { ItemOf } from '../items/messages.tsx';
import { ItemRow } from '../items/parts.tsx';
import { useDisclosure } from '../log/context.ts';
import { ChevronIcon } from '../log/icons.tsx';
import { Markdown } from '../markdown/Markdown.tsx';
import { TaskIcon } from './icons.tsx';

/** What a task's line says it is. */
export const TASK_WORD = 'Task';

export function SubagentTask({
  item,
  title,
}: {
  readonly item: ItemOf<'user_message'>;
  readonly title: string;
}) {
  const [opened, toggle] = useDisclosure(`task:${item.threadId}/${item.id}`);
  const id = useId();
  return (
    <ItemRow kind={item.type} status={item.status}>
      <div className="cui-msg cui-msg-person">
        <div className="cui-user-message cui-agent-task" data-open={opened || undefined}>
          <button
            aria-controls={opened ? id : undefined}
            aria-expanded={opened}
            className="cui-agent-task-line"
            onClick={toggle}
            type="button"
          >
            <TaskIcon />
            <span className="cui-agent-task-word">{TASK_WORD}</span>
            <span className="cui-agent-task-title">{title}</span>
            <ChevronIcon />
          </button>
          {opened ? (
            <div className="cui-agent-task-text" id={id}>
              <Markdown text={item.text} />
            </div>
          ) : null}
        </div>
      </div>
    </ItemRow>
  );
}
