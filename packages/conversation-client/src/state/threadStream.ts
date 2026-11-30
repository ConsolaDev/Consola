import type { OrchestrationV2ThreadHistoryPage } from '@consola/conversation';
import type { ThreadStreamState } from '@consola/conversation/orchestrationV2Projection';

import {
  mergeOlderHistoryIntoProjection,
  mergeOlderSubagentsIntoProjection,
} from './threadHistoryMerge.ts';

/**
 * The stream's fold (`applyThreadStreamItem`) is the wire's, `@consola/conversation`'s, beside the
 * projection reducer it runs: the host's tests fold a stream with the same one.
 */
export {
  applyThreadStreamItem,
  initialThreadStreamState,
  type ThreadStreamState,
} from '@consola/conversation/orchestrationV2Projection';

/** Merges a page of older turns, fetched from `cursor`, in front, as in the owner's view. */
export function applyThreadHistoryPage(
  state: ThreadStreamState,
  cursor: string,
  page: OrchestrationV2ThreadHistoryPage,
): ThreadStreamState {
  // A snapshot since the request replaced the thread and its cursor.
  if (state.historyCursor !== cursor) return state;
  return prependThreadHistory(state, page, page.hasMoreHistory ? page.nextCursor : null);
}

/** Adds older timeline rows and their subagent records, with the cursor that follows them. */
export function prependThreadHistory(
  state: ThreadStreamState,
  history: Pick<OrchestrationV2ThreadHistoryPage, 'items' | 'subagents'>,
  nextCursor: string | null,
): ThreadStreamState {
  if (state.projection === null) return state;
  return {
    ...state,
    projection: mergeOlderSubagentsIntoProjection(
      mergeOlderHistoryIntoProjection(state.projection, history.items),
      history.subagents,
    ),
    historyCursor: nextCursor,
  };
}
