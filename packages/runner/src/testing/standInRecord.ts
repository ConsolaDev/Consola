/**
 * The record the stand-in host (`standInHost.ts`) prints with `--record`, for the tests that
 * check what the runner copies out of it: `bin.test.ts`, and `@consola/cloud-session-e2e`, which
 * reads the sealed record back from the cloud app, then through `@consola/conversation-client`
 * as a page reads it. Its events are opaque to the runner and the cell, as a real host's stored
 * events are; they are written as the wire's JSON writes a thread's stored events
 * (`@consola/conversation`'s `encodeConversationRecordEvent`: `{ sequence, commandId, event }`),
 * so a client that does open them reads a short thread. The runner imports no conversation
 * package, so they are spelled out here.
 */

/** When the stand-in's session started, as its record's head says. */
export const STAND_IN_RECORD_STARTED_AT = '2026-11-29T09:00:00.000Z';

/** The thread's title as its creation names it, and after it is renamed. */
export const STAND_IN_RECORD_TITLES = ['Sprocket catalog', 'Sprocket catalog routes'] as const;

/** What the thread's one notice says. */
export const STAND_IN_RECORD_NOTICE = 'There are three routes: /, /items and /cart.';

const at = (minute: number) => `2026-11-29T09:0${minute}:00.000Z`;

/** The thread as its events carry it (t3's thread shell), titled `title` at `minute`. */
const threadShell = (threadId: string, title: string, minute: number) => ({
  createdBy: 'user',
  creationSource: 'web',
  id: threadId,
  projectId: 'project-catalog-portal',
  title,
  providerInstanceId: 'claude',
  modelSelection: { instanceId: 'claude', model: 'claude-sonnet-4-5' },
  runtimeMode: 'full-access',
  interactionMode: 'default',
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  createdAt: at(0),
  updatedAt: at(minute),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

/**
 * The stored events the stand-in prints as the record of `threadId`'s thread, in order: its
 * creation, a notice, and its renaming. The sequences skip, as a host's store numbers every
 * thread's events together.
 */
export const standInRecordEvents = (threadId: string): readonly unknown[] => [
  {
    sequence: 2,
    commandId: 'command:thread-create',
    event: {
      id: 'event-2',
      type: 'thread.created',
      threadId,
      occurredAt: at(0),
      payload: threadShell(threadId, STAND_IN_RECORD_TITLES[0], 0),
    },
  },
  {
    sequence: 5,
    commandId: null,
    event: {
      id: 'event-5',
      type: 'turn-item.updated',
      threadId,
      occurredAt: at(2),
      payload: {
        id: 'item-notice',
        type: 'system_notice',
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: 'completed',
        title: null,
        startedAt: null,
        completedAt: null,
        updatedAt: at(2),
        message: STAND_IN_RECORD_NOTICE,
      },
    },
  },
  {
    sequence: 6,
    commandId: 'command:thread-rename',
    event: {
      id: 'event-6',
      type: 'thread.metadata-updated',
      threadId,
      occurredAt: at(3),
      payload: threadShell(threadId, STAND_IN_RECORD_TITLES[1], 3),
    },
  },
];
