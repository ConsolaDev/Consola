/**
 * What main reads of a conversation it follows on the machine host (42.38, CON-206), and the
 * shape of the follower that reads it.
 *
 * The follower (`follower/conversationFollower.ts`) runs `@consola/conversation-client` headless
 * in main, over a port main relays to the session's socket, as a window's client does. Main's own
 * code is CommonJS, which cannot read the client's TypeScript source, so the follower is bundled
 * on its own (`scripts/bundle-follower.mjs`) and loaded at run time (`loadFollowerModule`); this
 * file is the contract between the two, and imports nothing.
 */

/** Where a conversation's turn stands, from the thread's own state. */
export type ConversationStatus = 'working' | 'needs-attention' | 'ready';

/** A run that ended, by its id and when (epoch ms): a stop the thread recorded. */
export interface ConversationStop {
  readonly runId: string;
  readonly at: number;
}

/**
 * What main derives a conversation's attention, usage limit and name from. Equal facts are never
 * reported twice.
 */
export interface ConversationFacts {
  /**
   * A turn under way is `working`, and so is one whose run ended while the agent's background
   * subagent (or work it awaits) runs on; one waiting on the person (an approval or a question
   * the person answers) is `needs-attention`, whatever else runs; otherwise `ready`.
   */
  readonly status: ConversationStatus;
  /**
   * When the newest question the conversation waits on was asked (epoch ms), while it is
   * `needs-attention`; else null. The thread keeps a question open across restarts, so a reading
   * that opens on one says how old it is.
   */
  readonly askedAt: number | null;
  /** The latest run failed on a usage limit, and nothing has run since. */
  readonly limitStop: ConversationStop | null;
  /** The latest run failed on anything else. */
  readonly failure: ConversationStop | null;
  /** The text of the thread's first message, once the thread holds it. */
  readonly firstMessage: string | null;
  /** The title the host generated for the thread, once it has (never its seed or a rename). */
  readonly generatedTitle: string | null;
  /**
   * When the person last acted in it (epoch ms): a message they sent from the composer, or a
   * request they answered. A later time is the person's own act.
   */
  readonly lastPersonActAt: number | null;
  /** Whether the thread has had a turn at all. */
  readonly hasRuns: boolean;
  /**
   * The worktree the session's thread works in (`thread.worktreePath`), or null for the session's
   * own folder. A side chat never moves it: it is the session's thread's alone.
   */
  readonly worktreePath: string | null;
  /** The branch the thread names (`thread.branch`), or null. */
  readonly branch: string | null;
}

export interface FollowConversationOptions {
  /** The session's id on the host, which is its thread's id too. */
  readonly hostSessionId: string;
  /**
   * A port joined to the session's socket, one per attempt (Node's `MessagePort`). Rejects, in
   * words, when the session cannot be reached now; the follower tries again with backoff. A port
   * that comes after `signal` aborted is the caller's to close.
   */
  readonly openPort: (signal: AbortSignal) => Promise<unknown>;
  /** Hears each change of the facts. */
  readonly onFacts: (facts: ConversationFacts) => void;
  readonly log?: (line: string) => void;
}

export interface ConversationFollower {
  /**
   * Sends the conversation a message on behalf of someone other than the person (a conductor's
   * prompt): queued behind a running turn, never steering it and never answering a question it
   * asks, and never counted as the person's act (`creationSource: 'mcp'`). Rejects, in words,
   * when it could not be sent.
   */
  send(text: string): Promise<void>;
  /**
   * Carries on the run that stopped on a usage limit, once the limit has reset, as the person
   * asked from the conversation's usage-limit strip ("Resume at reset"): t3's Continue, a
   * `message.dispatch` with `manualContinuationOfRunId` started at once, which the orchestrator
   * takes only while that run is still the thread's latest and no approval or question waits, so
   * it never answers one. It is the person's own act, chosen earlier (`creationSource: 'web'`),
   * and its ids are made of the run's, so a resume sent twice runs once. Rejects, in words, when
   * it was not taken.
   */
  resumeAfterLimit(runId: string): Promise<void>;
  /** Stops following: the client stops, and its port closes. The conversation runs on. */
  close(): void;
}

/** What the bundled follower exports. */
export interface ConversationFollowerModule {
  followConversation(options: FollowConversationOptions): ConversationFollower;
}

/** The bundle's file name, beside main's compiled `machineHost/` (`scripts/bundle-follower.mjs`). */
export const FOLLOWER_BUNDLE = 'conversation-follower.cjs';
