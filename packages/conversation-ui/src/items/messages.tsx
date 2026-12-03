/** What people and agents say: messages, thinking, plans, to-do lists and notifications. */
import type { ChatAttachment, OrchestrationV2TurnItem } from '@consola/conversation';

import type { InlineSkill } from '@consola/conversation-client/shared/inline-skills';
import { useMemo } from 'react';

import { AttachmentStrip } from '../attachments/AttachmentStrip.tsx';
import { useLoadedImages } from '../attachments/useLoadedImages.ts';
import { useConversationView } from '../context.ts';
import { attachmentPreviewAllowed } from '../markdown/imagePolicy.ts';
import { Markdown } from '../markdown/Markdown.tsx';
import { hostPresentation } from './hostMessages.ts';
import { Disclosure, formatBytes, ItemHeader, ItemRow, StatusBadge, Tag } from './parts.tsx';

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
  const { skills = NO_SKILLS, hostMessages, firstMessageId } = useConversationView();
  const chips = useMemo(() => ({ skills }), [skills]);
  // An MCP app's message (`context.app`) is the app's words, which the person let through, and a
  // message the host dispatched itself (`hostMessages.ts`) is Consola's: neither is ever drawn as
  // the person's own.
  const app = item.context?.app;
  const host = app === undefined ? hostPresentation(item, firstMessageId, hostMessages) : undefined;
  const sender =
    app !== undefined ? `Sent by the ${app.server} app` : (host?.sender ?? SENDERS[item.createdBy]);
  const text = <Markdown chips={chips} text={item.text} />;
  return (
    <ItemRow kind={item.type} status={item.status}>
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
          text
        )}
        <Attachments attachments={item.attachments} />
        {item.status === 'failed' ? <StatusBadge status="failed" /> : null}
      </div>
    </ItemRow>
  );
}

export function AssistantMessageView({ item }: { readonly item: ItemOf<'assistant_message'> }) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <div className="cui-assistant-message" aria-busy={item.streaming}>
        <Markdown text={item.text} />
        <Attachments attachments={item.attachments ?? NO_ATTACHMENTS} />
        {item.streaming ? (
          <span aria-label="Writing" className="cui-streaming" role="status" />
        ) : null}
      </div>
    </ItemRow>
  );
}

export function ReasoningView({ item }: { readonly item: ItemOf<'reasoning'> }) {
  if (item.text.trim() === '' && !item.streaming) return <ItemRow kind={item.type}>{null}</ItemRow>;
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <Disclosure summary={item.streaming ? 'Thinking…' : 'Thought'}>
        <Markdown className="cui-muted" text={item.text} />
      </Disclosure>
    </ItemRow>
  );
}

export function ProposedPlanView({ item }: { readonly item: ItemOf<'proposed_plan'> }) {
  return (
    <ItemRow kind={item.type} status={item.status} tone="request">
      <div className="cui-card">
        <ItemHeader label="Proposed plan" status={item.status} />
        <Markdown text={item.markdown} />
      </div>
    </ItemRow>
  );
}

const STEP_MARKS = { pending: '○', running: '◐', completed: '●' } as const;
const STEP_LABELS = { pending: 'To do', running: 'In progress', completed: 'Done' } as const;

export function TodoListView({ item }: { readonly item: ItemOf<'todo_list'> }) {
  const done = item.steps.filter((step) => step.status === 'completed').length;
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <ItemHeader label="To-do list" detail={`${done} of ${item.steps.length} done`} />
      {item.explanation?.trim() ? <Markdown className="cui-muted" text={item.explanation} /> : null}
      <ol className="cui-steps">
        {item.steps.map((step) => (
          <li className="cui-step" data-step-status={step.status} key={step.id}>
            <span aria-label={STEP_LABELS[step.status]} className="cui-step-mark" role="img">
              {STEP_MARKS[step.status]}
            </span>
            <span>{step.text}</span>
          </li>
        ))}
      </ol>
    </ItemRow>
  );
}

const OUTCOMES: Record<
  ItemOf<'notification'>['outcome'],
  { readonly label: string; readonly color: 'green' | 'red' | 'gray' | 'blue' }
> = {
  completed: { label: 'Completed', color: 'green' },
  failed: { label: 'Failed', color: 'red' },
  cancelled: { label: 'Cancelled', color: 'gray' },
  updated: { label: 'Updated', color: 'blue' },
  unknown: { label: 'Unknown', color: 'gray' },
};

export function NotificationView({ item }: { readonly item: ItemOf<'notification'> }) {
  const outcome = OUTCOMES[item.outcome];
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <ItemHeader label={item.summary}>
        <Tag color={outcome.color}>{outcome.label}</Tag>
      </ItemHeader>
      {item.detail?.trim() ? <Markdown className="cui-muted" text={item.detail} /> : null}
    </ItemRow>
  );
}
