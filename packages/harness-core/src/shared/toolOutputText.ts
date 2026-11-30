/**
 * The text a conversation shows for a tool row's output: the `dynamic_tool` case of t3's
 * `turnItemOutputText` and the helpers it reads (`client-runtime`'s `work-log/itemDetail.ts`, at
 * t3's c1bc3845), moved here by 42.24 (CON-192) so the client that draws the row
 * (`@consola/conversation-client`'s `work-log/itemDetail.ts`) and a harness's tests that check
 * what the row will say (`@consola/harness-pi`'s `adapter.test.ts`) read the same function: a
 * harness imports no client package. It does no I/O.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { MCP_APP_OUTPUT_KEY } from '@consola/conversation/mcpApp';
import { mcpToolResultOutput, toolOutputImageBlocks } from './toolOutput.ts';

type DynamicToolItem = Extract<OrchestrationV2TurnItem, { readonly type: 'dynamic_tool' }>;

const MAX_TEXT_BLOCK_DEPTH = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A value the host summarized in place of a long one (`truncated` with its `summary`). */
export function isSummarizedToolValue(value: unknown): boolean {
  return isRecord(value) && value.truncated === true && typeof value.summary === 'string';
}

function textFromBlocks(
  value: unknown,
  depth: number,
  imageBlocks: readonly unknown[],
): string | null {
  if (depth > MAX_TEXT_BLOCK_DEPTH) return null;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts = value.map((block) => textFromBlocks(block, depth + 1, imageBlocks));
    return parts.every((part) => part !== null)
      ? parts.filter((part) => part !== '').join('\n')
      : null;
  }
  if (!isRecord(value)) return null;
  if (value.type === 'text' && typeof value.text === 'string') return value.text;
  if (value.type === 'image') return imageBlocks.includes(value) ? '' : '[image]';
  if (value.type === 'resource_link' && typeof value.uri === 'string') return value.uri;
  if (value.type === 'resource' && isRecord(value.resource)) {
    const resource = value.resource;
    if (typeof resource.text === 'string') return resource.text;
    if (typeof resource.uri === 'string') return resource.uri;
  }
  const keys = Object.keys(value).filter((key) => key !== 'isError' && key !== 'is_error');
  if (keys.length === 1 && keys[0] === 'content') {
    return textFromBlocks(value.content, depth + 1, imageBlocks);
  }
  if (keys.length === 2 && keys.includes('content') && keys.includes('structuredContent')) {
    const text = textFromBlocks(value.content, depth + 1, imageBlocks);
    const images = Array.isArray(value.content)
      ? value.content.filter((block) => isRecord(block) && block.type === 'image')
      : [];
    const structured = formatJsonValue(value.structuredContent);
    if (structured !== null && (images.length > 0 || !text?.trim())) {
      const markers = textFromBlocks(images, depth + 1, imageBlocks);
      return [structured, markers].filter(Boolean).join('\n');
    }
    return text?.trim() ? text : null;
  }
  return null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Whether a tool's text is JSON: one document, documents a blank line apart, or JSON lines. */
