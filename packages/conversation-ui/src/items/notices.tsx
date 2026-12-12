/**
 * What happens to the conversation itself: a stop asked for and its result, a notice, an error,
 * a compaction, a handoff to another harness, a fork, a thread started. Each is one line, with a
 * summary behind a disclosure where the item carries one.
 */
import { contextCompactionLabel } from '@consola/conversation-client/work-log/presentation';
import type { ReactNode } from 'react';

import { WorktreeIcon } from '../composer/icons.tsx';
import { LogIcon } from '../log/icons.tsx';
import { FailureIcon, InfoIcon, PlugIcon, WarningIcon } from './icons.tsx';
import { Markdown } from '../markdown/Markdown.tsx';
import { Divider } from './Divider.tsx';
import type { ItemOf } from './messages.tsx';
import { Disclosure, ItemRow } from './parts.tsx';
import { worktreePreparationWords } from './worktreePreparation.ts';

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
        icon={<LogIcon name="stopped" />}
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
      <Divider
        icon={<LogIcon name="stopped" />}
        label={item.message.trim() || 'The turn stopped'}
      />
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

function systemNoticeText(item: ItemOf<'system_notice'>): string {
  const message = item.message.trim();
  if (item.mcpSignIn === undefined) return message;
  const { server } = item.mcpSignIn;
  if (message === '') return `${server} needs a sign-in.`;
  // The host's own sentence, with the server's name leading it instead.
  const lead = `The ${server} MCP server needs a sign-in`;
  return message.startsWith(lead)
    ? `${server} needs a sign-in${message.slice(lead.length)}`
    : message;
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

/**
 * The host's wait for a worktree (`items/worktreePreparation.ts`), which the orchestration records
 * as a command though none ran: one quiet line with the worktree's mark, and what happened.
 * `CommandExecutionView` hands it here.
 */
export function WorktreePreparationView({ item }: { readonly item: ItemOf<'command_execution'> }) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <NoticeLine icon={<WorktreeIcon />} level={item.status === 'failed' ? 'error' : 'info'}>
        {worktreePreparationWords(item.status)}
      </NoticeLine>
    </ItemRow>
  );
}

export { ErrorView } from './FailureView.tsx';

export function CompactionView({ item }: { readonly item: ItemOf<'compaction'> }) {
  return (
    <ItemRow kind={item.type} status={item.status}>
      <Divider
        active={item.status === 'running' || item.status === 'pending'}
        icon={<LogIcon name={item.status === 'failed' ? 'alert' : 'compact'} />}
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
        icon={<LogIcon name="handoff" />}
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
        icon={<LogIcon name="fork" />}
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
        icon={<LogIcon name="message" />}
        label={`Started a conversation on ${item.targetModel}`}
      />
    </ItemRow>
  );
}
