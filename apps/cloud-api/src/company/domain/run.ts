import { CONTROLS, cutTo } from './oneLine.js';

/**
 * A workspace's runs, held in Consola, for the web's Runs pages. Every run is an **agent run**: a
 * request handed to an agent of a factory's team (by default its orchestrator), whose
 * conversation is the cloud session the app started for it (`agentRunRecord`). A pull request's
 * event, a mention of or direct message to the factory's Slack bot, or a person's New session in
 * the web app starts one.
 *
 * The app records each run itself, as its session starts and again after every change to the
 * session (`keepingRunsInStep`), and a record is stored only once `checkRun` finds nothing wrong
 * with it, so every run the app answers keeps these rules. Who sees a run follows its factory
 * (`factoriesSeenBy`): owners and admins every run, a member the runs of the factories of the
 * teams they are in; a private run only its starter (`mayViewRun`).
 *
 * Each run is in a **phase**, the app's grouping of its status, which the list filters and
 * counts by (`phaseOf`).
 */

export const PHASES = ['active', 'needs-you', 'completed', 'failed', 'stopped'] as const;
export type Phase = (typeof PHASES)[number];

/**
 * Where a run stands (`standingOf`): queued while its session starts, running, waiting for a
 * person's answer, completed, failed, or cancelled (its session stopped before the agent said it
 * was done).
 */