export function isJsonToolText(text: string): boolean {
  if (parseJson(text) !== undefined) return true;
  const trimmed = text.trim();
  const documents = trimmed.split(/\n\s*\n/);
  if (documents.length > 1 && documents.every((part) => parseJson(part) !== undefined)) {
    return true;
  }
  return trimmed
    .split(/\n\s*/)
    .every((line) => /^[[{]/.test(line) && parseJson(line) !== undefined);
}

// A string's opening quote, or a number and its mantissa. Scan only parsed JSON: every string closes.
const QUOTE_OR_NUMBER = /"|(-?\d+(?:\.\d+)?)(?:[eE][+-]?\d+)?/g;

const isLineTerminator = (char: string | undefined): boolean =>
  char === '\n' || char === '\r' || char === '\u2028' || char === '\u2029';

/**
 * Where the JSON string whose characters start at `from` closes, as `"(?:[^"\\]|\\.)*"` reads
 * one (a backslash escapes any character but a line terminator): the index of its closing quote,
 * or, for a string that never closes, `{ stop }`, where reading it stopped.
 */
function closingQuote(json: string, from: number): number | { readonly stop: number } {
  let index = from;
  while (index < json.length) {
    const char = json[index];
    if (char === '"') return index;
    if (char !== '\\') {
      index += 1;
    } else if (index + 1 < json.length && !isLineTerminator(json[index + 1])) {
      index += 2;
    } else {
      return { stop: index };
    }
  }
  return { stop: index };
}

/**
 * Keep raw JSON when numbers are unsafe integers, overflow, or underflow to zero. Strings are
 * skipped whole, so the numbers inside them are not read: the tokens
 * `/"(?:[^"\\]|\\.)*"|(-?\d+(?:\.\d+)?)(?:[eE][+-]?\d+)?/g` finds, without its time in the square
 * of a long string that never closes.
 */
function hasLossyJsonNumber(json: string): boolean {
  const tokens = new RegExp(QUOTE_OR_NUMBER);
  // A quote before this index is escaped inside a string that never closes, so it opens none.
  let unclosedUntil = 0;
  for (let match = tokens.exec(json); match !== null; match = tokens.exec(json)) {
    const [token, mantissa] = match;
    if (mantissa === undefined) {
      if (match.index >= unclosedUntil) {
        const close = closingQuote(json, match.index + 1);
        if (typeof close === 'number') tokens.lastIndex = close + 1;
        else unclosedUntil = close.stop;
      }
      continue;
    }
    const value = Number(token);
    if (
      !Number.isFinite(value) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value)) ||
      (value === 0 && /[1-9]/.test(mantissa))
    ) {
      return true;
    }
  }
  return false;
}

function prettyJsonText(text: string): string {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return text;
  const whole = parseJson(trimmed);
  if (whole !== undefined) {
    return hasLossyJsonNumber(trimmed) ? text : JSON.stringify(whole, null, 2);
  }
  const lines = trimmed.split('\n').filter((line) => line.trim());
  const documents = lines.map((line) => parseJson(line.trim()));
  if (documents.some((part) => part === undefined) || hasLossyJsonNumber(trimmed)) {
    return text;
  }
  return documents.map((part) => JSON.stringify(part, null, 2)).join('\n\n');
}

function formatJsonValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && !value.trim()) return null;
  let json: string | undefined;
  try {
    json = JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
  if (json === undefined || json === '{}' || json === '[]') return null;
  return json;
}

/**
 * A tool value as a row shows it: its text blocks' text (JSON pretty-printed when that is safe),
 * an image block as `[image]` unless it is previewed, else the value as JSON; null for nothing.
 */
export function formatToolValue(
  value: unknown,
  hasImagePreview = false,
  previewedImageBlocks = toolOutputImageBlocks(value),
): string | null {
  if (value === undefined || value === null) return null;
  if (hasImagePreview && isRecord(value) && value.type === 'image') return null;
  const text = textFromBlocks(value, 0, previewedImageBlocks);
  if (text !== null) return text.trim() ? prettyJsonText(text) : null;
  return formatJsonValue(value);
}

// App calls store the provider result beside the app reference; its images get no preview.
function dynamicToolOutputText(item: DynamicToolItem): string | null {
  const output = item.output;
  if (!isRecord(output) || !(MCP_APP_OUTPUT_KEY in output) || !('result' in output)) {
    return formatToolValue(output, item.viewedImagePath !== undefined);
  }
  const result = output.result;
  return formatToolValue(isRecord(result) ? mcpToolResultOutput(result) : result, false, []);
}

/** The text a tool row shows for its output: t3's `turnItemOutputText`, its `dynamic_tool` case. */
export function dynamicToolItemOutputText(item: DynamicToolItem): string | null {
  return item.outputOmitted === true ? null : dynamicToolOutputText(item);
}
