/**
 * A conversation's own worktree, the host's pure part: how its branch and folder are named,
 * whether a first message may ask for one (`decideWorkspaceStart`), and the agent's three tools
 * (`consola_worktree_handoff`, `consola_worktree_status`, `consola_worktree_list`): their
 * listings, the readers of their arguments, and their answers.
 *
 * Every branch Consola makes for a conversation is under `consola/` (`CONSOLA_BRANCH_PREFIX`),
 * never a prefix from the orchestration's settings: a new worktree starts on a temporary branch,
 * `consola/<8 hex digits>`, which is renamed from the first message once a name comes. Its folder
 * is a direct child of the worktrees folder desktop main hands the host, named once, as it is
 * made: `<repository>-<8 hex>` for a temporary branch, `<repository>-<branch>-<8 hex of the
 * repository and the branch>` for a named one, with `-2`, `-3`… on a collision (which the runtime
 * finds on disk: `withCollisionSuffix`). `runtime/worktrees.ts` does the rest.
 */
import {
  CONSOLA_BRANCH_PREFIX,
  readConversationWorkspaceStart,
} from '@consola/conversation/worktrees';
import type { BranchNamingOptions } from '@consola/harness-core';
import { formatGeneratedBranchName } from '@consola/harness-core/shared/git';
import * as Duration from 'effect/Duration';
import type * as Types from 'effect/Types';
import type { ToolAnswer, ToolListing } from './mcpProtocol.ts';

/** A temporary branch: `consola/` and eight hex digits. */
const TEMPORARY_BRANCH = /^consola\/[0-9a-f]{8}$/;
const HEX8 = /^[0-9a-f]{8}$/;

/** The temporary branch a new worktree starts on, from eight hex digits. */
export function temporaryBranch(hex8: string): string {
  if (!HEX8.test(hex8)) throw new Error(`A temporary branch takes eight hex digits, not ${hex8}.`);
  return `${CONSOLA_BRANCH_PREFIX}${hex8}`;
}

/** Whether `branch` is still a temporary one, which a generated name may replace. */
export const isTemporaryBranch = (branch: string): boolean => TEMPORARY_BRANCH.test(branch);

/**
 * How a generated branch name is made a branch (harness-core's `formatGeneratedBranchName`):
 * always under `consola/`. The orchestration's settings' `branchNamePrefix` is never read.
 */
export const BRANCH_NAMING: BranchNamingOptions = {
  mode: 'static',
  prefix: 'consola',
  instructions: '',
};

/**
 * `name` as a branch of Consola's: made safe as harness-core makes a generated name safe, under
 * `consola/` once (a name that has the prefix keeps it, never doubled).
 */
export function consolaBranch(name: string): string {
  let rest = name.trim();
  while (rest.startsWith(CONSOLA_BRANCH_PREFIX)) rest = rest.slice(CONSOLA_BRANCH_PREFIX.length);
  return formatGeneratedBranchName(rest, BRANCH_NAMING);
}

/** How long a branch name may take to generate before the temporary one stays. */
export const BRANCH_NAME_TIMEOUT = Duration.seconds(20);

