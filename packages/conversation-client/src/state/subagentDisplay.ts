import { cleanLabel } from '@consola/harness-core/shared/hiddenCharacters';
import type { ServerProvider } from '@consola/harness-core';
import type {
  ModelSelection,
  OrchestrationV2TurnItemStatus,
  OrchestrationV2ThreadShell,
  OrchestrationProjectShell,
} from '@consola/conversation';
import { formatModelSlugName, resolveSelectableModel } from '@consola/harness-core/shared/model';
import { fileDisplayName } from '../shared/path.ts';
import { linksWithTextAsText } from '../shared/markdownLinks.ts';
import { resolveModelShortName } from '../providerClients.ts';
import { isTerminalSubagentStatus } from './subagentRuntime.ts';
import { mFallback, msg } from '../i18n.ts';
import type { MFunctionType } from '../i18n.ts';

export function subagentGroupSummary(
  members: ReadonlyArray<{ readonly status: OrchestrationV2TurnItemStatus }>,
  resolve: MFunctionType = mFallback,
) {
  const active = members.some(
    ({ status }) => status === 'pending' || status === 'running' || status === 'waiting',
  );
  return {
    label: active
      ? resolve(
          msg(
            '{count, plural, one {Kicked off {count} subagent} other {Kicked off {count} subagents}}',
            {
              count: members.length,
            },
          ),
        )
      : resolve(
          msg('{count, plural, one {Ran {count} subagent} other {Ran {count} subagents}}', {
            count: members.length,
          }),
        ),
    active,
    failed: members.some(({ status }) => status === 'failed'),
  };
}

const SUBAGENT_STATUS_COUNTS = {
  working: msg('{count} working'),
  done: msg('{count} done'),
  failed: msg('{count} failed'),
  stopped: msg('{count} stopped'),
  idle: msg('{count} idle'),
};

export function summarizeSubagentStatuses(
  statuses: readonly OrchestrationV2TurnItemStatus[],
  resolve: MFunctionType = mFallback,
): string {
  const counts = { working: 0, done: 0, failed: 0, stopped: 0, idle: 0 };
  for (const status of statuses) {
    if (status === 'pending' || status === 'running' || status === 'waiting') counts.working += 1;
    else if (status === 'completed') counts.done += 1;
    else if (status === 'failed') counts.failed += 1;
    else if (status === 'idle') counts.idle += 1;
    else counts.stopped += 1;
  }
  return (Object.keys(counts) as Array<keyof typeof counts>)
    .filter((key) => counts[key] > 0)
    .map((key) => resolve(SUBAGENT_STATUS_COUNTS[key], { count: counts[key] }))
    .join(' · ');
}

/** A subagent's name as it is drawn, with no character that does not show. */
export function formatSubagentDisplayTitle(title: string): string {
  return cleanLabel(displayTitleOf(title));
}

function displayTitleOf(title: string): string {
  const displayTitle = title.replace(/^Subagent:\s*/i, '');
  const path = /^\/root\/(?:[^/]+\/)*([^/]+)\/?$/u.exec(displayTitle);
  if (path === null) return displayTitle;

  const name = path[1]!.replaceAll(/[_\s]+/gu, ' ').trim();
  return name.replaceAll(/(^|\s)\S/gu, (letter) => letter.toUpperCase()) || displayTitle;
}

