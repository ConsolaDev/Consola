/** What people and agents say: messages, thinking, plans, to-do lists and notifications. */
import type { ChatAttachment, OrchestrationV2TurnItem } from '@consola/conversation';

import type { InlineSkill } from '@consola/conversation-client/shared/inline-skills';
import { formatDuration } from '@consola/conversation-client/shared/duration';
import { useContext, useId, useMemo, useState } from 'react';

import { AttachmentStrip } from '../attachments/AttachmentStrip.tsx';
import { useLoadedImages } from '../attachments/useLoadedImages.ts';
import { useConversationView } from '../context.ts';
import { CopyAction } from '../copy/IconAction.tsx';
import { useDisclosure } from '../log/context.ts';
import { LogIcon } from '../log/icons.tsx';
import type { LogIconName } from '../log/icons.tsx';
import { LogLine } from '../log/LogLine.tsx';
import { attachmentPreviewAllowed } from '../markdown/imagePolicy.ts';
import { messageCopyText } from '../markdown/copyText.ts';
import { Markdown } from '../markdown/Markdown.tsx';
import { SubagentTask } from '../subagents/SubagentTask.tsx';
import { hostPresentation } from './hostMessages.ts';
import { Folded, MessageMeta, ShowMessageMetaContext } from './messageParts.tsx';
import { Disclosure, formatBytes, ItemRow, StatusBadge, Tag } from './parts.tsx';
import type { ItemStatus } from './parts.tsx';
import { readPlan } from './plan.ts';
import { StepItem } from './StepItem.tsx';

export type ItemOf<K extends OrchestrationV2TurnItem['type']> = Extract<
  OrchestrationV2TurnItem,
  { type: K }
>;

const NO_ATTACHMENTS: readonly ChatAttachment[] = [];

/**
 * A message's attachments: an image the app has a preview of, or loads, as a thumbnail that opens
 * the lightbox over the message's images, anything else as a tile with its name and size.
 */
function Attachments({ attachments }: { readonly attachments: readonly ChatAttachment[] }) {
  const { attachmentPreviewUrl } = useConversationView();
  const loadedImage = useLoadedImages(attachments);
  return (
    <AttachmentStrip
      attachments={attachments.map((attachment) => {
        const preview =
          attachment.type === 'image' ? attachmentPreviewUrl?.(attachment) : undefined;
        const loaded = preview === undefined ? loadedImage(attachment) : 'none';
        return {
          key: attachment.id,
          name:
            'name' in attachment && typeof attachment.name === 'string'
              ? attachment.name
              : 'Attachment',
          sizeText:
            'sizeBytes' in attachment && typeof attachment.sizeBytes === 'number'
              ? formatBytes(attachment.sizeBytes)
              : null,
          image:
            preview !== undefined && attachmentPreviewAllowed(preview)
              ? { url: preview }
              : loaded instanceof Blob
                ? { file: loaded }
                : undefined,
          loading: loaded === 'loading',
        };
      })}
    />
  );
}

const SENDERS: Partial<Record<ItemOf<'user_message'>['createdBy'], string>> = {
  agent: 'Sent by an agent',
  system: 'Sent by Consola',
};

const NO_SKILLS: readonly InlineSkill[] = [];

export function UserMessageView({ item }: { readonly item: ItemOf<'user_message'> }) {
  // The person's skills and file links as chips, as the composer drew them (CON-262).
  const { skills = NO_SKILLS, hostMessages, firstMessageId, taskTitle } = useConversationView();
  const chips = useMemo(() => ({ skills }), [skills]);
  // An MCP app's message (`context.app`) is the app's words, which the person let through, and a
  // message the host dispatched itself (`hostMessages.ts`) is Consola's: neither is ever drawn as
  // the person's own.
  const app = item.context?.app;
  const host = app === undefined ? hostPresentation(item, firstMessageId, hostMessages) : undefined;
  const sender =
    app !== undefined ? `Sent by the ${app.server} app` : (host?.sender ?? SENDERS[item.createdBy]);
  const text = <Markdown chips={chips} text={item.text} />;
  const sentAt = item.startedAt ?? item.updatedAt;
  if (taskTitle !== undefined && item.messageId === firstMessageId) {
    return <SubagentTask item={item} title={taskTitle} />;
  }
  return (
    <ItemRow kind={item.type} status={item.status}>
      <div className="cui-msg cui-msg-person">
        <div
          className="cui-user-message"
          data-sender={app !== undefined ? 'mcp-app' : host === undefined ? undefined : 'host'}
        >
          {sender === undefined ? null : <div className="cui-item-detail">{sender}</div>}
          {host?.lead === undefined ? null : <p className="cui-message-lead">{host.lead}</p>}
          {host?.fold !== undefined ? (
            <Disclosure summary={host.fold}>{text}</Disclosure>
          ) : item.workflowScript === true ? (
            <Disclosure summary="A workflow's script">{text}</Disclosure>
          ) : (
            <Folded less="Show less" more="Show more">
              {text}
            </Folded>
          )}
          <Attachments attachments={item.attachments} />
          {item.status === 'failed' ? <StatusBadge status="failed" /> : null}
        </div>
        <MessageMeta
          at={sentAt.epochMilliseconds}
          end
          label="Copy message"
          // A file the person linked reads as its name, as its chip does.
          text={item.text.trim() === '' ? undefined : () => messageCopyText(item.text, true)}
        />
      </div>
    </ItemRow>
  );
}

/** An answer that is still being written, or waits to be. */
const UNFINISHED: ReadonlySet<ItemStatus> = new Set(['pending', 'running', 'waiting']);

