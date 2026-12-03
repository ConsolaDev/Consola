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
import { useEffect, useMemo, useState } from 'react';

import { useConversationView } from '../context.ts';
import type { ConversationItemSource } from '../items/itemSource.ts';
import type { StepImage } from '../timeline/entries.ts';
import type { WorkStep } from '../timeline/nodes.ts';

/** Where the reading of an item stands. */
export type DetailState =
  /** All there is to show is there. */
  | { readonly state: 'ready' }
  | { readonly state: 'loading' }
  /** It still runs: it is read once it ends. */
  | { readonly state: 'running' }
  /** The thread has it no more. */
  | { readonly state: 'gone' }
  /** The app reads nothing: it was not kept with the conversation. */
  | { readonly state: 'not-kept' }
  | { readonly state: 'failed'; readonly reason: string };

export interface ItemDetail {
  /** The item as far as it was read. */
  readonly item: OrchestrationV2TurnItem;
  readonly reading: DetailState;
}

const READY: DetailState = { state: 'ready' };
const LOADING: DetailState = { state: 'loading' };
const RUNNING: DetailState = { state: 'running' };
const GONE: DetailState = { state: 'gone' };
const NOT_KEPT: DetailState = { state: 'not-kept' };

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
  const [answer, setAnswer] = useState<{
    readonly revision: string;
    readonly item: OrchestrationV2TurnItem | null;
    readonly reason?: string;
  } | null>(null);
  const read = wanted && needed && !running && itemSource !== undefined;
  const before = read ? kept(keptItems, itemSource).get(item) : undefined;
  const { threadId, itemId } = source;

  useEffect(() => {
    if (!read || before !== undefined) return;
    let closed = false;
    itemSource.item({ threadId, itemId }).then(
      (whole) => {
        // An item of another kind is not this one; nothing it holds is drawn.
        const same = whole?.type === item.type ? whole : null;
        if (same !== null) kept(keptItems, itemSource).set(item, same);
        if (!closed) setAnswer({ revision, item: same });
      },
      (error: unknown) => {
        if (!closed) {
          setAnswer({
            revision,
            item: null,
            reason: errorDisplayMessage(error) ?? 'no reason was given.',
          });
        }
      },
    );
    return () => {
      closed = true;
    };
  }, [read, before, itemSource, threadId, itemId, item, revision]);

  if (!needed) return { item, reading: READY };
  if (running) return { item, reading: RUNNING };
  if (itemSource === undefined) return { item, reading: NOT_KEPT };
  if (before !== undefined) return { item: before, reading: READY };
  if (answer === null || answer.revision !== revision) return { item, reading: LOADING };
  if (answer.item !== null) return { item: answer.item, reading: READY };
  return {
    item,
    reading: answer.reason === undefined ? GONE : { state: 'failed', reason: answer.reason },
  };
}

export interface CommandOutput {
  readonly text: string;
  /** Earlier lines were left out. */
  readonly truncated: boolean;
  readonly reading: DetailState;
}

const keptOutputs = new WeakMap<
  ConversationItemSource,
  WeakMap<OrchestrationV2TurnItem, CommandOutputView>
>();

/** A command's output while its row is open: followed as it comes, else read once it has ended. */
export function useCommandOutput(step: WorkStep): CommandOutput {
  const { itemSource } = useConversationView();
  const follow = itemSource?.commandOutput;
  const { item, source } = step;
  const { threadId, itemId } = source;
  const here = turnItemOutputText(item);
  const follows = follow !== undefined && here === null;
  const [view, setView] = useState<CommandOutputView | null>(() =>
    itemSource === undefined ? null : (kept(keptOutputs, itemSource).get(item) ?? null),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const status = turnItemDetailRevision(item);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a command that ended is asked again, for its final output
  useEffect(() => {
    if (!follows || follow === undefined || itemSource === undefined) return;
    setProblem(null);
    return follow({ threadId, itemId }, (update) => {
      if ('error' in update) {
        setProblem(update.error);
        return;
      }
      kept(keptOutputs, itemSource).set(item, update.view);
      setProblem(null);
      setView(update.view);
    });
  }, [follows, follow, itemSource, threadId, itemId, status]);

  const detail = useItemDetail(step, !follows);
  const final = useMemo(() => {
    const text = turnItemOutputText(detail.item);
    return text === null ? null : normalizeTerminalOutput(text);
  }, [detail.item]);

  if (follows) {
    if (view === null) {
      const reading: DetailState =
        problem === null ? LOADING : { state: 'failed', reason: problem };
      return { text: '', truncated: false, reading };
    }
    const { text, truncated } = view.output;
    return {
      text,
      truncated,
      reading:
        problem !== null && text === ''
          ? { state: 'failed', reason: problem }
          : view.running
            ? RUNNING
            : READY,
    };
  }
  return { text: final?.text ?? '', truncated: final?.truncated === true, reading: detail.reading };
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const IMAGES_KEPT = 24;
const keptImages = new WeakMap<ConversationItemSource, Map<string, Promise<Blob | null>>>();

function imageOf(itemSource: ConversationItemSource, image: StepImage): Promise<Blob | null> {
  const images = keptImages.get(itemSource) ?? new Map<string, Promise<Blob | null>>();
  keptImages.set(itemSource, images);
  const asked = images.get(image.key);
  if (asked !== undefined) return asked;
  const answer = (itemSource.image?.(image.source, image.image) ?? Promise.resolve(undefined)).then(
    (blob) => (blob !== undefined && blob.size > 0 && IMAGE_TYPES.has(blob.type) ? blob : null),
    () => null,
  );
  images.set(image.key, answer);
  // An image that did not load may load the next time it is drawn.
  void answer.then((blob) => {
    if (blob === null) images.delete(image.key);
  });
  for (const oldest of images.keys()) {
    if (images.size <= IMAGES_KEPT) break;
    images.delete(oldest);
  }
  return answer;
}

/** Each image's bytes: undefined while it loads, null when it cannot be drawn. */
export function useStepImages(
  images: readonly StepImage[],
): ReadonlyMap<string, Blob | null | undefined> {
  const { itemSource } = useConversationView();
  const [loaded, setLoaded] = useState<ReadonlyMap<string, Blob | null>>(new Map());
  // Asked again only when the images themselves change, not each time the list is made.
  const wanted = images.map(({ key, pending }) => `${key}${pending ? '…' : ''}`).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `wanted` says which images these are
  useEffect(() => {
    if (itemSource?.image === undefined) return;
    let closed = false;
    for (const image of images) {
      if (image.pending) continue;
      void imageOf(itemSource, image).then((blob) => {
        if (closed) return;
        setLoaded((before) => new Map(before).set(image.key, blob));
      });
    }
    return () => {
      closed = true;
    };
  }, [itemSource, wanted]);
  const drawn = itemSource?.image !== undefined;
  return new Map(
    images.map(({ key, pending }) => [key, drawn ? (pending ? undefined : loaded.get(key)) : null]),
  );
}
