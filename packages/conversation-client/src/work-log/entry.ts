/**
 * A turn item as an entry of a work log: t3's web app's `projectedWorkEntry` and the labels a row
 * shows (`session-logic.ts`'s `projectedWorkEntry`, `MessagesTimeline.logic.ts`'s
 * `workEntryDisplayLabel` and `workEntryIsVisibleInGroup`, at t3's 0b309b12), kept to what a work
 * log draws. Edited: a command's label is the agent's own description of it when the item has one,
 * else the command as `commandSummary` reads it; a thought's is its first sentence; an edit's names
 * what it did to its file; and a path is shortened by `shortPath`.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { cleanLabel } from '@consola/harness-core/shared/hiddenCharacters';
import {
  classifyToolActivity,
  collectToolFilePaths,
  dynamicToolTitle,
  formatReadToolLabel,
  formatSearchToolLabel,
} from '@consola/harness-core/shared/toolActivity';
import * as DateTime from 'effect/DateTime';

import { commandSummary, shortPath, withShortPaths } from './commandSummary.ts';
import {
  commandlessCommandLabel,
  GENERIC_COMMAND_TITLES,
  liveActivityToolStatus,
  liveThoughtLine,
  normalizeCompactToolLabel,
  resolveWorkEntryToolPresentation,
  toolGroupAction,
} from './presentation.ts';
import type { WorkLogPresentationEntry, WorkLogToolLifecycleStatus } from './presentation.ts';
import { toolNameLabel } from './toolName.ts';
import { extractToolActivityPresentation } from './toolPresentation.ts';

export interface WorkLogEntry extends WorkLogPresentationEntry {
  readonly runId: OrchestrationV2TurnItem['runId'];
  readonly itemType: OrchestrationV2TurnItem['type'];
  readonly toolLifecycleStatus: WorkLogToolLifecycleStatus;
  readonly structuredPayload: OrchestrationV2TurnItem;
}

/** When an item started, last changed and ended, in epoch milliseconds. */
export interface TurnItemTimes {
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly completedAt: number | null;
}

export function turnItemTimes(
  item: Pick<OrchestrationV2TurnItem, 'startedAt' | 'updatedAt' | 'completedAt'>,
): TurnItemTimes {
  return {
    startedAt: DateTime.toEpochMillis(item.startedAt ?? item.updatedAt),
    updatedAt: DateTime.toEpochMillis(item.updatedAt),
    completedAt: item.completedAt === null ? null : DateTime.toEpochMillis(item.completedAt),
  };
}

function entryStatus(item: OrchestrationV2TurnItem): WorkLogToolLifecycleStatus {
  switch (item.status) {
    case 'pending':
    case 'running':
    case 'waiting':
      return 'inProgress';
    case 'completed':
      return 'completed';
    case 'idle':
      return 'idle';
    case 'failed':
      return 'failed';
    case 'cancelled':
    case 'interrupted':
      return item.toolNonExecutionKind === 'declined' ? 'declined' : 'stopped';
  }
}

