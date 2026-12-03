/**
 * Which lines a group draws, closed and open, in which order. Pure: what it drew before goes in, so
 * that what the person opened, and all that stands above it, stays where it is.
 *
 * - **Closed**: the heading of its finished steps, when there are two or more; the rows the person
 *   has open; the latest thought while the agent is there; and every step that runs or waits. With
 *   fewer finished steps, its rows alone.
 * - **Open**: the heading, then every row. So opening only inserts rows under the heading.
 * - **Rows are in the order of their steps**, and one the person opened keeps its place: while it is
 *   open, no line above it comes, goes or folds. A heading that is needed then stands under it.
 * - **The finished rows under a heading stand in a box**, which scrolls when it is open. What runs,
 *   waits or is thought stands outside it, and so does what was open there before.
 */
import type { WorkEntry } from '../timeline/entries.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { stepDoing } from './present.ts';

/** The line that sums up the finished steps. */
export const HEADING = 'heading';
/** The line that stands for the steps that run beyond the latest few. */
export const MORE = 'more';
/** The line that says the agent thinks, where the next step will stand. */
export const THINKING_LINE = 'thinking';

/** How many steps that run have a row of their own in a closed group. */
const RUNNING_DRAWN = 4;

/** What a group is drawn from. */
export interface GroupNow {
  readonly entry: WorkEntry;
  /** The person opened its heading. */
  readonly groupOpen: boolean;
  /** The person opened the line of the other steps that run. */
  readonly moreOpen: boolean;
  /** Whether the person opened a row. */
  readonly isOpen: (key: string) => boolean;
  /** The row the keyboard is on. */
  readonly focused: string | null;
}

/** What was drawn of a group. */
export interface DrawnGroup extends Omit<GroupNow, 'isOpen'> {
  /** The rows that were open. */
  readonly openRows: ReadonlySet<string>;
  /** Its lines, from the top: a step by its key, or one of the lines above. */
  readonly rows: readonly string[];
  /** The finished steps its heading sums up: those that stand under it. The same list while it is. */
  readonly headed: readonly WorkStep[];
  /**
   * The steps under the heading that stand outside its box. A row never goes from one to the other
   * while it is open or under the keyboard, so it stays the same element.
   */
  readonly out: ReadonlySet<string>;
}

const isThought = ({ item }: WorkStep): boolean => item.type === 'reasoning';

/** Whether a step is what the agent is at: it runs, waits, or is the latest thought. */
const isLive = (step: WorkStep, { live }: WorkEntry): boolean =>
  live !== null && (stepDoing(step, live) !== null || live.thought === step);

/** The steps that run beyond the latest few, which one line stands for while the group is closed. */
export function othersRunning({ live, steps }: WorkEntry): readonly WorkStep[] {
  return steps.filter((step) => stepDoing(step, live) === 'running').slice(0, -RUNNING_DRAWN);
}

/** The lines of `steps`, under those that are kept (`headed`: a heading is among them). */
function linesOf(
  steps: readonly WorkStep[],
  headed: boolean,
  moreDrawn: boolean,
  now: GroupNow,
): readonly string[] {
  const { entry, groupOpen } = now;
  const others = new Set(groupOpen ? [] : othersRunning(entry));
  const finished = steps.filter((step) => !isLive(step, entry));
  const folds = headed || finished.length >= 2;
  const lines: string[] = folds && !headed ? [HEADING] : [];
  let more = moreDrawn;
  for (const step of steps) {
    const { key } = step;
    const held = now.isOpen(key) || key === now.focused;
    if (others.has(step)) {
      if (!more) lines.push(MORE);
      more = true;
      if (!now.moreOpen && !held) continue;
    }
    if (groupOpen || !folds || held || isLive(step, entry)) lines.push(key);
  }
  return lines;
}

/** The lines that stay as they were drawn, whatever comes after them. */
function keptLines(before: DrawnGroup, now: GroupNow): readonly string[] {
  // The heading stays under what it stands under.
  if (before.groupOpen !== now.groupOpen) {
    return before.rows.slice(0, before.rows.indexOf(HEADING) + 1);
  }
  const last = before.rows.findLastIndex((row) => now.isOpen(row) || row === now.focused);
  return before.rows.slice(0, last + 1);
}

/** Whether nothing a press did since moves a line: it opened rows, or closed one that stays. */
function pressKeepsLines(before: DrawnGroup, now: GroupNow): boolean {
  if (
    before.entry !== now.entry ||
    before.groupOpen !== now.groupOpen ||
    before.moreOpen !== now.moreOpen
  ) {
    return false;
  }
  if (now.groupOpen) return true;
  // One whose step is over folds as it closes.
  return now.entry.steps.every(
    (step) => !before.openRows.has(step.key) || now.isOpen(step.key) || isLive(step, now.entry),
  );
}