export const RUN_STATUSES = [
  'queued',
  'running',
  'waiting',
  'completed',
  'failed',
  'cancelled',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/**
 * How a run was started: on an event (a pull request's, a Slack message), or by a person's act in
 * the web app (`manual`).
 */
export const RUN_TRIGGERS = ['event', 'manual'] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

/**
 * The trigger detail of a request a person made in Consola's web app, by starting a session with a
 * factory: its run is private (`isPrivateRun`).
 */
export const WEB_TRIGGER_DETAIL = 'web';

/**
 * Whether a run is private: a request a person made from the web app (`WEB_TRIGGER_DETAIL`), which
 * only the person who started it sees, as only they see its session. Nobody else lists, counts or
 * opens it, owners and admins included (`mayViewRun`).
 */
export const isPrivateRun = (run: { readonly triggerDetail: string | null }): boolean =>
  run.triggerDetail === WEB_TRIGGER_DETAIL;

/**
 * Whether `viewerId` may see a run, beyond seeing its factory: any run but a private one, and a
 * private one only when they started it. The run store reads the same rule in SQL.
 */
export const mayViewRun = (
  run: { readonly triggerDetail: string | null; readonly startedBy: string | null },
  viewerId: string,
): boolean => !isPrivateRun(run) || run.startedBy === viewerId;

/** What a run's item is: a pull request, or the Slack message a request came from. */
export const ITEM_KINDS = ['pr', 'slack'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/**
 * The item a run is about: the pull request an automation ran on, or the Slack message a request
 * came from (its permalink and first line). A request from the web app is about none.
 */
export type RunItem = {
  /** Its page: an https address, never another scheme. */
  readonly url: string;
  /** Author-controlled: shown as text, never as markup. */
  readonly title: string;
  readonly kind: ItemKind | null;
  readonly repo: string | null;
  readonly number: number | null;
};

/** The longest a run's request may be, in bytes of UTF-8. */
export const REQUEST_TEXT_MAX_BYTES = 64 * 1024;

/** The longest a run's title may be, in characters. */
export const TITLE_MAX = 120;

/** The longest name of an agent a run names, in characters. */
export const AGENT_NAME_MAX = 128;

/**
 * A run as the app records it: everything it keeps of it. Its id is its session's, and a record
 * of an id the workspace already holds replaces it (`RunStore.record`).
 */
export type RunWrite = {
  readonly id: string;
  /** The factory it belongs to, and the version of it whose files it started from. */
  readonly factoryId: string;
  readonly factoryVersion: number;
  /** The agent of the factory's team that takes its first turn, by name: by default the orchestrator. */
  readonly agent: string;
  readonly status: RunStatus;
  readonly trigger: RunTrigger;
  /** What started it: the event (`pull_request`), Slack's way (`slack_mention`…), or `web`. */
  readonly triggerDetail: string | null;
  /** The id of the person who started it, for a run a person started. */
  readonly startedBy: string | null;
  readonly item: RunItem | null;
  /**
   * The title the app gives a run that neither its item nor its request can name: a request a
   * person made from the web app, whose request is the prompt Consola composed, and which has no
   * item, is called by the first line of the person's message. Absent for any other run, whose
   * title is `titleOf`'s.
   */
  readonly title?: string;
  /** Which runner ran it: `cloud` for now. */
  readonly runner: string;
  /** What the agent that takes its first turn was sent. */
  readonly request: { readonly text: string };
  /** The cloud session holding its conversation, by its id. */
  readonly conversation: string;
  /** One human sentence once it ends. */
  readonly summary: string | null;
  readonly error: string | null;
  /** The CLI's estimate, in dollars. Null while none was reported. */
  readonly costUsd: number | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /** When it last changed: an older record never replaces a newer one. */
  readonly updatedAt: string;
};

/** A record `checkRun` found nothing wrong with, with what the app derives from it. */
export type CheckedRun = RunWrite & {
  readonly title: string;
  readonly phase: Phase;
};

/** A run as the list shows it, and as a run's page heads it. */
export type RunSummary = {
  readonly id: string;
  readonly title: string;
  readonly status: RunStatus;
  readonly phase: Phase;
  readonly factory: { readonly id: string; readonly name: string; readonly version: number };
  /** The factory's team now. */
  readonly teamId: string;
  readonly trigger: RunTrigger;
  readonly triggerDetail: string | null;
  readonly startedBy: string | null;
  readonly item: RunItem | null;
  readonly runner: string;
  readonly summary: string | null;
  readonly error: string | null;
  readonly costUsd: number | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly updatedAt: string;
};

/** How many runs are in each phase. */
export type PhaseCounts = Readonly<Record<Phase, number>>;

export const NO_RUNS: PhaseCounts = {
  active: 0,
  'needs-you': 0,
  completed: 0,
  failed: 0,
  stopped: 0,
};

/** A run's phase, by its status: what the list files it under. */
export function phaseOf(status: RunStatus): Phase {
  switch (status) {
    case 'queued':
    case 'running':
      return 'active';
    case 'waiting':
      return 'needs-you';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'stopped';
  }
}

/**
 * `text` on one line (no title shows a control character), its spaces collapsed, at most
 * `TITLE_MAX` characters, an ellipsis ending one that was cut.
 */
function titleText(text: string): string {
  return cutTo(text.replaceAll(CONTROLS, ' ').replaceAll(/\s+/g, ' ').trim(), TITLE_MAX);
}

/** A time in whole seconds since the epoch as an ISO 8601 time, as a run records its times. */
export const isoOfSeconds = (seconds: number): string => new Date(seconds * 1000).toISOString();

/**
 * What the list calls a run: its item's title, else its request's first line that holds anything.
 */
export function titleOf(run: Pick<RunWrite, 'item' | 'request'>): string {
  const itemTitle = run.item ? titleText(run.item.title) : '';
  if (itemTitle !== '') return itemTitle;
  const line = run.request.text.split(/\r\n|\r|\n/).find((l) => titleText(l) !== '');
  return line === undefined ? 'Request' : titleText(line);
}

/** A run's id, its session's: letters, digits and `.`, `_`, `:` or `-`, at most 128 characters. */
export const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** An ISO 8601 time with its offset, to the millisecond at most, as the app stores it. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

const isTime = (value: string): boolean => ISO_TIME.test(value) && !Number.isNaN(Date.parse(value));

/** A UTF-16 surrogate with no partner, which no UTF-8 text can hold. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const utf8 = new TextEncoder();

/** Every string anywhere in `value`, its keys included, with where it is. */
function stringsIn(
  value: unknown,
  at: string,
  found: Array<[string, string]>,
): Array<[string, string]> {
  if (typeof value === 'string') found.push([at, value]);
  else if (Array.isArray(value)) {
    value.forEach((entry, i) => stringsIn(entry, `${at}[${i}]`, found));
  } else if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      found.push([at, key]);
      stringsIn(entry, `${at}.${key}`, found);
    }
  }
  return found;
}

const isCount = (n: number) => Number.isSafeInteger(n) && n >= 0;
const isMoney = (n: number) => Number.isFinite(n) && n >= 0;

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Why a record is refused: each problem, naming the field it is in. */
export type RunProblem = { readonly field: string; readonly message: string };

