/**
 * What happens to the conversation itself: a stop asked for and its result, a notice, an error,
 * a compaction, a handoff to another harness, a fork, a thread started. Each is one line, with a
 * summary behind a disclosure where the item carries one.
 */
import { contextCompactionLabel } from '@consola/conversation-client/work-log/presentation';

import { Markdown } from '../markdown/Markdown.tsx';
import type { ItemOf } from './messages.tsx';
import { Disclosure, ItemHeader, ItemRow, Tag } from './parts.tsx';

export function RunInterruptRequestView({
  item,
}: {
  readonly item: ItemOf<'run_interrupt_request'>;
}) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <ItemHeader label={item.message.trim() || 'Stopping the turn'} status={item.status} />
      {item.unresponsiveAt === undefined ? null : (
        <div className="cui-item-detail">The agent has not stopped yet.</div>
      )}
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
      <ItemHeader label={item.message.trim() || 'The turn stopped'} />
    </ItemRow>
  );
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
        {item.message}
        {item.mcpSignIn === undefined ? null : (
          <div className="cui-item-detail">{item.mcpSignIn.server} asks you to sign in.</div>
        )}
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

export function ErrorView({ item }: { readonly item: ItemOf<'error'> }) {
  const { failure, retry } = item;
  return (
    <ItemRow kind={item.type} status={item.status} tone="danger">
      <div className="cui-notice" data-level="error" role="alert">
        <ItemHeader label={FAILURE_CLASSES[failure.class]} detail={failure.code ?? undefined} />
        <div>{failure.message}</div>
        {retry === undefined ? null : (
          <div className="cui-item-detail">
            {retry.maxAttempts === null
              ? `Retrying (attempt ${retry.attempt})`
              : `Retrying (attempt ${retry.attempt} of ${retry.maxAttempts})`}
          </div>
        )}
        {failure.resetAt === undefined || failure.resetAt === null ? null : (
          <div className="cui-item-detail">Resets at {failure.resetAt}</div>
        )}
      </div>
    </ItemRow>
  );
}

export function CompactionView({ item }: { readonly item: ItemOf<'compaction'> }) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <ItemHeader label={contextCompactionLabel(item)} />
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
  return (
    <ItemRow kind={item.type} status={item.status}>
      <ItemHeader
        label={`Handed over to ${target}`}
        detail={`with ${HANDOFF_STRATEGIES[item.strategy]}`}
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
      <ItemHeader label="Forked into another conversation">
        <Tag color="gray">{item.targetThreadId}</Tag>
      </ItemHeader>
    </ItemRow>
  );
}

export function ThreadCreatedView({ item }: { readonly item: ItemOf<'thread_created'> }) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <ItemHeader label={`Started a conversation on ${item.targetModel}`}>
        <Tag color="gray">{item.targetProviderInstanceId}</Tag>
      </ItemHeader>
    </ItemRow>
  );
}
