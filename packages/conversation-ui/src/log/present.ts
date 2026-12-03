/**
 * What a step's row shows beside its label: its icon, how it went, an edit's counts; and the icon
 * of a group. Pure. After t3's chat (`workEntryIconName`, `toolGroupSummaryIconName`).
 */
import {
  formatSubagentDisplayTitle,
  subagentCardDetail,
  subagentDetailPreview,
} from '@consola/conversation-client/state/subagent-display';
import { workEntryLabel } from '@consola/conversation-client/work-log/entry';
import {
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupAction,
  toolGroupSummaryKind,
  workEntryDisplayIndicatesToolFailure,
} from '@consola/conversation-client/work-log/presentation';
import type { ToolGroupSummaryKind } from '@consola/conversation-client/work-log/presentation';
import {
  turnItemHasDetail,
  turnItemOutputText,
} from '@consola/conversation-client/work-log/item-detail';
import { isJavaScriptReplTool } from '@consola/harness-core/shared/toolActivity';

import type { WorkStep } from '../timeline/nodes.ts';
import type { LogIconName } from './icons.tsx';

const GROUP_ICONS: Readonly<Record<ToolGroupSummaryKind, LogIconName>> = {
  'pull-request': 'pull-request',
  'link-pr': 'pull-request',
  'unlink-pr': 'pull-request',
  'list-prs': 'pull-request',
  'watch-pr': 'pull-request',
  'unwatch-pr': 'pull-request',
  read: 'eye',
  edit: 'pen',
  command: 'terminal',
  'thread-create': 'thread',
  browser: 'browser',
  device: 'device',
  'code-search': 'search',
  search: 'globe',
  other: 'wrench',
  update: 'hammer',
  'dynamic-tool': 'hammer',
  reasoning: 'brain',
  'agent-tool': 'bot',
  'tone-tool': 'zap',
  mixed: 'hammer',
};

/** Whether a step is a request to the person, which is no tool of the agent's. */
const isRequest = ({ answer }: WorkStep): boolean => answer !== undefined;

export interface GroupSummary {
  readonly label: string;
  /** A step of it failed. */
  readonly failed: boolean;
}

/** What a group's line says: t3's words for its steps. A request to the person is not one. */
export function groupSummary(steps: readonly WorkStep[]): GroupSummary {
  const tools = steps.filter((step) => !isRequest(step));
  if (tools.length === 0) {
    return { label: steps.length === 1 ? '1 request' : `${steps.length} requests`, failed: false };
  }
  const { summary, hasFailure } = summarizeToolGroup(tools.map((step) => step.entry));
  return { label: summary, failed: hasFailure };
}

/** The icon of a group of steps. */
export function groupIcon(all: readonly WorkStep[]): LogIconName {
  const steps = all.filter((step) => !isRequest(step));
  if (steps.length === 0) return 'message';
  const surface = steps.findLast(({ entry }) => entry.toolSurface !== undefined)?.entry.toolSurface;
  return surface ?? GROUP_ICONS[toolGroupSummaryKind(steps.map((step) => step.entry))];
}

/** The icon of one step. */
export function stepIcon({ entry, item }: WorkStep): LogIconName {
  switch (item.type) {
    case 'reasoning':
      return 'brain';
    case 'subagent':
      return 'bot';
    case 'user_input_request':
    case 'approval_request':
      return 'message';
    case 'dynamic_tool':
      if (entry.viewedImagePath !== undefined) return 'image';
      if (entry.toolSurface !== undefined) return entry.toolSurface;
      if (isJavaScriptReplTool(item.toolName)) return 'code';
      break;
    default:
      break;
  }
  const named = resolveWorkEntryToolPresentation(entry)?.icon;
  if (named === 'pull-request' || named === 'browser' || named === 'device') return named;
  const action = toolGroupAction(entry);
  return action === 'other' ? 'wrench' : GROUP_ICONS[action];
}

/** How a step went, when that is worth a word: `exit 1`, `stopped`. */
export interface StepOutcome {
  readonly failed: boolean;
  /** Drawn after the label; nothing for a step that failed with nothing to add to its red icon. */
  readonly words: string | null;
  /** Said to a screen reader, which sees no red. */
  readonly spoken: string | null;
}

const WENT_WELL: StepOutcome = { failed: false, words: null, spoken: null };

export function stepOutcome({ entry, item, answer }: WorkStep): StepOutcome {
  // A request says how it ended as its first words (`stepLabel`).
  if (answer !== undefined) return WENT_WELL;
  if (entry.toolLifecycleStatus === 'declined') {
    return { failed: false, words: 'declined', spoken: null };
  }
  if (entry.toolLifecycleStatus === 'stopped') {
    return { failed: false, words: 'stopped', spoken: null };
  }
  if (!workEntryDisplayIndicatesToolFailure(entry)) return WENT_WELL;
  if (item.type === 'command_execution' && item.exitCode !== undefined && item.exitCode !== 0) {
    return { failed: true, words: `exit ${item.exitCode}`, spoken: null };
  }
  return { failed: true, words: null, spoken: 'failed' };
}

export interface EditCounts {
  readonly additions: number;
  readonly deletions: number;
}

/** The lines an edit added and removed, where its item counts them. */
export function editCounts({ item }: WorkStep): EditCounts | null {
  if (item.type !== 'file_change') return null;
  if (item.additions === undefined && item.deletions === undefined) return null;
  return { additions: item.additions ?? 0, deletions: item.deletions ?? 0 };
}

/** What a step's row says. */
export function stepLabel(
  { entry, item, answer }: WorkStep,
  workspaceRoot: string | undefined,
): string {
  if (answer !== undefined) {
    const asked =
      item.type === 'user_input_request'
        ? // A question is Markdown; its line is plain words.
          (item.questions[0]?.question ?? entry.label).replaceAll('`', '')
        : workEntryLabel(entry, workspaceRoot);
    return `${answer}: ${asked}`;
  }
  if (item.type === 'subagent') return formatSubagentDisplayTitle(entry.label);
  return workEntryLabel(entry, workspaceRoot);
}

/** What a subagent last did, or answered, on one line. */
export function subagentLine({ item }: WorkStep): string | null {
  return item.type === 'subagent' ? subagentCardDetail(subagentDetailPreview(item)) : null;
}

/** Whether a step's row has more to show when it is opened. */
export function stepOpens({ item }: WorkStep): boolean {
  switch (item.type) {
    case 'reasoning':
      return item.text.trim() !== '';
    case 'subagent':
      return item.prompt.trim() !== '' || (item.result?.trim() ?? '') !== '';
    case 'dynamic_tool':
      return turnItemHasDetail(item) || turnItemOutputText(item) !== null;
    default:
      return turnItemHasDetail(item);
  }
}
