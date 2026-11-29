import { conversationRecordEnd, RECORD_REFUSAL_REASON_MAX } from '@consola/runner-protocol';
import type {
  ConversationRecordAppDocument,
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

/**
 * An MCP app document a sealed record keeps beside it: its entry, as the record names it, and its
 * bytes, checked against the entry's length and hash before they were kept.
 */
export type KeptAppDocument = ConversationRecordAppDocument & { readonly content: Uint8Array };

/**
 * The bytes of one distinct MCP app document a sealed record keeps, by their hash: kept once for
 * the record, however many of its entries name them (t3 saves a fresh document on every call of
 * an app's tool, so an app called often has many entries of the same bytes).
 */
export type KeptAppDocumentContent = { readonly sha256: string; readonly content: Uint8Array };

/** What sealing a copy made: the record, or why its parts could not be put together. */
export type SealedOutcome =
  | {
      readonly kind: 'record';
      readonly record: ConversationRecordJson;
      /** The app documents the record leaves out, by their place among its documents. */
      readonly droppedAppDocuments: readonly DroppedAppDocument[];
      /**
       * The bytes of the documents the record keeps (`record.appDocuments`), once for each hash
       * they name, kept beside it: every entry the record keeps has its bytes here.
       */
      readonly documentContents: readonly KeptAppDocumentContent[];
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
 * What the app holds of a sealed record beside the record itself, which is read apart, as the
 * text its sealer wrote, and never parsed (it can be 32 MiB): who sealed it, why the app refused
 * it if it did, the app documents it leaves out, and how many numbered messages its copy holds,
 * which a sealed copy never changes.
 */
export type SealedRecordFacts = {
  readonly sealedBy: RecordSealer;
  readonly refusal: string | null;
  readonly droppedAppDocuments: DroppedAppDocument[];
  readonly held: number;
};

/**
 * A session's record, as the app holds it:
 *
 * - `none`: the app holds no part of one: nothing was copied yet, or nothing ever will be (a
 *   runner that copies none, or one that never says `hello` again);
 * - `copying`: its runner is copying it out, and it is not sealed yet. It stays so until the
 *   runner seals it, or until a `hello` of that runner finds no runner will;
 * - `sealed`: the record's facts (`SealedRecordFacts`); the record's own `cutOff` says whether
 *   it is whole;
 * - `unreadable`: sealed, but its parts could not be put together into a record.
 *
 * `sealed` and `unreadable` never change.
 */
export type SessionRecord =
  | { readonly state: 'none' }
  | { readonly state: 'copying' }
  | ({ readonly state: 'sealed' } & SealedRecordFacts)
  | { readonly state: 'unreadable'; readonly reason: string };

/**
 * The shape of a sealed record's answer. Move it whenever what the route answers for one
 * changes, so a page holding an older answer never takes it for the newer (`sealedRecordTag`).
 */
export const SEALED_RECORD_ANSWER_VERSION = 1;

/**
 * The tag of a sealed record's answer, which a page holding that answer names to be told it is
 * unchanged: the answer's shape and the messages the copy holds, since a sealed copy never
 * changes. Never what the record holds.
 */
export function sealedRecordTag(facts: Pick<SealedRecordFacts, 'held'>): string {
  return `record-${SEALED_RECORD_ANSWER_VERSION}-${facts.held}`;
}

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
