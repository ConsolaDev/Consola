/**
 * What a step's row shows beside its label: its icon, how it went, an edit's counts; and the line of
 * a group. Pure. t3's words and icons are `conversation-client`'s.
 */
import {
  formatSubagentDisplayTitle,
  subagentCardDetail,
  subagentDetailPreview,
} from '@consola/conversation-client/state/subagent-display';
import { workEntryLabel } from '@consola/conversation-client/work-log/entry';
import { toolGroupIcon, workEntryIcon } from '@consola/conversation-client/work-log/icons';
import {
  summarizeToolGroup,
  toolGroupSummaryKind,
  workEntryDisplayIndicatesToolFailure,
} from '@consola/conversation-client/work-log/presentation';
import {
  turnItemHasDetail,
  turnItemOutputText,
} from '@consola/conversation-client/work-log/item-detail';

import type { WorkStep } from '../timeline/nodes.ts';
import type { LogIconName } from './icons.tsx';

/** Whether a step is a request to the person, which is no tool of the agent's. */
const isRequest = ({ answer }: WorkStep): boolean => answer !== undefined;

export interface GroupSummary {
  readonly label: string;
  /** How many of its steps failed. */
  readonly failed: number;
}

/** What a group's line says: t3's words for its steps. A request to the person is not one. */
export function groupSummary(steps: readonly WorkStep[]): GroupSummary {
  const tools = steps.filter((step) => !isRequest(step));
  if (tools.length === 0) {
    return { label: steps.length === 1 ? '1 request' : `${steps.length} requests`, failed: 0 };
  }
  const entries = tools.map((step) => step.entry);
  return {
    label: summarizeToolGroup(entries).summary,
    failed: entries.filter(
      (entry) => entry.itemType !== 'reasoning' && workEntryDisplayIndicatesToolFailure(entry),
    ).length,
  };
}

/** The icon of a group of steps. */
export function groupIcon(all: readonly WorkStep[]): LogIconName {
  const steps = all.filter((step) => !isRequest(step));
  if (steps.length === 0) return 'message';
  const surface = steps.findLast(({ entry }) => entry.toolSurface !== undefined)?.entry.toolSurface;
  return surface ?? toolGroupIcon(toolGroupSummaryKind(steps.map((step) => step.entry)));
}

/** The icon of one step. */
export const stepIcon = ({ entry }: WorkStep): LogIconName => workEntryIcon(entry);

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
