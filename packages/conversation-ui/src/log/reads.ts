/**
 * What an opened row reads through the app (`items/itemSource.ts`): an item whole, a command's
 * output as it comes, an image's bytes. Nothing is read for a closed row, and an answer that comes
 * after its row closed is dropped. What was read is kept in the page's memory for the same item, so
 * a row that scrolls out and back, or opens again, shows it at once.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { isOrchestrationV2WorkActive } from '@consola/conversation';
import { errorDisplayMessage } from '@consola/conversation-client/errors';
import type { CommandOutputView } from '@consola/conversation-client/state/command-output';
import { normalizeTerminalOutput } from '@consola/conversation-client/shared/terminal-output';
import {
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
  turnItemOutputText,
} from '@consola/conversation-client/work-log/item-detail';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { useConversationView } from '../context.ts';
import type { ConversationItemSource } from '../items/itemSource.ts';
import type { StepImage } from '../timeline/entries.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { ImageStore } from './imageStore.ts';
import type { ImageState } from './imageStore.ts';

/** Where the reading of an item stands. */
export type DetailState =
  /** All there is to show is there. */
  | { readonly state: 'ready' }
  | { readonly state: 'loading' }
  /** It still runs: it is read once it ends, or `followed` as it comes. */
  | { readonly state: 'running'; readonly followed?: true }
  /** The thread has it no more. */
  | { readonly state: 'gone' }
  /** The app reads nothing: it was not kept with the conversation. */
  | { readonly state: 'not-kept' }
  /** It could not be read, for `reason`; `retry` reads it once more. */
  | { readonly state: 'failed'; readonly reason: string; readonly retry: () => void };

export interface ItemDetail {
  /** The item as far as it was read. */
  readonly item: OrchestrationV2TurnItem;
  readonly reading: DetailState;
}

const READY: DetailState = { state: 'ready' };
const LOADING: DetailState = { state: 'loading' };
const RUNNING: DetailState = { state: 'running' };
const FOLLOWED: DetailState = { state: 'running', followed: true };
const GONE: DetailState = { state: 'gone' };
const NOT_KEPT: DetailState = { state: 'not-kept' };

const reasonOf = (error: unknown): string => errorDisplayMessage(error) ?? 'no reason was given.';

const keptItems = new WeakMap<
  ConversationItemSource,
  WeakMap<OrchestrationV2TurnItem, OrchestrationV2TurnItem>
>();

function kept<A extends object>(
  store: WeakMap<ConversationItemSource, WeakMap<OrchestrationV2TurnItem, A>>,
  source: ConversationItemSource,
): WeakMap<OrchestrationV2TurnItem, A> {
  const own = store.get(source) ?? new WeakMap<OrchestrationV2TurnItem, A>();
  store.set(source, own);
  return own;
}

/** Whether the thread's projection left out what a row shows of `item`. */
function leftOut(item: OrchestrationV2TurnItem): boolean {
  if (item.type === 'file_change') {
    return item.diffStr === undefined && item.oldStr === undefined && item.newStr === undefined;
  }
  return turnItemNeedsDetailFetch(item);
}

/** A step's item, read whole while its row is open, unless it is told not to. */
export function useItemDetail(step: WorkStep, wanted = true): ItemDetail {
  const { item, source } = step;
  const { itemSource } = useConversationView();
  const needed = leftOut(item);
  const running = isOrchestrationV2WorkActive(item.status);
  const revision = turnItemDetailRevision(item);
  const [tries, setTries] = useState(0);
  const retry = useCallback(() => setTries((before) => before + 1), []);
  const [answer, setAnswer] = useState<{
    /** What it answers: which state of the item, and which try at reading it. */
    readonly asked: string;
    readonly item: OrchestrationV2TurnItem | null;
    readonly reason?: string;
  } | null>(null);
  const read = wanted && needed && !running && itemSource !== undefined;
  const before = read ? kept(keptItems, itemSource).get(item) : undefined;
  const asked = `${revision}#${tries}`;
  const { threadId, itemId } = source;

  useEffect(() => {
    if (!read || before !== undefined) return;
    let closed = false;
    itemSource.item({ threadId, itemId }).then(
      (whole) => {
        // An item of another kind is not this one; nothing it holds is drawn.
        const same = whole?.type === item.type ? whole : null;
        if (same !== null) kept(keptItems, itemSource).set(item, same);
        if (!closed) setAnswer({ asked, item: same });
      },
      (error: unknown) => {
        if (!closed) setAnswer({ asked, item: null, reason: reasonOf(error) });
      },
    );
    return () => {
      closed = true;
    };
  }, [read, before, itemSource, threadId, itemId, item, asked]);

  if (!needed) return { item, reading: READY };
  if (running) return { item, reading: RUNNING };
  if (itemSource === undefined) return { item, reading: NOT_KEPT };
  if (before !== undefined) return { item: before, reading: READY };
  if (answer === null || answer.asked !== asked) return { item, reading: LOADING };
  if (answer.item !== null) return { item: answer.item, reading: READY };
  return {
    item,
    reading: answer.reason === undefined ? GONE : { state: 'failed', reason: answer.reason, retry },
  };
}