/** Eight hex digits of `text` (32-bit FNV-1a): a folder name's, never a secret's. */
export function folderHash(text: string): string {
  let hash = 0x81_1c_9d_c5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** A part of a folder name: letters, digits, `.`, `_` and `-`, with nothing hidden or empty. */
const folderPart = (text: string, maxLength: number): string => {
  const cleaned = text
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replaceAll(/-{2,}/g, '-')
    .slice(0, maxLength);
  let start = 0;
  let end = cleaned.length;
  while (start < end && '.-_'.includes(cleaned[start] ?? '')) start += 1;
  while (end > start && '.-_'.includes(cleaned[end - 1] ?? '')) end -= 1;
  return cleaned.slice(start, end);
};

/** The repository's folder name (its root's last part) as a worktree folder's first part. */
export function repositoryFolderName(rootName: string): string {
  return folderPart(rootName, 40) || 'repository';
}

/**
 * A new worktree's folder name, under the worktrees folder: `<repository>-<8 hex>` for a
 * temporary branch, else `<repository>-<branch>-<8 hex of commonDir and branch>`, the branch
 * without `consola/` and with `/` as `-`. Named once, as the worktree is made.
 */
export function worktreeFolderName(input: {
  /** `repositoryFolderName` of the project's root. */
  readonly repository: string;
  readonly branch: string;
  /** The repository's common git folder, which every worktree of it shares. */
  readonly commonDir: string;
}): string {
  if (isTemporaryBranch(input.branch)) {
    return `${input.repository}-${input.branch.slice(CONSOLA_BRANCH_PREFIX.length)}`;
  }
  const bare = input.branch.startsWith(CONSOLA_BRANCH_PREFIX)
    ? input.branch.slice(CONSOLA_BRANCH_PREFIX.length)
    : input.branch;
  const slug = folderPart(bare.replaceAll('/', '-'), 40) || 'branch';
  return `${input.repository}-${slug}-${folderHash(`${input.commonDir}\0${input.branch}`)}`;
}

/** `name` as the `attempt`th folder of that name tried: itself, then `-2`, `-3`… */
export const withCollisionSuffix = (name: string, attempt: number): string =>
  attempt <= 1 ? name : `${name}-${attempt}`;

/** What the session's folder is to git. */
export type FolderKind = 'top-level' | 'linked-worktree' | 'below-top-level' | 'not-a-repository';

/** A git ref as a base: no space or control character, nothing that reads as an option. */
const BASE_REF = /^[^\s\p{Cc}~^:?*[\\-][^\s\p{Cc}~^:?*[\\]{0,254}$/u;

/**
 * Whether `ref` may name a worktree's base: a branch or commit name with no space, control
 * character or revision syntax (`~`, `^`, `:`, `..`, `@{`…), and nothing that reads as an option,
 * so no base reaches git as anything but a name.
 */
export const isSafeBaseRef = (ref: string): boolean =>
  BASE_REF.test(ref) && !ref.includes('..') && !ref.includes('@{');

/** What decides whether a message may start its conversation in a worktree. */
export interface WorkspaceStartFacts {
  /** The host was started with a worktrees folder. */
  readonly offersWorktrees: boolean;
  /** The message is for the session's own thread, not a side chat. */
  readonly ownThread: boolean;
  /** The message's `dispatchMode.workspaceStrategy`, as it came. */
  readonly strategy: unknown;
  readonly hasMessages: boolean;
  readonly hasRuns: boolean;
  /** The thread's worktree now, or null for the session's folder. */
  readonly worktreePath: string | null;
  readonly folder: FolderKind;
}

/**
 * Whether a message that defers its start for a worktree (`defer_start`) may run: only on a host
 * with a worktrees folder, as the first message of the session's own thread, asking for a new
 * worktree from a base or an existing one (`readConversationWorkspaceStart`), in a thread that
 * works in no worktree yet, whose folder is a repository's top folder and not a worktree itself.
 * Anything else is refused, in words: nothing would prepare such a run.
 */
export function decideWorkspaceStart(facts: WorkspaceStartFacts): 'run' | string {
  if (!facts.offersWorktrees) return 'This host makes no worktrees for its conversations.';
  if (!facts.ownThread) return 'A worktree is made for the session’s own thread alone.';
  const start = readConversationWorkspaceStart(facts.strategy);
  if (start === null) {
    return 'A conversation may ask only for a new worktree from a base, or an existing worktree.';
  }
  if (start.type === 'worktree' && !isSafeBaseRef(start.baseRef)) {
    return 'A worktree’s base must be a branch or commit name, with no spaces or revision syntax.';
  }
  if (facts.hasMessages || facts.hasRuns) {
    return 'Only a conversation’s first message may ask for a worktree.';
  }
  if (facts.worktreePath !== null) return 'This conversation already works in a worktree.';
  switch (facts.folder) {
    case 'top-level':
      return 'run';
    case 'linked-worktree':
      return 'The session’s folder is itself a worktree, so it makes no other.';
    case 'below-top-level':
      return 'A worktree is made only for a session in its repository’s top folder.';
    case 'not-a-repository':
      return 'The session’s folder is not a git repository.';
  }
}

export const WORKTREE_HANDOFF_TOOL = 'consola_worktree_handoff';
export const WORKTREE_STATUS_TOOL = 'consola_worktree_status';
export const WORKTREE_LIST_TOOL = 'consola_worktree_list';

/** The most of a continuation message a handoff takes, in characters. */
export const CONTINUATION_MAX_LENGTH = 32_000;
/** How many branches the list answers by default, and at most. */
export const LIST_DEFAULT_LIMIT = 20;
export const LIST_MAX_LIMIT = 100;

export const WORKTREE_TOOLS: readonly ToolListing[] = [
  {
    name: WORKTREE_HANDOFF_TOOL,
    description:
      'Moves this conversation into a new git worktree, on a new branch, so its work stays apart ' +
      'from the checkout it started in. Use this tool whenever the work should happen in a ' +
      'worktree, instead of making one yourself: do not run `git worktree add` or use another ' +
      'worktree tool, because only a worktree made here is one the person sees, follows and can ' +
      'clean up. Call it last in your turn: the move ends this turn. With `continuationPrompt`, ' +
      'the next turn starts in the worktree with that message; without it, the conversation waits ' +
      'for the person there. Submodules are not checked out in it: run `git submodule update ' +
      '--init` there if the work needs them. The branch is named under `consola/`; with no `branch`, it is named ' +
      'from the continuation. It fails if this conversation already works in a worktree, or the ' +
      'branch exists. Check consola_worktree_status first.',
    inputSchema: {
      type: 'object',
      properties: {
        branch: {
          type: 'string',
          description:
            'The new branch, put under `consola/` if it is not (default: named for you).',
        },
        baseRef: {
          type: 'string',
          description: 'The branch or commit to start from (default: the current branch).',
        },
        startFromOrigin: {
          type: 'boolean',
          description: 'Fetch the base from its remote first and start from there (default true).',
        },
        continuationPrompt: {
          type: 'string',
          description: 'The message the next turn starts with, in the worktree.',
        },
      },
      required: [],
    },
    annotations: {
      title: 'Move to a worktree',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: WORKTREE_STATUS_TOOL,
    description:
      'Reports where this conversation works: its folder, whether that is a worktree, its branch, ' +
      'and the project folder it belongs to. It changes nothing.',
    inputSchema: { type: 'object', properties: {}, required: [] },
    annotations: {
      title: 'Worktree status',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: WORKTREE_LIST_TOOL,
    description:
      "Lists the repository's branches, and the worktree each is checked out in, if any. It " +
      'changes nothing.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Only branches whose name holds this text.' },
        limit: {
          type: 'integer',
          description: `How many branches at most (default ${LIST_DEFAULT_LIMIT}).`,
          minimum: 1,
          maximum: LIST_MAX_LIMIT,
        },
      },
      required: [],
    },
    annotations: {
      title: 'List worktrees',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

const WORKTREE_TOOL_NAMES: ReadonlySet<string> = new Set(WORKTREE_TOOLS.map((tool) => tool.name));

/** Whether `name` is one of the worktree tools. */
export const isWorktreeTool = (name: string): boolean => WORKTREE_TOOL_NAMES.has(name);

/** The fields a worktree tool's arguments may hold, each still to be read. */
interface ToolArgFields {
  readonly branch?: unknown;
  readonly baseRef?: unknown;
  readonly startFromOrigin?: unknown;
  readonly continuationPrompt?: unknown;
  readonly query?: unknown;
  readonly limit?: unknown;
}

/** Whether the arguments are an object, whose fields are then read one by one. */
const isArgObject = (value: unknown): value is ToolArgFields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What a handoff asked for, read from its arguments. */
export type HandoffArgs = {
  readonly ok: true;
  readonly branch?: string;
  readonly baseRef?: string;
  readonly startFromOrigin?: boolean;
  readonly continuationPrompt?: string;
};

/** A handoff's arguments, or why they cannot be read, in words. */
export function readHandoffArgs(
  args: unknown,
): HandoffArgs | { readonly ok: false; readonly error: string } {
  if (args === undefined || args === null) return { ok: true };
  if (!isArgObject(args)) return { ok: false, error: `${WORKTREE_HANDOFF_TOOL} takes an object.` };
  const { branch, baseRef, startFromOrigin, continuationPrompt } = args;
  if (branch !== undefined && (typeof branch !== 'string' || branch.length > 200)) {
    return { ok: false, error: '`branch` must be a branch name, as text.' };
  }
  if (baseRef !== undefined && (typeof baseRef !== 'string' || !isSafeBaseRef(baseRef))) {
    return { ok: false, error: '`baseRef` must be a branch or commit name, with no spaces.' };
  }
  if (startFromOrigin !== undefined && typeof startFromOrigin !== 'boolean') {
    return { ok: false, error: '`startFromOrigin` must be true or false.' };
  }
  if (
    continuationPrompt !== undefined &&
    (typeof continuationPrompt !== 'string' ||
      continuationPrompt.trim() === '' ||
      continuationPrompt.length > CONTINUATION_MAX_LENGTH)
  ) {
    return {
      ok: false,
      error: `\`continuationPrompt\` must be a message of at most ${CONTINUATION_MAX_LENGTH} characters.`,
    };
  }
  const read: Types.Mutable<HandoffArgs> = { ok: true };
  if (typeof branch === 'string' && branch.trim() !== '') read.branch = consolaBranch(branch);
  if (typeof baseRef === 'string') read.baseRef = baseRef;
  if (typeof startFromOrigin === 'boolean') read.startFromOrigin = startFromOrigin;
  if (typeof continuationPrompt === 'string') read.continuationPrompt = continuationPrompt;
  return read;
}

/** A list's arguments, or why they cannot be read, in words. */
export function readListArgs(
  args: unknown,
):
  | { readonly ok: true; readonly query?: string; readonly limit: number }
  | { readonly ok: false; readonly error: string } {
  const fields: ToolArgFields = isArgObject(args) ? args : {};
  const { query, limit = LIST_DEFAULT_LIMIT } = fields;
  if (query !== undefined && (typeof query !== 'string' || query.length > 256)) {
    return { ok: false, error: '`query` must be text of at most 256 characters.' };
  }
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > LIST_MAX_LIMIT
  ) {
    return { ok: false, error: `\`limit\` must be a whole number from 1 to ${LIST_MAX_LIMIT}.` };
  }
  const trimmed = typeof query === 'string' ? query.trim() : '';
  return trimmed === '' ? { ok: true, limit } : { ok: true, query: trimmed, limit };
}

/** What of a thread decides when a handoff may move it (`handoffSettled`). */
export interface HandoffWatch {
  readonly runs: ReadonlyArray<{ readonly status: string }>;
  readonly turnItems: ReadonlyArray<{
    readonly id: string;
    readonly type: string;
    readonly status: string;
    readonly toolName?: string | null;
  }>;
}

/** A run that owns the thread's turn now (the orchestration's `isActiveRun`). */
const ACTIVE_RUN: ReadonlySet<string> = new Set(['preparing', 'starting', 'running', 'waiting']);
/** A tool call still under way. */
const UNDER_WAY: ReadonlySet<string> = new Set(['idle', 'pending', 'running', 'waiting']);

/** Whether a turn item is a call of the handoff tool, however a harness names it. */
const isHandoffCall = (item: HandoffWatch['turnItems'][number]): boolean =>
  item.type === 'dynamic_tool' &&
  typeof item.toolName === 'string' &&
  item.toolName.endsWith(WORKTREE_HANDOFF_TOOL);

/** The handoff calls the thread holds that have finished: taken as the handoff answers. */
export function handoffItemIds(thread: HandoffWatch): ReadonlySet<string> {
  return new Set(
    thread.turnItems
      .filter((item) => isHandoffCall(item) && !UNDER_WAY.has(item.status))
      .map((item) => item.id),
  );
}

/**
 * Whether a handoff that answered may move its conversation now: once no turn runs, or once a
 * call of the handoff tool that had not finished as it answered (`before`) has finished. The move
 * ends the turn it detaches from, so made while its own call is still under way it would leave the
 * call stopped; made after, the call reads as done.
 */
export function handoffSettled(thread: HandoffWatch, before: ReadonlySet<string>): boolean {
  if (!thread.runs.some((run) => ACTIVE_RUN.has(run.status))) return true;
  return thread.turnItems.some(
    (item) => isHandoffCall(item) && !UNDER_WAY.has(item.status) && !before.has(item.id),
  );
}

/** How long a handoff waits for its own call to finish before it moves the conversation anyway. */
export const HANDOFF_SETTLE_TIMEOUT = Duration.seconds(15);

/** A handoff's answer: where the conversation moved, and what happens next. */
export function handoffAnswer(moved: {
  readonly worktreePath: string;
  readonly branch: string;
  /** A continuation message starts the next turn there. */
  readonly continues: boolean;
}): ToolAnswer {
  return {
    isError: false,
    text:
      `This conversation moves to the worktree ${moved.worktreePath}, on branch ${moved.branch}, ` +
      'as this call returns, which ends this turn. ' +
      (moved.continues
        ? 'The next turn starts there with the continuation message.'
        : 'The conversation waits for the person there.'),
    structured: { ...moved },
  };
}

/** Where the conversation works, as `consola_worktree_status` answers it. */
export function statusAnswer(facts: {
  readonly projectRoot: string;
  readonly worktreePath: string | null;
  readonly branch: string | null;
}): ToolAnswer {
  const folder = facts.worktreePath ?? facts.projectRoot;
  const inWorktree = facts.worktreePath !== null;
  return {
    isError: false,
    text: inWorktree
      ? `This conversation works in the worktree ${folder}${facts.branch === null ? '' : `, on branch ${facts.branch}`}, of the project at ${facts.projectRoot}.`
      : `This conversation works in the project's own folder, ${folder}${facts.branch === null ? '' : `, on branch ${facts.branch}`}. It has no worktree yet.`,
    structured: { folder, inWorktree, branch: facts.branch, projectRoot: facts.projectRoot },
  };
}

/** One branch as the list names it. */
export type ListedRef = {
  readonly name: string;
  readonly current: boolean;
  readonly worktreePath: string | null;
};

/** The repository's branches and where each is checked out, as `consola_worktree_list` answers. */
export function listAnswer(listed: {
  readonly refs: readonly ListedRef[];
  readonly totalCount: number;
}): ToolAnswer {
  const lines = listed.refs.map(
    (ref) =>
      `${ref.current ? '* ' : '  '}${ref.name}: ${ref.worktreePath === null ? 'not checked out' : ref.worktreePath}`,
  );
  const more =
    listed.totalCount > listed.refs.length
      ? [`(${listed.totalCount - listed.refs.length} more not listed)`]
      : [];
  return {
    isError: false,
    text:
      listed.refs.length === 0
        ? 'No branches matched.'
        : ['Branches, and where each is checked out:', ...lines, ...more].join('\n'),
    structured: { refs: listed.refs.map((ref) => ({ ...ref })), totalCount: listed.totalCount },
  };
}