export function resolveSubagentMetadata(
  input: {
    readonly model: string | null;
    readonly modelSelection?: Pick<ModelSelection, 'model'> | undefined;
    readonly provider?: Pick<ServerProvider, 'driver' | 'models'> | null | undefined;
    readonly parentThread?:
      | Pick<OrchestrationV2ThreadShell, 'projectId' | 'worktreePath'>
      | null
      | undefined;
    readonly childThread?:
      | Pick<OrchestrationV2ThreadShell, 'branch' | 'worktreePath'>
      | null
      | undefined;
    readonly parentProject?: Pick<OrchestrationProjectShell, 'workspaceRoot'> | null | undefined;
    readonly childProject?:
      | Pick<OrchestrationProjectShell, 'id' | 'title' | 'workspaceRoot'>
      | null
      | undefined;
  },
  resolve: MFunctionType = mFallback,
) {
  const model = input.model?.trim() || input.modelSelection?.model.trim();
  const slug = input.provider
    ? resolveSelectableModel(input.provider.driver, model, input.provider.models)
    : model;
  const catalogModel = input.provider?.models.find((candidate) => candidate.slug === slug);
  const reportedLabel = catalogModel
    ? (resolveModelShortName(catalogModel, input.provider?.driver) ?? catalogModel.name)
    : model
      ? formatModelSlugName(model)
      : resolve(msg('Not reported'));
  const qualifier = catalogModel?.subProvider?.trim();
  const modelLabel = qualifier
    ? reportedLabel
        .replace(
          new RegExp(
            `^${qualifier.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}(?:\\s*[.:/-]\\s*|\\s+)`,
            'iu',
          ),
          '',
        )
        .trim() || reportedLabel
    : reportedLabel;
  const parentWorkspace = input.parentThread?.worktreePath ?? input.parentProject?.workspaceRoot;
  const childWorkspace = input.childThread?.worktreePath ?? input.childProject?.workspaceRoot;
  const workspace = [
    ...(input.parentThread &&
    input.childProject &&
    input.childProject.id !== input.parentThread.projectId
      ? [
          {
            label: resolve(msg('Project', { $context: 'field label' })),
            value: input.childProject.title,
          },
        ]
      : []),
    ...(parentWorkspace && childWorkspace && parentWorkspace !== childWorkspace
      ? [
          {
            label: input.childThread?.branch
              ? resolve(msg('Branch', { $context: 'field label' }))
              : input.childThread?.worktreePath
                ? resolve(msg('Worktree', { $context: 'field label' }))
                : resolve(msg('Workspace', { $context: 'field label' })),
            value: input.childThread?.branch ?? fileDisplayName(childWorkspace),
          },
        ]
      : []),
  ];
  return { modelLabel, modelSlug: slug ?? model ?? null, workspace };
}

export function subagentDetailPreview(input: {
  readonly status: OrchestrationV2TurnItemStatus;
  readonly result?: string | null | undefined;
  readonly progress?: string | null | undefined;
}): string | null {
  const terminal = isTerminalSubagentStatus(input.status);
  const preferred = terminal ? input.result : input.progress;
  const fallback = terminal ? input.progress : input.result;
  const detail = preferred?.trimStart() || fallback?.trimStart() || '';
  if (detail.length <= 280) return detail.trimEnd().replaceAll(/\s+/gu, ' ') || null;
  const whitespace = /\s+/uy;
  let compact = '';
  for (let index = 0; index < detail.length; index += 1) {
    whitespace.lastIndex = index;
    const gap = whitespace.exec(detail);
    if (gap) {
      index += gap[0].length;
      if (index === detail.length) break;
      if (compact.length > 0) compact += ' ';
    }
    compact += detail[index];
    if (compact.length > 280) {
      let end = 280;
      const previous = compact.charCodeAt(end - 1);
      const next = compact.charCodeAt(end);
      if (previous >= 0xd8_00 && previous <= 0xdb_ff && next >= 0xdc_00 && next <= 0xdf_ff) {
        end -= 1;
      }
      return `${compact.slice(0, end).trimEnd()}…`;
    }
  }
  return compact || null;
}

export function subagentCardDetail(detail: string | null | undefined): string | null {
  if (!detail || /^Child task ended with status\b/i.test(detail)) return null;
  return (
    cleanLabel(
      linksWithTextAsText(detail)
        .replaceAll('`', '')
        .replaceAll(/^[ \t]*[-*][ \t]+/gm, ''),
    ) || null
  );
}
