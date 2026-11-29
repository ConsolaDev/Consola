import { LIMITS } from './limits.js';

/**
 * A tool as a server lists it, as the MCP SDK's `ListToolsResultSchema` reads it. The SDK's parse
 * keeps the fields MCP defines (`outputSchema`, `icons`, every annotation…) and drops those it does
 * not know, and a value carries every field it kept: those are what the relay hashes and what the
 * run door passes on. Only the fields the relay reads are named here.
 */
export type ToolDefinition = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: unknown;
  annotations?: { readOnlyHint?: boolean };
  /** MCP's open `_meta`, where the MCP Apps extension puts a tool's `ui` (`appOf`). */
  _meta?: unknown;
};

/** The scheme of an MCP app's document (the MCP Apps extension, SEP-1865). */
export const APP_DOCUMENT_SCHEME = 'ui://';

/**
 * The longest address of an app's document the relay reads, as `@consola/conversation`'s
 * `mcpAppToolResourceUri` reads one: past it, no host saves the document anyway.
 */
export const APP_DOCUMENT_URI_CHARS = 4096;

/** What JSON calls an object. */
const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `appOf`'s answer. */
export type ToolApp = { document: string | null; appOnly: boolean };

/**
 * What a tool's `_meta` says of its MCP app (the MCP Apps extension, SEP-1865), as the relay reads
 * it:
 *
 * - `document`: the `ui://` address of the app's document, `_meta.ui.resourceUri` or the
 *   deprecated flat `_meta["ui/resourceUri"]`, as `@consola/conversation`'s
 *   `mcpAppToolResourceUri` reads it (a string of the scheme, at most `APP_DOCUMENT_URI_CHARS`);
 *   null when it names none.
 * - `appOnly`: the tool says who may call it (`_meta.ui.visibility`, not absent or null) and
 *   does not name the model (`"model"`), so it is no tool of the agent's: `["app"]`, the extension's
 *   tool for its app alone, and anything else that does not name the model (`[]`, a string). A tool
 *   that says nothing is the model's and the app's, as the extension's default.
 */
export function appOf(tool: ToolDefinition): ToolApp {
  const meta = tool._meta;
  const ui = isObject(meta) && 'ui' in meta ? meta.ui : undefined;
  const flat = isObject(meta) && 'ui/resourceUri' in meta ? meta['ui/resourceUri'] : undefined;
  const uri = (isObject(ui) && 'resourceUri' in ui ? ui.resourceUri : undefined) ?? flat;
  const document =
    typeof uri === 'string' &&
    uri.startsWith(APP_DOCUMENT_SCHEME) &&
    uri.length <= APP_DOCUMENT_URI_CHARS
      ? uri
      : null;
  const visibility = isObject(ui) && 'visibility' in ui ? ui.visibility : undefined;
  const declared = visibility !== undefined && visibility !== null;
  const appOnly = declared && !(Array.isArray(visibility) && visibility.includes('model'));
  return { document, appOnly };
}

/** MCP's rule for a tool's name: 1 to 128 ASCII letters, digits, `_`, `-` and `.`. */
export const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

/** Whether the server marks a tool read-only. A tool it does not mark is a write tool. */
export const isReadOnly = (tool: ToolDefinition): boolean =>
  tool.annotations?.readOnlyHint === true;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** What JSON writes a value as, when it writes it at all (not `undefined`, a function, a symbol). */
const isWritten = (value: unknown): boolean =>
  value !== undefined &&
  typeof value !== 'function' &&
  typeof value !== 'symbol' &&
  typeof value !== 'bigint';

/**
 * `value` as JSON with every object's keys sorted (by UTF-16 code unit, as `sort` does) and every
 * array in its order, so two values that are equal as JSON are one text. Written with a list of
 * its own instead of recursion, so a value nested deeper than the stack goes is still read.
 */
export function canonicalJson(value: unknown): string {
  const out: string[] = [];
  // What is left to write, the next on top: a value, or text written as it is.
  const todo: Array<{ value: unknown } | string> = [{ value }];
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    if (typeof next === 'string') {
      out.push(next);
      continue;
    }
    const current = next.value;
    const parts: Array<{ value: unknown } | string> = [];
    if (Array.isArray(current)) {
      const items: readonly unknown[] = current;
      parts.push('[');
      items.forEach((item, index) => {
        if (index > 0) parts.push(',');
        parts.push({ value: isWritten(item) ? item : null });
      });
      parts.push(']');
    } else if (typeof current === 'object' && current !== null) {
      // Own keys only, read as data: a key named `__proto__` is a key like any other.
      const entries: Array<[string, unknown]> = Object.entries(current);
      parts.push('{');
      entries
        .filter(([, item]) => isWritten(item))
        .sort(([a], [b]) => byText(a, b))
        .forEach(([key, item], index) => {
          if (index > 0) parts.push(',');
          parts.push(`${JSON.stringify(key)}:`, { value: item });
        });
      parts.push('}');
    } else {
      out.push(JSON.stringify(current) ?? 'null');
      continue;
    }
    for (const part of parts.reverse()) todo.push(part);
  }
  return out.join('');
}

