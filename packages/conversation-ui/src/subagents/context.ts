import type { OrchestrationV2Subagent, ThreadId } from '@consola/conversation';
import { createContext, useContext } from 'react';

import type { ModelPickerProvider } from '../modelPicker/models.ts';

/** What the timeline hands every subagent's row. */
export interface SubagentsContextValue {
  /** The thread's own records of its subagents, by their ids: newer than their items. */
  readonly records: ReadonlyMap<string, OrchestrationV2Subagent>;
  /** A host runs the thread. */
  readonly live: boolean;
  /** Opens a subagent's thread. Without it a row opens its task and answer in place. */
  readonly openThread: ((threadId: ThreadId) => void) | undefined;
  /** The host's providers, which name a subagent's model in its hover card. */
  readonly providers: readonly ModelPickerProvider[];
  /** The subagent the person has just come back from, until its row has shown where it is. */
  readonly returning: ThreadId | null;
  /** The row of `returning` has the keyboard. */
  readonly arrived: () => void;
}

const nothing = () => {};

/** A row drawn outside a timeline: nothing runs it, and it opens in place. */
const ALONE: SubagentsContextValue = {
  records: new Map(),
  live: false,
  openThread: undefined,
  providers: [],
  returning: null,
  arrived: nothing,
};

export const SubagentsContext = createContext<SubagentsContextValue>(ALONE);

export const useSubagents = (): SubagentsContextValue => useContext(SubagentsContext);
