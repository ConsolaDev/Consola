/**
 * What a subagent's row says, from its item and the thread's own record of it, which is newer
 * where there is one. Pure. Everything in it was written by an agent: it is drawn as text alone.
 */
import type { OrchestrationV2Subagent, ThreadId } from '@consola/conversation';
import {
  formatSubagentDisplayTitle,
  subagentCardDetail,
  subagentDetailPreview,
} from '@consola/conversation-client/state/subagent-display';
import { withShortPaths } from '@consola/conversation-client/work-log/command-summary';
import { cleanLabel } from '@consola/harness-core/shared/hiddenCharacters';
import { formatModelSlugName } from '@consola/harness-core/shared/model';

import type { ItemOf } from '../items/messages.tsx';
import { rowOf, shortNameOf, thinkingLevelsOf } from '../modelPicker/models.ts';
import type { ModelPickerProvider } from '../modelPicker/models.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { subagentState, subagentStatusWord } from './status.ts';
import type { SubagentState, SubagentTiming } from './status.ts';

/** A step that is a subagent. */
export type SubagentStep = WorkStep & { readonly item: ItemOf<'subagent'> };

export const isSubagentStep = (step: WorkStep): step is SubagentStep =>
  step.item.type === 'subagent';

export interface SubagentFacts extends SubagentTiming {
  readonly step: SubagentStep;
  readonly record: OrchestrationV2Subagent | undefined;
  readonly title: string;
  readonly state: SubagentState;
  /** The word for how it stands. */
  readonly word: string;
  /** What it does now, or answered: a few lines at most. */
  readonly preview: string | null;
  /** The thread it works in, where it has one here. */
  readonly threadId: ThreadId | null;
}

/** A row's title when nothing names the subagent. */
export const UNNAMED_SUBAGENT = 'Subagent';

export function subagentFacts(
  step: SubagentStep,
  record: OrchestrationV2Subagent | undefined,
  live: boolean,
): SubagentFacts {
  const { item, entry } = step;
  const status = record?.status ?? item.status;
  const progress = record?.progress ?? item.progress;
  return {
    step,
    record,
    title: formatSubagentDisplayTitle(record?.title?.trim() || entry.label) || UNNAMED_SUBAGENT,
    status,
    state: subagentState(status, live),
    word: subagentStatusWord(status, live),
    preview: subagentCardDetail(
      subagentDetailPreview({
        status,
        result: record?.result ?? item.result,
        progress,
      }),
    ),
    threadId: record?.childThreadId ?? item.childThreadId,
    startedAt: record?.startedAt ?? item.startedAt,
    completedAt: record?.completedAt ?? item.completedAt,
  };
}

export interface PlacedSubagent {
  readonly agent: SubagentFacts;
  /** A subagent of one beside it, which comes right before it. */
  readonly nested: boolean;
}

/**
 * A group's subagents in order, each with those it started itself right under it. Claude lists a
 * subagent's own subagents on the session's thread, beside the one that started them.
 */
export function nestedSubagents(agents: readonly SubagentFacts[]): readonly PlacedSubagent[] {
  const ids = new Set(agents.map(({ step }) => String(step.item.subagentId)));
  const startedBy = (agent: SubagentFacts): string | null => {
    const id = agent.record?.parentNodeId;
    return id !== undefined && ids.has(id) && id !== agent.step.item.subagentId ? id : null;
  };
  const placed: PlacedSubagent[] = [];
  const seen = new Set<SubagentFacts>();
  const place = (agent: SubagentFacts, nested: boolean) => {
    if (seen.has(agent)) return;
    seen.add(agent);
    placed.push({ agent, nested });
    for (const each of agents) {
      if (startedBy(each) === String(agent.step.item.subagentId)) place(each, true);
    }
  };
  for (const agent of agents) if (startedBy(agent) === null) place(agent, false);
  // Two that name each other are drawn all the same.
  for (const agent of agents) place(agent, false);
  return placed;
}

/** States whose line needs no word before it: its ring and its time say it, and so does its answer. */
const SAID_BY_ITS_LINE: ReadonlySet<SubagentState> = new Set<SubagentState>(['working', 'done']);

export interface SubagentLine {
  /** The status word, where it is worth saying before the rest. */
  readonly state: string;
  readonly text: string;
}

/** A row's second line: the status word where it is worth one, then what it does or answered. */
export function subagentLine(
  { state, word, preview }: Pick<SubagentFacts, 'state' | 'word' | 'preview'>,
  workspaceRoot: string | undefined,
): SubagentLine {
  const text = preview === null ? '' : withShortPaths(preview, workspaceRoot);
  return { state: text !== '' && SAID_BY_ITS_LINE.has(state) ? '' : word, text };
}

export interface SubagentModel {
  readonly model: string;
  readonly effort: string | null;
}

/** The model a subagent runs on and its thinking level, as far as its record says. */
export function subagentModel(
  record: OrchestrationV2Subagent | undefined,
  providers: readonly ModelPickerProvider[],
): SubagentModel | null {
  const slug =
    record?.executedModel?.trim() || record?.model?.trim() || record?.modelSelection?.model.trim();
  if (record === undefined || slug === undefined || slug === '') return null;
  const row = rowOf(providers, { instanceId: record.providerInstanceId, model: slug });
  if (row === null) return { model: cleanLabel(formatModelSlugName(slug)), effort: null };
  const selection = record.modelSelection ?? null;
  // A level is said only where the record names one: the model's default is not this subagent's.
  const levels = selection?.model === slug ? thinkingLevelsOf(row.model, selection) : null;
  const chosen = selection?.options?.find((option) => option.id === levels?.id)?.value;
  const level = levels?.levels.find((each) => each.value === chosen);
  return {
    model: cleanLabel(shortNameOf(row.model, row.provider.driver)),
    effort: level === undefined ? null : cleanLabel(level.label),
  };
}
