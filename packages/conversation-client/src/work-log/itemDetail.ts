import type {
  OrchestrationV2FileSearchResult,
  OrchestrationV2TurnItem,
} from "@consola/conversation";
import { commandItemOutput } from "../shared/commandOutput.ts";
import { toolOutputImages } from "@consola/harness-core/shared/toolOutput";
import {
  dynamicToolItemOutputText,
  formatToolValue,

  isSummarizedToolValue,
} from "@consola/harness-core/shared/toolOutputText";
import * as DateTime from "effect/DateTime";

export { isJsonToolText } from "@consola/harness-core/shared/toolOutputText";

/** One image of a tool's output, as t3's asset route names it (`contracts`' `AssetResource`). */
export interface ToolOutputImageAsset {
  readonly _tag: "tool-output-image";
  readonly threadId: OrchestrationV2TurnItem["threadId"];
  readonly itemId: OrchestrationV2TurnItem["id"];
  readonly index: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toolCallLines(input: {
  readonly command?: string | undefined;
  readonly args?: unknown;
}): {
  readonly command: string | null;
  readonly args: ReadonlyArray<readonly [string, string]> | null;
  readonly argsText: string | null;
} {
  if (input.command !== undefined) {
    const command = input.command.trim();
    return { command: command || null, args: null, argsText: null };
  }
  const args = input.args;
  if (isRecord(args) && !isSummarizedToolValue(args)) {
    const entries = Object.entries(args).flatMap(
      ([key, value]): Array<readonly [string, string]> => {
        if (value === undefined) return [];
        // An empty string or null can be the point of a call (a clear or reset), so show it.
        return [
          [
            key,
            typeof value === "string" && value !== ""
              ? value
              : (JSON.stringify(value) ?? String(value)),
          ],
        ];
      },
    );
    return { command: null, args: entries.length > 0 ? entries : null, argsText: null };
  }
  return { command: null, args: null, argsText: formatToolValue(args) };
}

function toolCallHasLines(lines: ReturnType<typeof toolCallLines>): boolean {
  return lines.command !== null || lines.args !== null || lines.argsText !== null;
}

const LIVE_TURN_ITEM_STATUSES: ReadonlySet<OrchestrationV2TurnItem["status"]> = new Set([
  "idle",
  "pending",
  "running",
  "waiting",
]);

/**
 * A running item keeps one key, so an open row fetches once while it streams and
 * again when it finishes, not on every update.
 */
export function turnItemDetailRevision(item: OrchestrationV2TurnItem): string {
  return LIVE_TURN_ITEM_STATUSES.has(item.status) ? "live" : DateTime.formatIso(item.updatedAt);
}

export function turnItemNeedsDetailFetch(item: OrchestrationV2TurnItem): boolean {
  switch (item.type) {
    case "command_execution":
      return item.outputOmitted === true;
    case "dynamic_tool":
      return item.outputOmitted === true || isSummarizedToolValue(item.input);
    default:
      return false;
  }
}

export interface FileSearchResultGroup {
  readonly fileName: string;
  readonly results: ReadonlyArray<OrchestrationV2FileSearchResult>;
}

/** Results under one heading per file, in first-seen order, the way `rg --heading` prints them. */
export function groupFileSearchResults(
  results: ReadonlyArray<OrchestrationV2FileSearchResult>,
): ReadonlyArray<FileSearchResultGroup> {
  const groups = new Map<string, OrchestrationV2FileSearchResult[]>();
  for (const result of results) {
    const group = groups.get(result.fileName);
    if (group) group.push(result);
    else groups.set(result.fileName, [result]);
  }
  return Array.from(groups, ([fileName, grouped]) => ({ fileName, results: grouped }));
}

function fileSearchResultsText(results: ReadonlyArray<OrchestrationV2FileSearchResult>): string {
  const groups = groupFileSearchResults(results).map((group) => [
    group.fileName,
    ...group.results.flatMap((result) => {
      const preview = result.preview?.trimEnd() ?? "";
      if (result.line === undefined) return preview.trim() ? [preview] : [];
      const position = `${result.line}${result.column === undefined ? "" : `:${result.column}`}`;
      return [`${position}: ${preview}`.trimEnd()];
    }),
  ]);
  // A plain file list stays one path per line; files with matches get a blank line between them.
  return groups.every((lines) => lines.length === 1)
    ? groups.map(([fileName]) => fileName).join("\n")
    : groups.map((lines) => lines.join("\n")).join("\n\n");
}

export function turnItemOutputText(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "command_execution": {
      const output = commandItemOutput(item);
      return output?.trim() ? output : null;
    }
    case "dynamic_tool":
      return dynamicToolItemOutputText(item);
    case "file_search":
      return item.results?.length ? fileSearchResultsText(item.results) : null;
    case "web_search":
      return item.results?.length
        ? item.results
            .map((result) =>
              [
                result.title?.trim() || result.url,
                result.title ? result.url : undefined,
                result.snippet?.trim(),
              ]
                .filter(Boolean)
                .join("\n"),
            )
            .join("\n\n")
        : null;
    default:
      return null;
  }
}

export function turnItemOutputImages(
  item: OrchestrationV2TurnItem,
): ReadonlyArray<ToolOutputImageAsset> {
  if (item.type !== "dynamic_tool" || item.outputOmitted === true) return [];
  return toolOutputImages(item.output).map((_, index) => ({
    _tag: "tool-output-image",
    threadId: item.threadId,
    itemId: item.id,
    index,
  }));
}

export function turnItemHasDetail(item: OrchestrationV2TurnItem): boolean {
  switch (item.type) {
    case "reasoning":
      return item.text.trim().length > 0;
    case "command_execution":
      return (
        toolCallLines({ command: item.input }).command !== null ||
        item.outputOmitted === true ||
        Boolean(item.output?.trim()) ||
        (item.exitCode !== undefined && item.exitCode !== 0)
      );
    case "file_change":
    case "checkpoint":
    case "fork":
    case "handoff":
      return true;
    case "file_search":
      return (item.results?.length ?? 0) > 0 || Boolean(item.pattern?.trim());
    case "web_search":
      return (item.results?.length ?? 0) > 0 || (item.patterns?.length ?? 0) > 0;
    case "dynamic_tool":
      return item.outputOmitted === true || toolCallHasLines(toolCallLines({ args: item.input }));
    case "approval_request":
      return Boolean(item.prompt?.trim());
    case "user_input_request":
      return item.questions.length > 0;
    case "notification":
      return Boolean(item.detail?.trim());
    case "system_notice":
      return item.message.trim().length > 0;
    case "error":
      return item.failure.message.trim().length > 0;
    case "proposed_plan":
      return item.markdown.trim().length > 0;
    case "todo_list":
      return item.steps.length > 0;
    case "subagent":
      return item.childThreadId !== null;
    default:
      return false;
  }
}
