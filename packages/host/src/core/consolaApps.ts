/**
 * Consola's own MCP tools that draw an app (42.47, CON-215): each declares a `ui://` document
 * (`_meta.ui.resourceUri`), which the host serves (`resources/read`) with no domain in its policy,
 * so it runs under the strictest one an app can have, and each still answers the model in text, so
 * a client that draws no app, or a terminal, shows something.
 *
 * - `consola_show_changes`: the session's checkout's uncommitted changes (staged and unstaged,
 *   against `HEAD`), as a diff, with the untracked files named (`runtime/checkoutChanges.ts` reads
 *   them with git).
 * - `consola_write_artifact`: a document the agent writes for the person (a handover, by default,
 *   or a plan, findings, a summary), drawn in place. It is kept where the conversation keeps its
 *   tool calls (the thread's record, and an ended session's), and nowhere else: storing an
 *   artifact for another agent to read is CON-158's.
 *
 * Neither app may call a tool (`_meta.ui.visibility` `['model']`: the orchestration's
 * `McpAppRequests` refuses an app's call to a tool hidden from it), and neither tool writes
 * anything outside the conversation. Pure: the listings, the documents, and the answers.
 */
import { MCP_APP_MIME_TYPE } from '@consola/conversation/mcpApp';
import { ARTIFACT_APP_HTML, CHANGES_APP_HTML } from './consolaAppDocuments.ts';
import type { ResourceContents, ResourceListing, ToolAnswer, ToolListing } from './mcpProtocol.ts';
import { toolError } from './mcpProtocol.ts';

export const SHOW_CHANGES_TOOL = 'consola_show_changes';
export const WRITE_ARTIFACT_TOOL = 'consola_write_artifact';

export const CHANGES_APP_URI = 'ui://consola/changes.html';
export const ARTIFACT_APP_URI = 'ui://consola/artifact.html';

/** An artifact's name: the steps' grammar, which CON-158's artifact tools keep. */
export const ARTIFACT_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
/** An artifact's largest text, in bytes of UTF-8: the steps' limit. */
export const ARTIFACT_MAX_BYTES = 256 * 1024;
/** The name an artifact takes when the agent names none. */
export const DEFAULT_ARTIFACT_NAME = 'handover';

/** The most of a diff a tool's answer carries, in bytes of UTF-8; past it the diff is cut. */
export const CHANGES_DIFF_MAX_BYTES = 256 * 1024;
/** The most changed files, and untracked ones, an answer names. */
export const CHANGES_FILES_MAX = 500;

/** Each app's `ui`: its document, and the model alone may call the tool. */
const appMeta = (resourceUri: string) => ({ ui: { resourceUri, visibility: ['model'] } });

export const CONSOLA_APP_TOOLS: readonly ToolListing[] = [
  {
    name: SHOW_CHANGES_TOOL,
    description:
      "Shows the uncommitted changes in this session's checkout (staged and unstaged, against " +
      'HEAD), with the untracked files named. The person sees them drawn as a diff in the ' +
      'conversation; you get the same diff as text. It changes nothing.',
    inputSchema: { type: 'object', properties: {}, required: [] },
    annotations: {
      title: 'Show changes',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: appMeta(CHANGES_APP_URI),
  },
  {
    name: WRITE_ARTIFACT_TOOL,
    description:
      'Writes a document for the person, drawn in place in this conversation: a handover (what ' +
      'was done, what is left, what to know to carry on), a plan, findings or a summary. Use the ' +
      `name "${DEFAULT_ARTIFACT_NAME}" for a handover. It is kept with the conversation, ` +
      'nowhere else, and changes no file. At most 256 KiB of text.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: `Lowercase letters, digits and dashes, starting with a letter, at most 64 (default "${DEFAULT_ARTIFACT_NAME}").`,
        },
        content: {
          type: 'string',
          description: 'The document, whole (Markdown is shown as text).',
        },
      },
      required: ['content'],
    },
    annotations: {
      title: 'Write artifact',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: appMeta(ARTIFACT_APP_URI),
  },
];

const CONSOLA_APP_TOOL_NAMES: ReadonlySet<string> = new Set(
  CONSOLA_APP_TOOLS.map((tool) => tool.name),
);

/** Whether `name` is one of Consola's app tools. */
export const isConsolaAppTool = (name: string): boolean => CONSOLA_APP_TOOL_NAMES.has(name);

const DOCUMENTS: Readonly<Record<string, { readonly name: string; readonly html: string }>> = {
  [CHANGES_APP_URI]: { name: 'Changes', html: CHANGES_APP_HTML },
  [ARTIFACT_APP_URI]: { name: 'Artifact', html: ARTIFACT_APP_HTML },
};

export const CONSOLA_APP_RESOURCES: readonly ResourceListing[] = Object.entries(DOCUMENTS).map(
  ([uri, document]) => ({
    uri,
    name: document.name,
    description: `The view ${document.name === 'Changes' ? SHOW_CHANGES_TOOL : WRITE_ARTIFACT_TOOL} draws.`,
    mimeType: MCP_APP_MIME_TYPE,
  }),
);

/**
 * An app's document as `resources/read` answers it, or null for any other address. Its `_meta.ui`
 * declares no domain, so the policy it is saved and served with is the strictest
 * (`connect-src 'none'`, nothing from another origin), and asks for a border.
 */
export function readConsolaAppResource(uri: string): ResourceContents | null {
  const document = Object.hasOwn(DOCUMENTS, uri) ? DOCUMENTS[uri] : undefined;
  if (document === undefined) return null;
  return {
    uri,
    mimeType: MCP_APP_MIME_TYPE,
    text: document.html,
    _meta: { ui: { prefersBorder: true } },
  };
}

