/**
 * What a timeline hands its subagents' rows, and the way back from one: it opens where it was left,
 * finds the row the person comes back to, and lets that row show itself.
 */
import type { OrchestrationV2ThreadProjection, ThreadId } from '@consola/conversation';
import type { Virtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';

import type { ModelPickerProvider } from '../modelPicker/models.ts';
import type { TimelineEntry } from '../timeline/entries.ts';
import type { SubagentsContextValue } from './context.ts';
import { keepPlace, placeOf } from './places.ts';
import type { TimelinePlace } from './places.ts';

export interface SubagentsOfProps {
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly live: boolean;
  readonly onOpenSubagent: ((threadId: ThreadId) => void) | undefined;
  readonly providers: readonly ModelPickerProvider[] | undefined;
  readonly returnToSubagent: ThreadId | undefined;
  readonly onReturned: (() => void) | undefined;
}

interface OpensAt extends TimelinePlace {
  readonly returns: boolean;
}

interface SubagentsOf {
  readonly context: SubagentsContextValue;
  /** Where the timeline opens: where it was left when the person returns, else at its end. */
  readonly opensAt: OpensAt;
}

const NO_SUBAGENTS: OrchestrationV2ThreadProjection['subagents'] = [];
const NO_PROVIDERS: readonly ModelPickerProvider[] = [];
const NO_PLACE: TimelinePlace = { top: 0, sizes: [] };

/** What the rows are handed. */
export function useSubagentsOf({
  projection,
  live,
  onOpenSubagent,
  providers = NO_PROVIDERS,
  returnToSubagent,
  onReturned,
}: SubagentsOfProps): SubagentsOf {
  const subagents = projection?.subagents ?? NO_SUBAGENTS;
  const records = useMemo(
    () => new Map(subagents.map((each) => [String(each.id), each] as const)),
    [subagents],
  );
  // Read once: the place is where the timeline was left, not where it has been since.
  const [opensAt] = useState((): OpensAt => {
    if (returnToSubagent === undefined) return { ...NO_PLACE, returns: false };
    return { ...(placeOf(projection?.thread.id) ?? NO_PLACE), returns: true };
  });
  const [arrivedAt, setArrivedAt] = useState<ThreadId | null>(null);
  const returning =
    returnToSubagent === undefined || returnToSubagent === arrivedAt ? null : returnToSubagent;
  const told = useRef(onReturned);
  useLayoutEffect(() => {
    told.current = onReturned;
  });
  const arrived = useCallback(() => {
    setArrivedAt(returnToSubagent ?? null);
    told.current?.();
  }, [returnToSubagent]);
  const context = useMemo(
    () => ({ records, live, openThread: onOpenSubagent, providers, returning, arrived }),
    [records, live, onOpenSubagent, providers, returning, arrived],
  );
  return { context, opensAt };
}

export interface ReturnPlaceProps {
  readonly threadId: string | undefined;
  readonly entries: readonly TimelineEntry[];
  readonly context: SubagentsContextValue;
  readonly virtualizer: Virtualizer<HTMLElement, Element>;
  readonly scroller: RefObject<HTMLElement | null>;
  /** Stops the list following its end. */
  readonly hold: () => void;
}

/** Keeps where the timeline is for the way back to it, and finds the row to come back to. */
export function useReturnPlace({
  threadId,
  entries,
  context,
  virtualizer,
  scroller,
  hold,
}: ReturnPlaceProps): void {
  const { returning, records, arrived } = context;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null || threadId === undefined) return;
    return () => {
      keepPlace(threadId, { top: element.scrollTop, sizes: virtualizer.takeSnapshot() });
    };
  }, [threadId, scroller, virtualizer]);

  const at = useMemo(() => {
    if (returning === null) return -1;
    return entries.findIndex(
      (entry) =>
        entry.kind === 'work' &&
        entry.steps.some(
          ({ item }) =>
            item.type === 'subagent' &&
            (records.get(item.subagentId)?.childThreadId ?? item.childThreadId) === returning,
        ),
    );
  }, [returning, entries, records]);

  // A row that is drawn takes it from here (`useReturned`). One the list has not drawn is brought
  // into sight first; one that is not in the list (its turn folded meanwhile) is not waited for.
  useEffect(() => {
    if (returning === null || threadId === undefined) return;
    if (at === -1) {
      scroller.current?.focus({ preventScroll: true });
      arrived();
      return;
    }
    if (virtualizer.getVirtualItems().some((item) => item.index === at)) return;
    hold();
    virtualizer.scrollToIndex(at, { align: 'center' });
  }, [returning, threadId, at, arrived, hold, virtualizer, scroller]);
}
