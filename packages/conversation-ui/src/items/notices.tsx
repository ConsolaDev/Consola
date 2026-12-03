/**
 * What happens to the conversation itself: a stop asked for and its result, a notice, an error,
 * a compaction, a handoff to another harness, a fork, a thread started. Each is one line, with a
 * summary behind a disclosure where the item carries one.
 */
import { contextCompactionLabel } from '@consola/conversation-client/work-log/presentation';
import { useState } from 'react';

import { resetClockWords } from '../composer/usageLimit.ts';
import {
  AlertIcon,
  CompactIcon,
  ConversationIcon,
  ForkIcon,
  HandoffIcon,
  StoppedIcon,
} from '../copy/icons.tsx';
import { Markdown } from '../markdown/Markdown.tsx';
import { Divider } from './Divider.tsx';
import type { ItemOf } from './messages.tsx';
import { Disclosure, ItemHeader, ItemRow } from './parts.tsx';

export function RunInterruptRequestView({
  item,
}: {
  readonly item: ItemOf<'run_interrupt_request'>;
}) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <Divider
        active={item.status === 'running' || item.status === 'pending'}
        detail={item.unresponsiveAt === undefined ? undefined : 'The agent has not stopped yet.'}
        icon={<StoppedIcon />}
        label={item.message.trim() || 'Stopping the turn'}
      />
    </ItemRow>
  );
}

export function RunInterruptResultView({
  item,
}: {
  readonly item: ItemOf<'run_interrupt_result'>;
}) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <Divider icon={<StoppedIcon />} label={item.message.trim() || 'The turn stopped'} />
    </ItemRow>
  );
}

function systemNoticeText(item: ItemOf<'system_notice'>): string {
  const message = item.message.trim();
  if (message !== '') return message;
  return item.mcpSignIn === undefined
    ? ''
    : `The ${item.mcpSignIn.server} MCP server needs a sign-in.`;
}

export function SystemNoticeView({ item }: { readonly item: ItemOf<'system_notice'> }) {
  const level = item.level ?? 'info';
  return (
    <ItemRow
      kind={item.type}
      status={item.status}
      tone={level === 'error' ? 'danger' : level === 'warning' ? 'warning' : 'plain'}
    >
      <div className="cui-notice" data-level={level} role={level === 'info' ? undefined : 'note'}>
        {systemNoticeText(item)}
      </div>
    </ItemRow>
  );
}

/**
 * Two or more adjacent MCP sign-in notices collapsed into one expandable row (matching t3code
 * #40785), so multiple unauthenticated servers never flood the thread under the latest message.
 */
export function McpSignInGroupView({
  items,
}: {
  readonly items: ReadonlyArray<ItemOf<'system_notice'>>;
}) {
  return (
    <ItemRow kind="system_notice" status="completed" tone="plain">
      <div className="cui-notice" data-level="info">
        <Disclosure summary={`${items.length} MCP servers need a sign-in`}>
          <ul className="cui-list">
            {items.map((item) => (
              <li key={item.id}>{systemNoticeText(item)}</li>
            ))}
          </ul>
        </Disclosure>
      </div>
    </ItemRow>
  );
}

const FAILURE_CLASSES: Record<ItemOf<'error'>['failure']['class'], string> = {
  usage_limit: 'Usage limit',
  provider_error: 'The agent failed',
  transport_error: 'The connection to the agent failed',
  permission_error: 'Not allowed',
  validation_error: 'Refused',
  unknown: 'Something went wrong',
};

function formatResetAt(resetAt: string, now: number): string {
  const parsed = Date.parse(resetAt);
  if (!Number.isFinite(parsed)) return resetAt;
  const clock = resetClockWords(parsed, now);
  return clock === '' ? resetAt : clock;
}

export function ErrorView({ item }: { readonly item: ItemOf<'error'> }) {
  const { failure, retry } = item;
  const [mountedAt] = useState(() => Date.now());
  const isUsageLimit = failure.class === 'usage_limit';
  const resetText =
    failure.resetAt === undefined || failure.resetAt === null
      ? null
      : formatResetAt(failure.resetAt, mountedAt);
  return (
    <ItemRow kind={item.type} status={item.status} tone={isUsageLimit ? 'warning' : 'danger'}>
      <div
        className="cui-notice"
        data-level={isUsageLimit ? 'warning' : 'error'}
        role={isUsageLimit ? 'note' : 'alert'}
      >
        <ItemHeader
          label={FAILURE_CLASSES[failure.class]}
          detail={isUsageLimit ? undefined : (failure.code ?? undefined)}
        />
        <div>{failure.message}</div>
        {retry === undefined ? null : (
          <div className="cui-item-detail">
            {retry.maxAttempts === null
              ? `Retrying (attempt ${retry.attempt})`
              : `Retrying (attempt ${retry.attempt} of ${retry.maxAttempts})`}
          </div>
        )}
        {resetText === null ? null : <div className="cui-item-detail">Resets at {resetText}</div>}
      </div>
    </ItemRow>
  );
}

export function CompactionView({ item }: { readonly item: ItemOf<'compaction'> }) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <Divider
        active={item.status === 'running' || item.status === 'pending'}
        icon={item.status === 'failed' ? <AlertIcon /> : <CompactIcon />}
        label={contextCompactionLabel(item)}
        tone={item.status === 'failed' ? 'danger' : 'plain'}
      />
      {item.summary?.trim() ? (
        <Disclosure summary="Summary">
          <Markdown className="cui-muted" text={item.summary} />
        </Disclosure>
      ) : null}
    </ItemRow>
  );
}

const HANDOFF_STRATEGIES: Record<ItemOf<'handoff'>['strategy'], string> = {
  delta_since_target_last_seen: 'what changed since it last took part',
  fork_delta_summary: 'a summary since the fork',
  full_thread_summary: 'a summary of the whole conversation',
  checkpoint_summary: 'a summary at a checkpoint',
  manual_context: 'the context chosen by hand',
};

export function HandoffView({ item }: { readonly item: ItemOf<'handoff'> }) {
  const target = item.toModel ?? item.toProviderInstanceId;
  const from = item.fromModelSelections?.map((selection) => selection.model).join(', ');
  return (
    <ItemRow kind={item.type} status={item.status}>
      <Divider
        detail={`${from ? `from ${from}, ` : ''}with ${HANDOFF_STRATEGIES[item.strategy]}`}
        icon={<HandoffIcon />}
        label={`Handed over to ${target}`}
        tone={item.status === 'failed' ? 'danger' : 'plain'}
      />
      {item.summary?.trim() ? (
        <Disclosure summary="What was handed over">
          <Markdown className="cui-muted" text={item.summary} />
        </Disclosure>
      ) : null}
    </ItemRow>
  );
}

export function ForkView({ item }: { readonly item: ItemOf<'fork'> }) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <Divider
        icon={<ForkIcon />}
        label={
          // The conversation the fork made says where it came from.
          item.threadId === item.targetThreadId
            ? 'Forked from another conversation'
            : 'Forked into another conversation'
        }
      />
    </ItemRow>
  );
}

export function ThreadCreatedView({ item }: { readonly item: ItemOf<'thread_created'> }) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <Divider
        detail={item.targetProviderInstanceId}
        icon={<ConversationIcon />}
        label={`Started a conversation on ${item.targetModel}`}
      />
    </ItemRow>
  );
}
