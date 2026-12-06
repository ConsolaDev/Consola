/**
 * The icon of a work log's row or group, by name, as t3's web app picks it
 * (`TimelineWorkEntryRow.logic.ts`: `toolGroupSummaryIconName`, `workEntryIconName`). Edited: a step
 * that opened an image has an icon of its own, and a view draws each name itself.
 */
import { isJavaScriptReplTool } from '@consola/harness-core/shared/toolActivity';

import type { WorkLogEntry } from './entry.ts';
import { resolveWorkEntryToolPresentation, toolGroupAction } from './presentation.ts';
import type { ToolGroupSummaryKind } from './presentation.ts';

export type WorkLogIconName =
  | 'bot'
  | 'brain'
  | 'browser'
  | 'code'
  | 'computer'
  | 'device'
  | 'eye'
  | 'globe'
  | 'hammer'
  | 'image'
  | 'message'
  | 'pen'
  | 'pull-request'
  | 'search'
  | 'terminal'
  | 'thread'
  | 'wrench'
  | 'zap';

/** The icon of a group of steps. */
export function toolGroupIcon(kind: ToolGroupSummaryKind): WorkLogIconName {
  switch (kind) {
    case 'pull-request':
    case 'link-pr':
    case 'unlink-pr':
    case 'list-prs':
    case 'watch-pr':
    case 'unwatch-pr':
      return 'pull-request';
    case 'read':
      return 'eye';
    case 'edit':
      return 'pen';
    case 'command':
      return 'terminal';
    case 'thread-create':
      return 'thread';
    case 'browser':
      return 'browser';
    case 'device':
      return 'device';
    case 'search':
      return 'globe';
    case 'code-search':
      return 'search';
    case 'other':
      return 'wrench';
    case 'reasoning':
      return 'brain';
    case 'agent-tool':
      return 'bot';
    case 'tone-tool':
      return 'zap';
    case 'dynamic-tool':
    case 'update':
    case 'mixed':
      return 'hammer';
  }
}

/** The icon of one step. */
export function workEntryIcon(entry: WorkLogEntry): WorkLogIconName {
  const item = entry.structuredPayload;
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
  return action === 'other' ? 'wrench' : toolGroupIcon(action);
}
