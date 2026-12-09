import type { ChatAttachment } from '@consola/conversation';
import { useCallback, useSyncExternalStore } from 'react';
import {
  composerFacts,
  subagentModel,
  subagentTimingOf,
  SubagentView,
} from '@consola/conversation-ui';
import type { ConversationTimelineProps } from '@consola/conversation-ui';
import type {
  SessionConversation,
  SessionConversationView,
} from '../../services/sessionConversation';
import type { ConversationSubagentsView, OpenSubagent } from '../../services/conversationSubagents';

/** What a subagent's timeline takes from the conversation's: everything but its thread's own. */
type SharedTimelineProps = Omit<
  ConversationTimelineProps,
  'projection' | 'status' | 'error' | 'appHost' | 'hideUsageLimitNotice' | 'loadAttachmentImage'
>;

/**
 * The subagent the person has open, in the conversation's place: `@consola/conversation-ui`'s
 * `SubagentView` over its own thread, which the conversation follows and nobody writes to. Its
 * rows read, shorten their paths and open an edited file as the conversation's do, its links open
 * as the conversation's do (`onOpenLink`, by "Open links in", with the same menu, `linkMenu`), and
 * its own subagents open from it. An MCP app in it is its tool's plain row: main serves an app's
 * document for the session's own thread alone.
 *
 * Nothing in it can answer what the conversation waits for, so a strip says so and goes there.
 */
export function OpenSubagentView({
  conversation,
  view,
  subagents,
  shown,
  sessionName,
  timeline,
}: {
  conversation: SessionConversation;
  view: SessionConversationView;
  subagents: ConversationSubagentsView;
  shown: OpenSubagent;
  sessionName: string;
  timeline: SharedTimelineProps;
}) {
  const follow = conversation.subagents.thread(shown.threadId);
  const thread = useSyncExternalStore(follow.subscribe, follow.view);
  const { record, title, threadId } = shown;
  const loadAttachmentImage = useCallback(
    (attachment: ChatAttachment) => conversation.loadAttachmentImage(threadId, attachment),
    [conversation, threadId],
  );
  const projection = thread?.stream.projection ?? null;
  const model = subagentModel(record ?? undefined, view.provider === null ? [] : [view.provider]);
  const parent = subagents.path.at(-2);
  const driver = record?.driver ?? view.provider?.driver;
  if (driver === undefined) return null;
  const waits =
    view.conversation?.phase === 'live' &&
    composerFacts(view.conversation.stream.projection).requests.some(
      ({ answerable }) => answerable.by !== 'nobody',
    );
  return (
    <SubagentView
      threadId={threadId}
      title={title}
      parentTitle={parent?.title ?? sessionName}
      task={record?.prompt}
      driver={driver}
      providerName={view.provider?.displayName}
      modelLabel={model?.model}
      effortLabel={model?.effort}
      // Until its thread is here, its parent's record says how it stands.
      agent={projection === null ? record : subagentTimingOf(projection)}
      onOpenParent={conversation.subagents.back}
      onAnswer={waits ? () => conversation.subagents.leave({ takeKeyboard: true }) : undefined}
      takeFocus={subagents.takesKeyboard}
      timeline={{
        ...timeline,
        loadAttachmentImage,
        projection,
        status: thread?.status ?? 'loading',
        error: thread?.error ?? null,
      }}
    />
  );
}