function entryTone(item: OrchestrationV2TurnItem): WorkLogEntry['tone'] {
  switch (item.type) {
    case 'reasoning':
      return 'thinking';
    case 'command_execution':
    case 'file_change':
    case 'file_search':
    case 'web_search':
    case 'dynamic_tool':
    case 'subagent':
    case 'thread_created':
    case 'user_input_request':
    case 'approval_request':
      return 'tool';
    default:
      return 'info';
  }
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * The entry of `item`: the same item always makes an equal entry. Its words are an agent's or a
 * program's, so no label of it holds characters that do not show (`cleanLabel`).
 */
export function workLogEntryOf(item: OrchestrationV2TurnItem): WorkLogEntry {
  const entry = entryOf(item);
  return {
    ...entry,
    label: cleanLabel(entry.label),
    ...(entry.toolTitle === undefined ? {} : { toolTitle: cleanLabel(entry.toolTitle) }),
  };
}

function entryOf(item: OrchestrationV2TurnItem): WorkLogEntry {
  const title = item.title?.trim() || null;
  const common = {
    id: item.id,
    createdAt: DateTime.formatIso(item.startedAt ?? item.updatedAt),
    runId: item.runId,
    tone: entryTone(item),
    itemType: item.type,
    toolLifecycleStatus: entryStatus(item),
    structuredPayload: item,
    ...extractToolActivityPresentation(item),
  } as const;
  switch (item.type) {
    case 'reasoning':
      return {
        ...common,
        label: title ?? 'Thinking',
        ...(item.text === '' ? {} : { detail: item.text }),
      };
    case 'command_execution':
      return {
        ...common,
        label: title ?? 'Ran command',
        command: item.input,
        rawCommand: item.input,
        toolTitle: title ?? 'Command',
        toolData: item,
      };
    case 'file_change':
      return {
        ...common,
        label: title ?? `Changed ${item.fileName}`,
        changedFiles:
          item.changes !== undefined && item.changes.length > 0
            ? item.changes.map((change) => change.path)
            : [item.fileName],
        toolTitle: title ?? 'File change',
        toolData: item,
      };
    case 'file_search':
      return {
        ...common,
        label: title ?? formatSearchToolLabel(asRecord(item)) ?? 'Searched files',
        ...(item.pattern === undefined ? {} : { detail: item.pattern }),
        toolTitle: title ?? 'File search',
        toolData: item,
      };
    case 'web_search':
      return {
        ...common,
        label: title ?? 'Searched the web',
        ...(item.patterns === undefined || item.patterns.length === 0
          ? {}
          : { detail: item.patterns.join(', ') }),
        toolTitle: title ?? 'Web search',
        toolData: item,
      };
    case 'dynamic_tool': {
      const classified = classifyToolActivity({
        itemType: 'dynamic_tool_call',
        data: { toolName: item.toolName ?? undefined, input: item.input },
      });
      const [readPath] = collectToolFilePaths({ input: item.input });
      const tool = item.toolName ?? 'Tool call';
      return {
        ...common,
        label:
          title ??
          (classified === 'read'
            ? formatReadToolLabel(readPath ?? '', 0)
            : classified === 'search'
              ? (formatSearchToolLabel({ input: item.input }) ?? tool)
              : tool),
        toolTitle: title ?? item.toolName ?? 'Tool',
        toolData: { input: item.input, output: item.output },
      };
    }
    case 'todo_list':
      return { ...common, label: todoListLabel(item) };
    case 'approval_request':
      return {
        ...common,
        label: title ?? 'Approval requested',
        detail: item.prompt ?? item.requestKind,
        toolData: item,
      };
    case 'user_input_request':
      return {
        ...common,
        label: title ?? (item.questionAnswer ? 'Answered questions' : 'Input requested'),
        ...(item.questionAnswer === undefined ? {} : { questionAnswer: item.questionAnswer }),
        toolData: item,
      };
    case 'subagent':
      return { ...common, label: title ?? 'Subagent', toolTitle: title ?? 'Subagent' };
    default:
      return { ...common, label: title ?? item.type.replaceAll('_', ' '), toolData: item };
  }
}

/** A to-do list on one line, as t3 draws each of its updates: `Tasks 2/5 · Run the suite`. */
export function todoListLabel(
  item: Extract<OrchestrationV2TurnItem, { type: 'todo_list' }>,
): string {
  const done = item.steps.filter((step) => step.status === 'completed').length;
  const current =
    item.steps.find((step) => step.status === 'running') ??
    item.steps.find((step) => step.status === 'pending');
  const tasks = `Tasks ${done}/${item.steps.length}`;
  return current === undefined ? tasks : `${tasks} · ${current.text}`;
}

// The names agents' shell tools go by: a title that is one of them says nothing of the command.
const SHELL_TOOL_NAMES = new Set([
  'bash',
  'command run',
  'exec',
  'exec_command',
  'execute',
  'execute command',
  'local_shell',
  'powershell',
  'run_command',
  'run_shell_command',
  'shell',
  'sh',
  'terminal',
  'zsh',
]);

/**
 * Whether a command's title is the agent's own description of it, and so worth showing in the
 * command's place. Not one: a title that only says a command ran (ACP's `Ran command`), the name of
 * the tool that ran it (Pi's `bash`), and the command itself (some ACP agents' `` `ls -la` ``).
 */
export function isCommandDescription(title: string | null | undefined, command: string): boolean {
  const words = oneLine(title ?? '');
  if (words === '') return false;
  const heading = normalizeCompactToolLabel(words);
  if (GENERIC_COMMAND_TITLES.has(heading)) return false;
  if (SHELL_TOOL_NAMES.has(heading.toLowerCase())) return false;
  return oneLine(words.replaceAll('`', '')) !== oneLine(command.replaceAll('`', ''));
}

const oneLine = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();

/** What an edit does to its file, and once it has. */
const OPERATION_WORDS: Readonly<Record<string, readonly [string, string]>> = {
  add: ['Create', 'Created'],
  create: ['Create', 'Created'],
  delete: ['Delete', 'Deleted'],
  remove: ['Delete', 'Deleted'],
  move: ['Move', 'Moved'],
  rename: ['Rename', 'Renamed'],
};
const EDIT_WORDS = ['Edit', 'Edited'] as const;

/** Whether an entry has not been done: it runs, waits for an answer, or was declined. */
const notDone = ({ toolLifecycleStatus }: WorkLogEntry): boolean =>
  toolLifecycleStatus === 'inProgress' || toolLifecycleStatus === 'declined';

function fileChangeLabel(
  entry: WorkLogEntry,
  item: Extract<OrchestrationV2TurnItem, { type: 'file_change' }>,
  workspaceRoot: string | undefined,
): string {
  const changes = item.changes ?? [];
  const operations = new Set<string>(changes.map((change) => change.operation));
  const [operation] = operations.size === 1 ? operations : [];
  const [does, did] =
    (operation === undefined ? undefined : OPERATION_WORDS[operation]) ?? EDIT_WORDS;
  const words = notDone(entry) ? does : did;
  const path = shortPath(changes[0]?.path ?? item.fileName, workspaceRoot);
  const more = changes.length > 1 ? ` +${changes.length - 1} more` : '';
  return `${words} ${path}${more}`;
}

const CLAUDE_MCP = 'mcp__';

/** An MCP tool as Claude names it (`mcp__<server>__<tool>`), as `server.tool`. */
function claudeMcpTool(name: string): string | null {
  if (!name.startsWith(CLAUDE_MCP)) return null;
  const end = name.indexOf('__', CLAUDE_MCP.length + 1);
  const tool = end === -1 ? '' : name.slice(end + 2);
  return tool === '' ? null : `${name.slice(CLAUDE_MCP.length, end)}.${tool}`;
}

/** What an entry's row says, on one line, with no character that does not show. */
export function workEntryLabel(entry: WorkLogEntry, workspaceRoot: string | undefined): string {
  const label = cleanLabel(entryLabel(entry, workspaceRoot));
  // A search that was not made does not say that it was.
  return SEARCHES.has(entry.itemType) && notDone(entry)
    ? label.replace(/^Searched(?=\s|$)/u, 'Search')
    : label;
}

const SEARCHES: ReadonlySet<WorkLogEntry['itemType']> = new Set([
  'file_search',
  'web_search',
  'dynamic_tool',
]);

function entryLabel(entry: WorkLogEntry, workspaceRoot: string | undefined): string {
  const item = entry.structuredPayload;
  switch (item.type) {
    case 'reasoning':
      return (
        liveThoughtLine(item.text) ||
        (entry.toolLifecycleStatus === 'inProgress' ? 'Thinking' : 'Thought')
      );
    case 'file_change':
      return fileChangeLabel(entry, item, workspaceRoot);
    case 'todo_list':
    case 'subagent':
      return entry.label;
    case 'web_search': {
      const queries = item.patterns ?? [];
      return queries.length === 0
        ? entry.label
        : `Searched the web for ${queries.map((query) => `“${query}”`).join(', ')}`;
    }
    case 'command_execution': {
      if (item.title !== null && isCommandDescription(item.title, item.input)) {
        return withShortPaths(oneLine(item.title), workspaceRoot);
      }
      break;
    }
    default:
      break;
  }
  const presentation = resolveWorkEntryToolPresentation(entry);
  if (presentation !== null) return presentation.displayName;
  if (entry.command !== undefined && entry.command.trim() !== '') {
    return commandSummary(entry.command, workspaceRoot);
  }
  const commandless = commandlessCommandLabel(
    entry,
    liveActivityToolStatus(entry.toolLifecycleStatus, false),
  );
  if (commandless !== null) return commandless;
  const action = toolGroupAction(entry);
  if (item.type === 'dynamic_tool') {
    if (action === 'code-search' || action === 'search') {
      const label = formatSearchToolLabel({ input: item.input });
      if (label !== undefined) return withShortPaths(label, workspaceRoot);
    }
    if (action === 'read') {
      const [first, ...others] = collectToolFilePaths({ input: item.input });
      if (first !== undefined) {
        return formatReadToolLabel(shortPath(first, workspaceRoot), others.length);
      }
    }
    const title = dynamicToolTitle(item.toolName, item.input, item.title);
    if (title !== undefined) return toolNameLabel(title, item.toolName);
    const mcp = item.title?.trim() ? null : claudeMcpTool(item.toolName ?? '');
    if (mcp !== null) return mcp;
  }
  if (item.type === 'approval_request' && item.prompt?.trim()) {
    return withShortPaths(item.prompt.replaceAll(/\s+/gu, ' ').trim(), workspaceRoot);
  }
  const label = withShortPaths(
    normalizeCompactToolLabel(entry.label).replaceAll(/\s+/gu, ' ') || entry.label,
    workspaceRoot,
  );
  return item.type === 'dynamic_tool' ? toolNameLabel(label, item.toolName) : label;
}

/** Whether an entry has something to say in a log: a thought with no words yet has not. */
export function workEntryIsVisible(entry: WorkLogEntry): boolean {
  return entry.itemType !== 'reasoning' || Boolean(entry.detail?.trim());
}
