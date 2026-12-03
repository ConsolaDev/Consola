/**
 * One item of the timeline, drawn by its kind. `ITEM_VIEWS` names a view for each of the wire's
 * 26 kinds (`OrchestrationV2TurnItem`), so a kind the wire gains fails the typecheck here until
 * it has one. An item of a kind this view does not know (a newer host's, or one of Consola's own
 * before its view lands) is drawn as a plain row that says so, never as nothing.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { memo } from 'react';
import type { ComponentType } from 'react';

import { DrawBoundary, PlainText } from './DrawBoundary.tsx';
import {
  AssistantMessageView,
  NotificationView,
  ProposedPlanView,
  ReasoningView,
  TodoListView,
  UserMessageView,
} from './messages.tsx';
import type { ItemOf } from './messages.tsx';
import {
  CompactionView,
  ErrorView,
  ForkView,
  HandoffView,
  RunInterruptRequestView,
  RunInterruptResultView,
  SystemNoticeView,
  ThreadCreatedView,
} from './notices.tsx';
import { ItemHeader, ItemRow } from './parts.tsx';
import {
  ApprovalRequestView,
  FeedbackRequestView,
  LinkRequestView,
  SecretRequestView,
  UserInputRequestView,
} from './requests.tsx';
import {
  CheckpointView,
  CommandExecutionView,
  DynamicToolView,
  FileChangeView,
  FileSearchView,
  SubagentItemView,
  WebSearchView,
} from './tools.tsx';

export type TurnItemKind = OrchestrationV2TurnItem['type'];

type ItemViews = { readonly [K in TurnItemKind]: ComponentType<{ readonly item: ItemOf<K> }> };

export const ITEM_VIEWS: ItemViews = {
  notification: NotificationView,
  user_message: UserMessageView,
  assistant_message: AssistantMessageView,
  reasoning: ReasoningView,
  proposed_plan: ProposedPlanView,
  todo_list: TodoListView,
  user_input_request: UserInputRequestView,
  file_change: FileChangeView,
  command_execution: CommandExecutionView,
  file_search: FileSearchView,
  web_search: WebSearchView,
  approval_request: ApprovalRequestView,
  checkpoint: CheckpointView,
  run_interrupt_request: RunInterruptRequestView,
  run_interrupt_result: RunInterruptResultView,
  system_notice: SystemNoticeView,
  error: ErrorView,
  compaction: CompactionView,
  handoff: HandoffView,
  fork: ForkView,
  thread_created: ThreadCreatedView,
  secret_request: SecretRequestView,
  link_request: LinkRequestView,
  feedback_request: FeedbackRequestView,
  subagent: SubagentItemView,
  dynamic_tool: DynamicToolView,
};

function hasView(type: unknown): type is TurnItemKind {
  return typeof type === 'string' && Object.hasOwn(ITEM_VIEWS, type);
}

/** Every kind the view draws, in the wire's order. */
export const DRAWN_KINDS: readonly TurnItemKind[] = Object.keys(ITEM_VIEWS).filter(hasView);

/** An item whose kind no view draws: its kind and title, as plain text. */
export function UnknownItemView({
  item,
}: {
  readonly item: { readonly type?: unknown; readonly title?: unknown };
}) {
  const kind = typeof item.type === 'string' && item.type !== '' ? item.type : 'unknown';
  const title = typeof item.title === 'string' && item.title.trim() !== '' ? item.title : null;
  return (
    <ItemRow kind={kind}>
      <div className="cui-unknown" data-unknown-item="">
        <ItemHeader
          label={title ?? 'An item this view does not draw yet'}
          detail={kind.replaceAll('_', ' ')}
        />
      </div>
    </ItemRow>
  );
}

/** An item whose view failed: what it says, as it was written. */
function PlainItemView({ item }: { readonly item: OrchestrationV2TurnItem }) {
  const fields = item as Readonly<Record<string, unknown>>;
  const said = ['text', 'markdown', 'message', 'summary', 'prompt', 'input', 'title']
    .map((name) => fields[name])
    .find((value): value is string => typeof value === 'string' && value.trim() !== '');
  return (
    <ItemRow kind={item.type} status={item.status}>
      <PlainText text={said ?? item.type.replaceAll('_', ' ')} />
    </ItemRow>
  );
}

function TurnItem({ item }: { readonly item: OrchestrationV2TurnItem }) {
  // An item read off the wire can be of a kind newer than this build; its type is a string.
  const type: unknown = (item as { readonly type?: unknown }).type;
  if (!hasView(type)) return <UnknownItemView item={item} />;
  const View = ITEM_VIEWS[type] as ComponentType<{ readonly item: OrchestrationV2TurnItem }>;
  return (
    <DrawBoundary fallback={<PlainItemView item={item} />} of={item}>
      <View item={item} />
    </DrawBoundary>
  );
}

/** One item, drawn by its kind. The same item object draws once. */
export const TurnItemView = memo(TurnItem);
