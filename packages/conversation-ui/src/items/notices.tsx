/**
 * What happens to the conversation itself: a stop asked for and its result, a notice, an error,
 * a compaction, a handoff to another harness, a fork, a thread started. Each is one line, with a
 * summary behind a disclosure where the item carries one.
 */
import { contextCompactionLabel } from '@consola/conversation-client/work-log/presentation';
import type { ReactNode } from 'react';

import { FailureIcon, InfoIcon, PlugIcon, WarningIcon } from './icons.tsx';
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

type NoticeLevel = 'info' | 'warning' | 'error';

/** A quiet line of the timeline: its icon, and what it says. */
function NoticeLine({
  level,
  icon,
  children,
}: {
  readonly level: NoticeLevel;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="cui-notice" data-level={level} role={level === 'info' ? undefined : 'note'}>
      <span className="cui-notice-icon">{icon}</span>
      <div className="cui-notice-text">{children}</div>
    </div>
  );
}

const LEVEL_ICONS: Record<NoticeLevel, () => ReactNode> = {
  info: InfoIcon,
  warning: WarningIcon,
  error: FailureIcon,
};

/** The host's own sentence for a server that needs a sign-in: the server's name leads instead. */
const MCP_SIGN_IN_MESSAGE =
  /^The .+ MCP server needs a sign-in(?<rest> before .+ can use it)?\.$/su;

function systemNoticeText(item: ItemOf<'system_notice'>): string {
  const message = item.message.trim();
  if (item.mcpSignIn === undefined) return message;
  if (message === '') return `${item.mcpSignIn.server} needs a sign-in.`;
  const own = MCP_SIGN_IN_MESSAGE.exec(message);
  return own === null
    ? message
    : `${item.mcpSignIn.server} needs a sign-in${own.groups?.rest ?? ''}.`;
}

export function SystemNoticeView({ item }: { readonly item: ItemOf<'system_notice'> }) {
  const level = item.level ?? 'info';
  const LevelIcon = LEVEL_ICONS[level];
  return (
    <ItemRow
      kind={item.type}
      status={item.status}
      tone={level === 'error' ? 'danger' : level === 'warning' ? 'warning' : 'plain'}
    >
      <NoticeLine icon={item.mcpSignIn === undefined ? <LevelIcon /> : <PlugIcon />} level={level}>
        {systemNoticeText(item)}
      </NoticeLine>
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
      <NoticeLine icon={<PlugIcon />} level="info">
        <Disclosure summary={`${items.length} MCP servers need a sign-in`}>
          <ul className="cui-list">
            {items.map((item) => (
              <li key={item.id}>{systemNoticeText(item)}</li>
            ))}
          </ul>
        </Disclosure>
      </NoticeLine>
    </ItemRow>
  );
}

export { ErrorView } from './FailureView.tsx';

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