function rowsOf(before: DrawnGroup | undefined, now: GroupNow): readonly string[] {
  if (before !== undefined && pressKeepsLines(before, now)) return before.rows;
  const { steps, live } = now.entry;
  const at = new Map(steps.map(({ key }, index) => [key, index] as const));
  const lines = (before === undefined ? [] : keptLines(before, now)).filter(
    (row) => at.has(row) || row === HEADING || row === MORE,
  );
  // A setting may hide the steps a heading summed up.
  const above = new Set(lines.slice(0, lines.indexOf(HEADING)));
  const summed = steps.filter((step) => !above.has(step.key) && !isLive(step, now.entry)).length;
  const kept = summed >= 2 ? lines : lines.filter((row) => row !== HEADING);
  // In the order of the steps, what comes after the last line that stays.
  const from = kept.reduce((last, row) => Math.max(last, at.get(row) ?? -1), -1) + 1;
  return [
    ...kept,
    ...linesOf(steps.slice(from), kept.includes(HEADING), kept.includes(MORE), now),
    ...(live?.doing === 'thinking' ? [THINKING_LINE] : []),
  ];
}

/** The finished steps that stand under the heading of `rows`. */
function headedBy(rows: readonly string[], entry: WorkEntry): readonly WorkStep[] {
  const at = rows.indexOf(HEADING);
  if (at === -1) return [];
  const above = new Set(rows.slice(0, at));
  return entry.steps.filter((step) => !above.has(step.key) && !isLive(step, entry));
}

const sameSteps = (one: readonly WorkStep[], other: readonly WorkStep[]): boolean =>
  one.length === other.length && one.every((step, index) => step === other[index]);

/** The steps outside the box. */
function outOf(before: DrawnGroup | undefined, now: GroupNow): ReadonlySet<string> {
  const { entry } = now;
  const held = ({ key }: WorkStep) => now.isOpen(key) || key === now.focused;
  // A press moves nothing. As steps come and end, nothing above a row that is held does.
  const last = before?.entry === entry ? entry.steps.length - 1 : entry.steps.findLastIndex(held);
  return new Set(
    entry.steps.flatMap((step, index) =>
      isLive(step, entry) || (index <= last && before?.out.has(step.key)) ? [step.key] : [],
    ),
  );
}

/** A line of a group, or the box of finished rows that stand together. */
export type GroupPart =
  | { readonly kind: 'line'; readonly line: string }
  | { readonly kind: 'step'; readonly step: WorkStep }
  /** The key is the same, closed and open, while what stands before it is. */
  | { readonly kind: 'box'; readonly key: string; readonly steps: readonly WorkStep[] };

/** The parts of a group, from the top. */
export function partsOf({ entry, rows, out }: DrawnGroup): readonly GroupPart[] {
  const byKey = new Map(entry.steps.map((step) => [step.key, step] as const));
  // The step outside the box that stands before each, drawn or not.
  const after = new Map<string, string>();
  let before = HEADING;
  for (const { key } of entry.steps) {
    after.set(key, before);
    if (out.has(key)) before = key;
  }
  const parts: GroupPart[] = [];
  const boxes = new Map<string, WorkStep[]>();
  let headed = false;
  for (const row of rows) {
    const step = byKey.get(row);
    if (step === undefined) {
      headed ||= row === HEADING;
      parts.push({ kind: 'line', line: row });
    } else if (!headed || out.has(row)) {
      parts.push({ kind: 'step', step });
    } else {
      const key = `box:${after.get(row)}`;
      const box = boxes.get(key);
      if (box === undefined) {
        const steps = [step];
        boxes.set(key, steps);
        parts.push({ kind: 'box', key, steps });
      } else {
        box.push(step);
      }
    }
  }
  return parts;
}

/** What a group draws now, after what it drew before. */
export function drawGroup(before: DrawnGroup | undefined, at: GroupNow): DrawnGroup {
  // A row the person just closed is not kept for the keyboard that closed it.
  const closed = at.focused !== null && before?.openRows.has(at.focused) && !at.isOpen(at.focused);
  const now = closed === true ? { ...at, focused: null } : at;
  const { entry, groupOpen, moreOpen, focused } = now;
  const openRows = new Set(entry.steps.flatMap(({ key }) => (now.isOpen(key) ? [key] : [])));
  const rows = rowsOf(before, now);
  const out = outOf(before, now);
  const under = headedBy(rows, entry);
  const headed = before !== undefined && sameSteps(before.headed, under) ? before.headed : under;
  return { entry, groupOpen, moreOpen, focused, openRows, rows, headed, out };
}

/** The last step, where no row says it: the one the agent thinks after. */
export function unseenLast({ entry, rows }: DrawnGroup): WorkStep | null {
  const last = entry.steps.at(-1);
  return last === undefined || isThought(last) || rows.includes(last.key) ? null : last;
}