export interface CommandOutput {
  readonly text: string;
  /** Earlier lines were left out. */
  readonly truncated: boolean;
  readonly reading: DetailState;
}

/** The outputs of one conversation's commands, as far as they were followed: the oldest first. */
const keptOutputs = new WeakMap<ConversationItemSource, Map<string, CommandOutputView>>();
const OUTPUTS_KEPT = 100;

function outputsOf(source: ConversationItemSource): Map<string, CommandOutputView> {
  const own = keptOutputs.get(source) ?? new Map<string, CommandOutputView>();
  keptOutputs.set(source, own);
  return own;
}

function keepOutput(source: ConversationItemSource, key: string, view: CommandOutputView): void {
  const own = outputsOf(source);
  own.delete(key);
  own.set(key, view);
  for (const oldest of own.keys()) {
    if (own.size <= OUTPUTS_KEPT) break;
    own.delete(oldest);
  }
}

/**
 * A command's output while its row is open: followed as it comes, else read once it has ended. One
 * that was followed to its end is not asked for again.
 */
export function useCommandOutput(step: WorkStep): CommandOutput {
  const { itemSource } = useConversationView();
  const follow = itemSource?.commandOutput;
  const { item, source } = step;
  const { threadId, itemId } = source;
  const key = `${threadId}/${itemId}`;
  const here = turnItemOutputText(item);
  const before = itemSource === undefined ? undefined : outputsOf(itemSource).get(key);
  const follows = follow !== undefined && here === null;
  const ended = before?.running === false;
  const [tries, setTries] = useState(0);
  const retry = useCallback(() => setTries((count) => count + 1), []);
  const [view, setView] = useState<CommandOutputView | null>(before ?? null);
  const [problem, setProblem] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another try follows it again
  useEffect(() => {
    if (!follows || follow === undefined || itemSource === undefined || ended) return;
    setProblem(null);
    return follow({ threadId, itemId }, (update) => {
      if ('error' in update) {
        setProblem(update.error);
        return;
      }
      keepOutput(itemSource, key, update.view);
      setProblem(null);
      setView(update.view);
    });
  }, [follows, follow, itemSource, threadId, itemId, key, ended, tries]);

  const detail = useItemDetail(step, !follows);
  const final = useMemo(() => {
    const text = turnItemOutputText(detail.item);
    return text === null ? null : normalizeTerminalOutput(text);
  }, [detail.item]);

  if (!follows) {
    return {
      text: final?.text ?? '',
      truncated: final?.truncated === true,
      reading: detail.reading,
    };
  }
  const { text, truncated } = view?.output ?? { text: '', truncated: false };
  const reading: DetailState =
    problem !== null
      ? { state: 'failed', reason: problem, retry }
      : view === null
        ? LOADING
        : !view.running
          ? READY
          : isOrchestrationV2WorkActive(item.status)
            ? FOLLOWED
            : // It ended, and its last words are still to come; or its call did, and the command it
              // left running goes on, quiet or not, under the call's own result.
              text === ''
              ? LOADING
              : READY;
  return { text, truncated, reading };
}

const imageStores = new WeakMap<ConversationItemSource, ImageStore>();

function imagesOf(source: ConversationItemSource): ImageStore {
  const own = imageStores.get(source);
  if (own !== undefined) return own;
  const store = new ImageStore(
    async (image) => source.image?.(image.source, image.image) ?? undefined,
  );
  imageStores.set(source, store);
  return store;
}

const NO_STORE = new ImageStore(async () => undefined);

export interface StepImagesRead {
  /** Where each image stands; none for one the app cannot read. */
  readonly stateOf: (image: StepImage) => ImageState;
  readonly retry: (image: StepImage) => void;
}

/** The images of some steps, each asked for once while they are drawn. */
export function useStepImages(images: readonly StepImage[]): StepImagesRead {
  const { itemSource } = useConversationView();
  const readable = itemSource?.image !== undefined;
  const store = itemSource === undefined || !readable ? NO_STORE : imagesOf(itemSource);
  useSyncExternalStore(store.subscribe, () => store.version);
  /** The images this row holds, each with the way to let it go. */
  const held = useRef(new Map<string, () => void>());

  // biome-ignore lint/correctness/useExhaustiveDependencies: what one store holds is let go as another takes its place
  useEffect(() => {
    const holding = held.current;
    return () => {
      for (const release of holding.values()) release();
      holding.clear();
    };
  }, [store]);

  useEffect(() => {
    if (!readable) return;
    const holding = held.current;
    const wanted = new Set<string>();
    for (const image of images) {
      if (image.pending) continue;
      wanted.add(image.key);
      if (!holding.has(image.key)) holding.set(image.key, store.hold(image));
    }
    for (const [key, release] of holding) {
      if (wanted.has(key)) continue;
      release();
      holding.delete(key);
    }
  }, [store, readable, images]);

  return {
    stateOf: (image) =>
      readable ? (store.stateOf(image.key) ?? { state: 'loading' }) : { state: 'none' },
    retry: (image) => store.retry(image),
  };
}