export function AssistantMessageView({
  item,
  showMeta,
}: {
  readonly item: ItemOf<'assistant_message'>;
  /** Whether a finished answer draws its line; `ShowMessageMetaContext` says so without it. */
  readonly showMeta?: boolean | undefined;
}) {
  const shownByList = useContext(ShowMessageMetaContext);
  // New paragraphs fade in as they come, but a row drawn again never fades what it already showed.
  const [firstText] = useState(item.text);
  const finished = !item.streaming && !UNFINISHED.has(item.status);
  const endedAt = item.completedAt ?? item.updatedAt;
  return (
    <ItemRow kind={item.type} status={item.status}>
      <div
        aria-busy={item.streaming}
        className="cui-msg cui-assistant-message"
        data-streaming={(item.streaming && item.text !== firstText) || undefined}
      >
        <Markdown text={item.text} />
        <Attachments attachments={item.attachments ?? NO_ATTACHMENTS} />
        {item.streaming ? (
          <span aria-label="Writing" className="cui-streaming" role="status" />
        ) : null}
        {finished && item.status !== 'completed' ? (
          <div className="cui-msg-ended">
            <StatusBadge status={item.status} />
          </div>
        ) : null}
        {finished && (showMeta ?? shownByList) && item.text.trim() !== '' ? (
          <MessageMeta
            at={endedAt.epochMilliseconds}
            label="Copy message"
            text={() => messageCopyText(item.text, false)}
          />
        ) : null}
      </div>
    </ItemRow>
  );
}

export function ReasoningView({ item }: { readonly item: ItemOf<'reasoning'> }) {
  if (item.text.trim() === '' && !item.streaming) return <ItemRow kind={item.type}>{null}</ItemRow>;
  return <StepItem item={item} />;
}

export function ProposedPlanView({ item }: { readonly item: ItemOf<'proposed_plan'> }) {
  const { title, body } = useMemo(() => readPlan(item.markdown), [item.markdown]);
  return (
    <ItemRow kind={item.type} status={item.status} tone="request">
      <div className="cui-card cui-msg-plan">
        <div className="cui-msg-plan-header">
          <Tag color="gray">Plan</Tag>
          <span className="cui-item-label">{title ?? 'Proposed plan'}</span>
          <StatusBadge status={item.status} />
          <span className="cui-msg-plan-actions">
            <CopyAction
              label="Copy plan"
              text={() => messageCopyText(item.markdown, false).trim()}
            />
          </span>
        </div>
        <Folded less="Fold the plan" more="Show the whole plan">
          <Markdown text={body} />
        </Folded>
        {item.streaming ? (
          <span aria-label="Writing" className="cui-streaming" role="status" />
        ) : null}
      </div>
    </ItemRow>
  );
}

const STEPS = {
  pending: { label: 'To do', icon: 'step-pending' },
  running: { label: 'In progress', icon: 'step-running' },
  completed: { label: 'Done', icon: 'step-done' },
} as const;

/** A to-do list: its line, and its steps under its words. */
export function TodoListView({ item }: { readonly item: ItemOf<'todo_list'> }) {
  const done = item.steps.filter((step) => step.status === 'completed').length;
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <LogLine
        detail={
          <span className="cui-log-outcome">
            · {done} of {item.steps.length} done
          </span>
        }
        icon="todo"
        label="To-do list"
        time={item.updatedAt.epochMilliseconds}
      />
      <div className="cui-msg-todo">
        {item.explanation?.trim() ? (
          <Markdown className="cui-muted" text={item.explanation} />
        ) : null}
        <ol className="cui-msg-steps">
          {item.steps.map((step) => (
            <li className="cui-step" data-step-status={step.status} key={step.id}>
              <span aria-label={STEPS[step.status].label} className="cui-step-mark" role="img">
                <LogIcon name={STEPS[step.status].icon} />
              </span>
              <span className="cui-msg-step-text">{step.text}</span>
              {step.durationMs === undefined ? null : (
                <span className="cui-item-detail">{formatDuration(step.durationMs)}</span>
              )}
            </li>
          ))}
        </ol>
      </div>
    </ItemRow>
  );
}

const OUTCOMES: Record<
  ItemOf<'notification'>['outcome'],
  { readonly words: string; readonly icon: LogIconName }
> = {
  completed: { words: 'finished', icon: 'bell' },
  failed: { words: 'failed', icon: 'alert' },
  cancelled: { words: 'stopped', icon: 'stopped' },
  updated: { words: 'updated', icon: 'bell' },
  unknown: { words: 'finished', icon: 'bell' },
};

/** One line: what happened and how it ended, which opens to more about it. */
export function NotificationView({ item }: { readonly item: ItemOf<'notification'> }) {
  const [opened, toggle] = useDisclosure(`${item.threadId}/${item.id}`);
  const id = useId();
  const { words, icon } = OUTCOMES[item.outcome];
  const detail = item.detail?.trim() ?? '';
  const failed = item.outcome === 'failed';
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <LogLine
        controls={id}
        detail={
          <span className="cui-log-outcome" data-failed={failed || undefined}>
            · {words}
          </span>
        }
        failed={failed}
        icon={icon}
        label={item.summary}
        onToggle={detail === '' ? undefined : toggle}
        opened={opened && detail !== ''}
        time={(item.completedAt ?? item.updatedAt).epochMilliseconds}
      />
      {opened && detail !== '' ? (
        <div className="cui-log-body" id={id}>
          <div className="cui-log-prose">
            <Markdown className="cui-muted" text={detail} />
          </div>
        </div>
      ) : null}
    </ItemRow>
  );
}