/**
 * A server's tools as one text, whatever the order it listed them in or of their keys: each tool's
 * canonical JSON, sorted by name (then by the JSON itself), in one array.
 */
export function canonicalToolsJson(tools: readonly ToolDefinition[]): string {
  const each = tools.map((tool) => ({ name: tool.name, json: canonicalJson(tool) }));
  each.sort((a, b) => byText(a.name, b.name) || byText(a.json, b.json));
  return `[${each.map((tool) => tool.json).join(',')}]`;
}

/**
 * The hash of a server's tools, `tools_hash`: SHA-256 (the `hash` given) of their canonical JSON.
 * The probe's hash and the run door's hash of each live list are this one function over the one
 * parse (`ToolDefinition`), so an unchanged server never reads as changed. It covers every field
 * the SDK's parse keeps (`_meta` among them), so it is tied to the SDK's version (`AGENTS.md`, "The
 * upstream").
 */
export const toolsHash = (tools: readonly ToolDefinition[], hash: (text: string) => string) =>
  hash(canonicalToolsJson(tools));

/** The tools whose names were granted, in the order the server listed them. */
export function onlyGranted(
  tools: readonly ToolDefinition[],
  granted: readonly string[],
): ToolDefinition[] {
  const names = new Set(granted);
  return tools.filter((tool) => names.has(tool.name));
}

/** Why a server's tool list is more than the relay takes (`tooLargeWords` says each). */
export type ToolListProblem =
  | 'too_many'
  | 'too_many_pages'
  | 'too_big'
  | 'name'
  | 'title'
  | 'description'
  | 'too_deep'
  | 'duplicate';

/** How many bytes `text` takes as UTF-8 (a lone surrogate as the three of its replacement). */
export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x8_00 ? 2 : point < 0x1_00_00 ? 3 : 4;
  }
  return bytes;
}

/** Whether `value` nests objects or arrays deeper than `levels`, itself the first. No recursion. */
function nestsDeeperThan(value: unknown, levels: number): boolean {
  const todo: Array<{ value: unknown; level: number }> = [{ value, level: 1 }];
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    const current = next.value;
    if (typeof current !== 'object' || current === null) continue;
    if (next.level > levels) return true;
    const items: readonly unknown[] = Array.isArray(current) ? current : Object.values(current);
    for (const item of items) todo.push({ value: item, level: next.level + 1 });
  }
  return false;
}

/** What is wrong with one tool, by the rules that need no other: its name, title, description. */
function toolProblem(tool: ToolDefinition): ToolListProblem | null {
  if (typeof tool.name !== 'string' || !TOOL_NAME_PATTERN.test(tool.name)) return 'name';
  if (tool.title !== undefined && tool.title.length > LIMITS.toolTitleChars) return 'title';
  if (tool.description !== undefined && tool.description.length > LIMITS.toolDescriptionChars) {
    return 'description';
  }
  if (nestsDeeperThan(tool, LIMITS.toolDepth)) return 'too_deep';
  return null;
}

/** A server's tool list read page by page, held to `LIMITS` as it grows. */
export type ToolTally = {
  /**
   * Counts one more page, and answers the first rule it breaks, or null. `answerBytes` is what the
   * page's answer held as it arrived, which counts when it is more than its tools' JSON: what a
   * parse drops was still read.
   */
  add(page: readonly ToolDefinition[], answerBytes?: number): ToolListProblem | null;
};

/**
 * A tally for one list: at most `LIMITS.tools` tools on at most as many pages, `LIMITS.toolListBytes`
 * in all (of their JSON, or of the answers that carried them when those held more), no name twice,
 * and each tool to its own rules. It stops at the first rule broken, so a list past one is never
 * read further.
 */
export function tallyTools(): ToolTally {
  let tools = 0;
  let pages = 0;
  let bytes = 0;
  const names = new Set<string>();
  return {
    add(page, answerBytes = 0) {
      pages += 1;
      if (pages > LIMITS.tools) return 'too_many_pages';
      let pageBytes = 0;
      for (const tool of page) {
        tools += 1;
        if (tools > LIMITS.tools) return 'too_many';
        const problem = toolProblem(tool);
        if (problem !== null) return problem;
        if (names.has(tool.name)) return 'duplicate';
        names.add(tool.name);
        const toolBytes = utf8Bytes(canonicalJson(tool));
        pageBytes += toolBytes;
        bytes += toolBytes;
        if (bytes > LIMITS.toolListBytes) return 'too_big';
      }
      bytes += Math.max(0, answerBytes - pageBytes);
      return bytes > LIMITS.toolListBytes ? 'too_big' : null;
    },
  };
}
