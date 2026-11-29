import { conversationRecordEnd, RECORD_REFUSAL_REASON_MAX } from '@consola/runner-protocol';
import type {
  ConversationRecordCopy,
  ConversationRecordEnd,
  ConversationRecordJson,
  DroppedAppDocument,
  RefusedRecordCutOff,
} from '@consola/runner-protocol';

/**
 * An ended session's record, as the app keeps it. A cloud session's conversation lives in its
 * sandbox, which stops after ten idle minutes; its runner copies the record out as it goes, in
 * numbered batches and a seal (`packages/runner-protocol/AGENTS.md`, "Copying a record out"), and
 * the app keeps them, puts the record together once it is sealed, and serves it to whoever sees
 * the session. The record is opaque here: the app reads its frame with the protocol alone, and
 * never opens an event, so a new kind of item needs no deploy of the app.
 */

/**
 * Who sealed a record: its `runner`, with its `record.seal`, or `consola` itself, for a copy it
 * refused (`refusal` says why) or one no runner will seal (its runner restarted, or gave it up).
 */
export const RECORD_SEALERS = ['runner', 'consola'] as const;
export type RecordSealer = (typeof RECORD_SEALERS)[number];

/** What the app holds of a session's record, which is what judging its next message needs. */
export type HeldCopy = {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly copy: ConversationRecordCopy;
};

/** What sealing a copy made: the record, or why its parts could not be put together. */
export type SealedOutcome =
  | {
      readonly kind: 'record';
      readonly record: ConversationRecordJson;
      /** The app documents the record leaves out, by their place among its documents. */
      readonly droppedAppDocuments: readonly DroppedAppDocument[];
    }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** How a copy was sealed, kept with the seal. */
export type RecordSealing = {
  readonly sealedBy: RecordSealer;
  /** Why the app refused the copy, which sealed it; null when it refused nothing. */
  readonly refusal: string | null;
  readonly outcome: SealedOutcome;
};

/**
 * A session's record, as a page reads it:
 *
 * - `none`: the app holds no part of one (nothing copied yet, or nothing ever will be);
 * - `copying`: its runner is copying it out, and it is not sealed yet;
 * - `sealed`: the whole record, as its sealer wrote it, with who sealed it, why the app refused
 *   it if it did, and the app documents it leaves out. The record's own `cutOff` says whether it
 *   is whole;
 * - `unreadable`: sealed, but its parts could not be put together into a record.
 */
export type SessionRecord =
  | { readonly state: 'none' }
  | { readonly state: 'copying' }
  | {
      readonly state: 'sealed';
      readonly sealedBy: RecordSealer;
      readonly refusal: string | null;
      /** The record's JSON as its sealer wrote it (`ConversationRecordJson`), read back unopened. */
      readonly record: Record<string, unknown>;
      readonly droppedAppDocuments: DroppedAppDocument[];
    }
  | { readonly state: 'unreadable'; readonly reason: string };

/**
 * The end the app writes for a record it seals itself (`conversationRecordEnd`): when the session
 * ended, or now for one that has not (a copy refused while it runs), and why it is cut off.
 * Times are whole seconds since the epoch.
 */
export function consolaEnd(
  sessionEndedAt: number | null,
  nowSeconds: number,
  cutOff: RefusedRecordCutOff,
): ConversationRecordEnd {
  const endedAt = new Date((sessionEndedAt ?? nowSeconds) * 1000).toISOString();
  return conversationRecordEnd({ endedAt, cutOff });
}

/** A refusal's reason as `record.refused` may carry it: at most `RECORD_REFUSAL_REASON_MAX`. */
export function refusalReason(reason: string): string {
  if (reason.length <= RECORD_REFUSAL_REASON_MAX) return reason;
  return `${reason.slice(0, RECORD_REFUSAL_REASON_MAX - 1)}…`;
}
