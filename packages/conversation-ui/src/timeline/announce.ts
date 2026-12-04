/**
 * What the timeline tells a screen reader when items arrive: a short summary of each new item,
 * never its text, so an answer streaming in is not read out word by word and the list itself
 * need not be a live region.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';

import type { TurnItemKind } from '../items/TurnItemView.tsx';
import { isWorktreePreparation, worktreePreparationWords } from '../items/worktreePreparation.ts';

const SUMMARIES: Readonly<Record<TurnItemKind, string>> = {
  notification: 'A notification',
  user_message: 'A message was sent',
  assistant_message: 'The agent answered',
  reasoning: 'The agent is thinking',
  proposed_plan: 'The agent proposed a plan',
  todo_list: 'The to-do list changed',
  user_input_request: 'The agent asks you a question',
  file_change: 'A file changed',
  command_execution: 'A command ran',
  file_search: 'The agent searched the files',
  web_search: 'The agent searched the web',
  approval_request: 'The agent asks for your approval',
  checkpoint: 'A checkpoint',
  run_interrupt_request: 'Stopping the turn',
  run_interrupt_result: 'The turn stopped',
  system_notice: 'A notice',
  error: 'An error',
  compaction: 'The context was compacted',
  handoff: 'The conversation was handed over',
  fork: 'The conversation was forked',
  thread_created: 'A conversation was started',
  secret_request: 'The agent asks for a secret',
  link_request: 'The agent asks to link a machine',
  feedback_request: 'The agent asks to send a report',
  subagent: 'A subagent started',
  dynamic_tool: 'A tool ran',
};

/** The most summaries one announcement reads; the rest are counted. */
const MAX_SUMMARIES = 3;
/** The longest title a summary carries. */
const MAX_TITLE_CHARS = 80;

const isSummarised = (type: unknown): type is TurnItemKind =>
  typeof type === 'string' && Object.hasOwn(SUMMARIES, type);

/** One item, summarised: its kind in words, and its title when it has a short one. */
export function itemSummary(item: OrchestrationV2TurnItem): string {
  // The host's wait for a worktree is no command: it says what its line says.
  if (isWorktreePreparation(item)) return worktreePreparationWords(item.status);
  // An item read off the wire can be of a kind newer than this build.
  const type: unknown = (item as { readonly type?: unknown }).type;
  const phrase = isSummarised(type) ? SUMMARIES[type] : 'A new item';
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  return title !== '' && title.length <= MAX_TITLE_CHARS ? `${phrase}: ${title}` : phrase;
}

/** What to announce for `items`, the items that just arrived, in order. */
export function announcementFor(items: readonly OrchestrationV2TurnItem[]): string {
  const read = items.slice(0, MAX_SUMMARIES).map(itemSummary);
  const more = items.length - read.length;
  return more > 0 ? `${read.join('. ')}. And ${more} more.` : `${read.join('. ')}.`;
}