/**
 * Whether a record may be stored, and if so what the app derives from it: its title and its
 * phase. Every problem is named at once. A record is checked as factory files are, so the app
 * holds no run its pages could not show: no status or trigger it does not know, an agent named on
 * one line, a conversation that names a session, an item only at an https address, a request of
 * at most `REQUEST_TEXT_MAX_BYTES`, times it can store, and no string a database text cannot hold
 * (a NUL, a lone surrogate).
 */
export function checkRun(
  run: RunWrite,
): { ok: true; run: CheckedRun } | { ok: false; problems: RunProblem[] } {
  const problems: RunProblem[] = [];
  const refuse = (field: string, message: string) => problems.push({ field, message });

  if (!RUN_ID_PATTERN.test(run.id)) {
    refuse('id', 'A run id is 1 to 128 letters, digits, ., _, : or -.');
  }
  if (run.factoryId === '') refuse('factoryId', 'A run names its factory.');
  if (!Number.isSafeInteger(run.factoryVersion) || run.factoryVersion < 1) {
    refuse('factoryVersion', "A factory's versions are numbered from 1.");
  }
  if (
    run.agent.trim() === '' ||
    run.agent.replaceAll(CONTROLS, '') !== run.agent ||
    [...run.agent].length > AGENT_NAME_MAX
  ) {
    refuse(
      'agent',
      `A run names its first agent on one line, in at most ${AGENT_NAME_MAX} characters.`,
    );
  }
  if (!(RUN_STATUSES as readonly string[]).includes(run.status)) {
    refuse('status', `\`${run.status}\` is no run status.`);
  }
  if (!(RUN_TRIGGERS as readonly string[]).includes(run.trigger)) {
    refuse('trigger', `\`${run.trigger}\` is no trigger.`);
  }

  if (run.item !== null) {
    if (!isHttps(run.item.url)) refuse('item.url', "An item's address is https.");
    if (run.item.kind !== null && !(ITEM_KINDS as readonly string[]).includes(run.item.kind)) {
      refuse('item.kind', `\`${run.item.kind}\` is no item kind.`);
    }
    if (run.item.number !== null && (!isCount(run.item.number) || run.item.number < 1)) {
      refuse('item.number', "An item's number is a whole number from 1.");
    }
  }

  if (!RUN_ID_PATTERN.test(run.conversation)) {
    refuse('conversation', 'That is no cloud session id.');
  }
  if (utf8.encode(run.request.text).length > REQUEST_TEXT_MAX_BYTES) {
    refuse('request.text', `A request's text is at most ${REQUEST_TEXT_MAX_BYTES / 1024} KB.`);
  }

  if (run.costUsd !== null && !isMoney(run.costUsd)) {
    refuse('costUsd', 'A cost is a number from 0.');
  }
  if (!isTime(run.createdAt)) refuse('createdAt', 'That is no ISO 8601 time.');
  if (!isTime(run.updatedAt)) refuse('updatedAt', 'That is no ISO 8601 time.');
  for (const [field, time] of [
    ['startedAt', run.startedAt],
    ['finishedAt', run.finishedAt],
  ] as const) {
    if (time !== null && !isTime(time)) refuse(field, 'That is no ISO 8601 time.');
  }

  for (const [at, text] of stringsIn(run, 'run', [])) {
    if (text.includes('\u0000')) refuse(at.slice(4), 'Text holds no NUL character.');
    else if (LONE_SURROGATE.test(text)) refuse(at.slice(4), 'Text holds no lone surrogate.');
  }

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    run: {
      ...run,
      title:
        run.title !== undefined && titleText(run.title) !== ''
          ? titleText(run.title)
          : titleOf(run),
      phase: phaseOf(run.status),
    },
  };
}

/** Where a page of the list ends: the last run's creation time and id. */
export type RunCursor = { readonly createdAt: string; readonly id: string };

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** The cursor as the list hands it out: base64url of `[createdAt, id]`, both ASCII. */
export function encodeCursor(cursor: RunCursor): string {
  return btoa(JSON.stringify([cursor.createdAt, cursor.id]))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

/** A cursor `encodeCursor` made, or null for anything else. */
export function decodeCursor(text: string): RunCursor | null {
  if (text.length > 512 || !BASE64URL.test(text)) return null;
  let value: unknown;
  try {
    value = JSON.parse(atob(text.replaceAll('-', '+').replaceAll('_', '/')));
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [createdAt, id] = value as unknown[];
  if (typeof createdAt !== 'string' || typeof id !== 'string') return null;
  if (!isTime(createdAt) || !RUN_ID_PATTERN.test(id)) return null;
  return { createdAt, id };
}