const utf8 = new TextEncoder();
const byteLength = (text: string): number => utf8.encode(text).byteLength;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An artifact the agent asked to write, read from its arguments, or why it cannot be. */
export function readArtifact(
  args: unknown,
):
  | { readonly ok: true; readonly name: string; readonly content: string }
  | { readonly ok: false; readonly error: string } {
  const fields = isRecord(args) ? args : {};
  const name = fields.name === undefined ? DEFAULT_ARTIFACT_NAME : fields.name;
  if (typeof name !== 'string' || !ARTIFACT_NAME_PATTERN.test(name)) {
    return {
      ok: false,
      error: `${WRITE_ARTIFACT_TOOL} needs \`name\` as lowercase letters, digits and dashes, starting with a letter, at most 64 (or none, for "${DEFAULT_ARTIFACT_NAME}").`,
    };
  }
  const content = fields.content;
  if (typeof content !== 'string' || content.trim() === '') {
    return { ok: false, error: `${WRITE_ARTIFACT_TOOL} needs \`content\`, as text.` };
  }
  if (byteLength(content) > ARTIFACT_MAX_BYTES) {
    return {
      ok: false,
      error: `The artifact is ${byteLength(content)} bytes; an artifact can be at most ${ARTIFACT_MAX_BYTES} bytes (256 KiB). Write a shorter one.`,
    };
  }
  return { ok: true, name, content };
}

/**
 * `consola_write_artifact`'s answer: the model reads a line saying it was written (it wrote the
 * text itself, so it is not sent back), and the app reads the name and the text.
 */
export function writeArtifactAnswer(args: unknown): ToolAnswer {
  const artifact = readArtifact(args);
  if (!artifact.ok) return toolError(artifact.error);
  const bytes = byteLength(artifact.content);
  return {
    isError: false,
    text: `Wrote the artifact "${artifact.name}" (${bytes} bytes). The person sees it drawn in the conversation.`,
    structured: { name: artifact.name, bytes, content: artifact.content },
  };
}

/** One changed file, as `git diff --numstat` counts it; a binary file has no counts. */
export type ChangedFile = {
  readonly path: string;
  readonly added: number | null;
  readonly removed: number | null;
};

/**
 * `git diff --numstat -z`'s output read: `<added>\t<removed>\t<path>\0` for each file, or for a
 * rename `<added>\t<removed>\t\0<from>\0<to>\0` (the new path is named); `-` counts a binary file.
 */
export function readNumstat(output: string): readonly ChangedFile[] {
  const fields = output.split('\0');
  const files: ChangedFile[] = [];
  const count = (value: string | undefined): number | null =>
    value !== undefined && /^\d+$/.test(value) ? Number(value) : null;
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] ?? '';
    if (field === '') continue;
    const [added, removed, ...rest] = field.split('\t');
    let path = rest.join('\t');
    if (path === '') {
      // A rename: the from and to paths follow as fields of their own.
      path = fields[index + 2] ?? fields[index + 1] ?? '';
      index += 2;
    }
    if (path !== '') files.push({ path, added: count(added), removed: count(removed) });
  }
  return files;
}

/** The checkout's changes as git gave them (`runtime/checkoutChanges.ts`). */
export type CheckoutChanges = {
  /** `git diff <base>`'s patch. */
  readonly diff: string;
  /** `git diff <base> --numstat -z`'s output. */
  readonly numstat: string;
  /** `git ls-files --others --exclude-standard -z`'s output. */
  readonly untracked: string;
  /** What the diff is against: `HEAD`, or the empty tree for a repository with no commit. */
  readonly base: 'HEAD' | 'no commit';
};

/** `text` cut at the last whole line that fits `maxBytes` of UTF-8, and whether it was cut. */
export function cutAtLine(
  text: string,
  maxBytes: number,
): { readonly text: string; readonly cut: boolean } {
  if (byteLength(text) <= maxBytes) return { text, cut: false };
  // Measure as the encoder does, then step back to a line's start.
  const bytes = utf8.encode(text).subarray(0, maxBytes);
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const lastLine = decoded.lastIndexOf('\n');
  const kept = lastLine === -1 ? '' : decoded.slice(0, lastLine + 1);
  return { text: kept, cut: true };
}

/**
 * `consola_show_changes`'s answer: the model reads a line counting the changes, the untracked
 * files and the diff; the app reads the same as structure. The diff is cut at a line past
 * `CHANGES_DIFF_MAX_BYTES`, and so said.
 */
export function showChangesAnswer(changes: CheckoutChanges): ToolAnswer {
  const files = readNumstat(changes.numstat).slice(0, CHANGES_FILES_MAX);
  const untracked = changes.untracked
    .split('\0')
    .filter((path) => path !== '')
    .slice(0, CHANGES_FILES_MAX);
  const { text: diff, cut } = cutAtLine(changes.diff, CHANGES_DIFF_MAX_BYTES);
  const added = files.reduce((sum, file) => sum + (file.added ?? 0), 0);
  const removed = files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
  const base = changes.base === 'HEAD' ? 'HEAD' : 'the empty tree (no commit yet)';
  const lines = [
    files.length === 0 && untracked.length === 0
      ? `No changes: the checkout matches ${base}.`
      : `${files.length} ${files.length === 1 ? 'file' : 'files'} changed against ${base}, +${added} -${removed}; ${untracked.length} untracked.`,
  ];
  if (untracked.length > 0) lines.push('', 'Untracked:', ...untracked.map((path) => `  ${path}`));
  if (cut) lines.push('', `The diff below is cut at ${CHANGES_DIFF_MAX_BYTES} bytes.`);
  if (diff !== '') lines.push('', diff.replace(/\n$/, ''));
  return {
    isError: false,
    text: lines.join('\n'),
    structured: { base: changes.base, files, untracked, diff, truncated: cut },
  };
}
