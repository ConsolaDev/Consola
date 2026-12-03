/**
 * Where a conversation's position rail puts its marks: one for each message that opened a turn (or
 * steered one), by the timeline entry that draws it, with what its preview says. Pure.
 */
import { hostPresentation } from '../items/hostMessages.ts';
import type { HostMessagePresenter } from '../items/hostMessages.ts';
import type { ItemOf } from '../items/messages.tsx';
import type { TimelineRow } from './rows.ts';

export interface PositionMark {
  readonly key: string;
  /** The entry that draws the message: what the timeline scrolls to. */
  readonly entryIndex: number;
  readonly message: ItemOf<'user_message'>;
  /** The turn's latest answer, if it has one. */
  readonly answer: ItemOf<'assistant_message'> | undefined;
  /** How many items the turn holds after the message. */
  readonly size: number;
  readonly running: boolean;
}

/** The rail's bars: each stands for the marks from `first` to `last`. */
export interface PositionBar {
  readonly first: number;
  readonly last: number;
  /** 0 to 1: how much the turn holds, on a scale that flattens as it grows. */
  readonly weight: number;
  readonly running: boolean;
}

/** The least between two bars' middles, in pixels: nearer, they read as one. */
const MIN_BAR_SPACING = 9;
/** A turn of this many items draws a bar at its longest. */
const FULL_TURN = 40;
const PREVIEW_CHARACTERS = 240;

/**
 * One entry of the list as it is drawn (`TimelineEntry`): an item of its own under its row's key,
 * or (with no `item`) several in one.
 */
export interface DrawnEntry {
  readonly key: string;
  readonly kind: string;
  readonly item?: TimelineRow['item'] | undefined;
  /** Set on the steps an agent is on. */
  readonly live?: object | null | undefined;
}

/**
 * The marks of what the list draws. `rows` is everything that was said and done, so a turn's size
 * and its answer do not depend on what is folded or hidden; `entries` says where each message is
 * drawn, and which turn runs: the last while the list says how long it works, and any with a step
 * or a subagent under way.
 */
export function positionMarks(
  rows: readonly TimelineRow[],
  entries: readonly DrawnEntry[],
): readonly PositionMark[] {
  const entryOf = new Map<string, number>();
  const running = new Set<string>();
  let turn: string | undefined;
  let working = false;
  for (const [index, entry] of entries.entries()) {
    if (entry.item?.type === 'user_message') {
      turn = entry.key;
      entryOf.set(turn, index);
    } else if (entry.kind === 'working') {
      working = true;
    } else if (turn !== undefined && (entry.live ?? null) !== null) {
      running.add(turn);
    }
  }
  // A turn under way is the last one: its latest message is where the agent is.
  if (working && turn !== undefined) running.add(turn);
  const marks: Array<{ -readonly [K in keyof PositionMark]: PositionMark[K] }> = [];
  for (const { key, item } of rows) {
    const entryIndex = entryOf.get(key);
    if (item.type === 'user_message' && entryIndex !== undefined) {
      marks.push({
        key,
        entryIndex,
        message: item,
        answer: undefined,
        size: 0,
        running: running.has(key),
      });
      continue;
    }
    const mark = marks.at(-1);
    if (mark === undefined) continue;
    mark.size += 1;
    if (item.type === 'assistant_message' && item.text.trim() !== '') mark.answer = item;
  }
  return marks;
}

/** How far down the rail a place of `count` stands, from 0 to 1. */
export const placeOf = (index: number, count: number): number =>
  count <= 1 ? 0 : index / (count - 1);

/** The bars that fit a rail `height` pixels tall: past that, neighbouring messages share one. */
export function positionBars(
  marks: readonly PositionMark[],
  height: number,
): readonly PositionBar[] {
  const capacity = height <= 0 ? marks.length : Math.floor(height / MIN_BAR_SPACING) + 1;
  const count = Math.min(marks.length, Math.max(2, capacity));
  const shared: Array<{ first: number; last: number; size: number; running: boolean }> = [];
  for (const [index, mark] of marks.entries()) {
    const at = Math.round(placeOf(index, marks.length) * (count - 1));
    const bar = shared[at];
    if (bar === undefined) {
      shared[at] = { first: index, last: index, size: mark.size, running: mark.running };
      continue;
    }
    bar.last = index;
    bar.size = Math.max(bar.size, mark.size);
    bar.running ||= mark.running;
  }
  return shared.map(({ first, last, size, running }) => ({
    first,
    last,
    running,
    weight: Math.min(1, Math.log2(1 + size) / Math.log2(1 + FULL_TURN)),
  }));
}

/** An entry of the list as the virtualizer laid it out. */
interface LaidRow {
  readonly index: number;
  readonly start: number;
  readonly end: number;
}

/**
 * Where the view (`viewTop` to `viewBottom`) stands among the marks: the first and last whose turns it
 * shows, and the one Previous and Next go from (the first message in view, else the turn being
 * read). The room a jump leaves above its message (`inset`) does not count as in view.
 */
export function positionInView(
  marks: readonly PositionMark[],
  laid: readonly LaidRow[],
  viewTop: number,
  viewBottom: number,
  inset: number,
): { readonly from: number; readonly to: number; readonly current: number } {
  const seen = laid.filter((row) => row.start < viewBottom && row.end > viewTop + inset);
  const start = seen.at(0)?.index ?? 0;
  const end = seen.at(-1)?.index ?? 0;
  let from = 0;
  let to = 0;
  let preceding = 0;
  let current: number | undefined;
  for (const [index, mark] of marks.entries()) {
    if (mark.entryIndex <= start) from = index;
    if (mark.entryIndex <= end) to = index;
    if (mark.entryIndex < start) preceding = index;
    else if (mark.entryIndex <= end) current ??= index;
  }
  return { from, to, current: current ?? preceding };
}

/** Markdown as one line of plain words, for a preview: it is drawn as text, never as markup. */
export function plainLine(text: string): string {
  return text
    .slice(0, PREVIEW_CHARACTERS * 4)
    .replaceAll(/```[^\n]*|[`*]+|^\s*(?:#{1,6}|>|[-+]|\d+\.)\s+/gmu, '')
    .replaceAll(/!?\[([^\]\n]*)\]\([^)\n]*\)/gu, '$1')
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .slice(0, PREVIEW_CHARACTERS);
}

/** What a mark's message is called: the person's words, or who sent it where it is not theirs. */
export function markTitle(
  { message }: PositionMark,
  firstMessageId: string | undefined,
  presenter: HostMessagePresenter | undefined,
): string {
  const app = message.context?.app;
  if (app !== undefined) return `Sent by the ${app.server} app`;
  const host = hostPresentation(message, firstMessageId, presenter);
  if (host !== undefined) return plainLine(host.lead ?? '') || host.sender;
  if (message.workflowScript === true) return 'A workflow’s script';
  const words = plainLine(message.text);
  if (words !== '') return words;
  return message.attachments.length > 0 ? 'Attachments' : 'A message';
}
