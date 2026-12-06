import {
  APP_DOCUMENT_GRANT_MAX_LIFETIME_SECONDS,
  appDocumentGrantClaims,
  appDocumentUrl,
  EMPTY_CONVERSATION_RECORD_COPY,
  EMPTY_RECORD_COPY_POINT,
  gatherAppDocumentTexts,
  judgeConversationRecordMessage,
  keepAppDocuments,
  pointAfter,
  sealConversationRecordParts,
} from '@consola/runner-protocol';
import type {
  ConversationRecordCopy,
  ConversationRecordEnd,
  RecordAck,
  RecordBatch,
  RecordRefusal,
  RecordResend,
  RecordSeal,
  RunnerHello,
} from '@consola/runner-protocol';
import type { Caller } from '../domain/caller.js';
import { belongsToRunner } from '../domain/cloudSession.js';
import type { CloudSession } from '../domain/cloudSession.js';
import { consolaEnd, refusalReason, sealedRecordTag } from '../domain/sessionRecord.js';
import type {
  HeldCopy,
  RecordSealer,
  SealedOutcome,
  SealedRecordFacts,
  SessionRecord,
} from '../domain/sessionRecord.js';
import type {
  AppDocumentAddressPorts,
  RecordCopyPorts,
  RunnerIdentity,
  SessionRecordPorts,
} from './ports.js';

/** How many of the documents a seal left out its report names; it counts the rest. */
const DROPPED_NAMED_MAX = 10;

/** What the app answers a record's numbered message with. */
export type RecordAnswer = RecordAck | RecordResend | RecordRefusal;

/** Why the app refuses a record's message for a session that is not the runner's own. */
export const NOT_THE_RUNNERS_SESSION = "`sessionId` is not a session of this runner's";

/**
 * Who writes a session's record: the sessions it may write (`holds`), and the number of the lease
 * it writes under, which each write checks in its own transaction, or null for none (the runner's
 * socket, whose runner serves one workspace and holds no lease).
 */
export type RecordWriter = {
  holds: (session: CloudSession) => boolean;
  lease: number | null;
};

/** The runner socket's writer: its runner's own sessions, in its workspace, with no lease. */
export const socketWriter = (runner: RunnerIdentity): RecordWriter => ({
  holds: (session) => belongsToRunner(session, runner),
  lease: null,
});

const refusalOf = (message: RecordBatch | RecordSeal, reason: string): RecordRefusal => ({
  type: 'record.refused',
  sessionId: message.sessionId,
  sequence: message.sequence,
  reason: refusalReason(reason),
});

/**
 * Puts together the record `held` holds and seals the copy as `to`, with `end`, in one write that
 * drops its batches. A record whose parts cannot be put together is sealed all the same, as
 * `unreadable`, so nothing is judged against it again. Answers what the seal made, or null when
 * the copy moved meanwhile and nothing changed.
 *
 * The record's MCP app documents are kept beside it, in the same write: each entry the record
 * keeps, and once for each hash they name, the bytes its parts' chunks carry for it
 * (`gatherAppDocumentTexts`), once they are as long as the entry says and their SHA-256 is its
 * hash (`keepAppDocuments`: each hash's text measured and hashed once, however many entries name
 * it). One whose bytes did not come whole, or are not its own, or that is past the entries or the
 * distinct documents a record keeps, is left out of the record and named in
 * `droppedAppDocuments`, so its tool shows as a plain row; the record seals all the same. The
 * bytes are opaque: nothing here reads the HTML.
 *
 * Under a lease (`lease`, its number), the seal is kept only while the lease is still held at
 * that number, checked in the seal's own transaction: `lease-lost` when it is not, and nothing
 * changed. Every seal goes through here.
 */
async function sealCopy(
  ports: RecordCopyPorts,
  held: HeldCopy,
  to: ConversationRecordCopy,
  end: ConversationRecordEnd,
  how: { sealedBy: RecordSealer; refusal: string | null },
  lease: number | null,
): Promise<SealedOutcome | 'lease-lost' | null> {
  const parts = await ports.records.partsOf(held.sessionId);
  const encoder = new TextEncoder();
  const keeper = keepAppDocuments(gatherAppDocumentTexts(parts), (text) =>
    ports.sha256(encoder.encode(text)),
  );
  const sealed = sealConversationRecordParts({ parts, end, documentProblem: keeper.problem });
  const outcome: SealedOutcome = sealed.ok
    ? {
        kind: 'record',
        record: sealed.value.record,
        droppedAppDocuments: sealed.value.droppedAppDocuments,
        documentContents: [...keeper.kept].map(([sha256, text]) => ({
          sha256,
          content: encoder.encode(text),
        })),
      }
    : { kind: 'unreadable', reason: sealed.reason };
  const kept = await ports.records.seal(held, to, { ...how, outcome }, lease);
  if (kept === 'lease-lost') return kept;
  if (kept === 'moved') return null;
  if (outcome.kind === 'unreadable') {
    ports.report(
      `The cell could not put session ${held.sessionId}'s record together: ${outcome.reason}`,
    );
  } else if (outcome.droppedAppDocuments.length > 0) {
    // An agent can print many entries: the line names the first few and counts the rest.
    const { droppedAppDocuments } = outcome;
    const named = droppedAppDocuments
      .slice(0, DROPPED_NAMED_MAX)
      .map(({ index, reason }) => `#${index}: ${reason}`);
    const more = droppedAppDocuments.length - named.length;
    ports.report(
      `The cell left ${droppedAppDocuments.length} app document(s) out of session ${held.sessionId}'s record: ${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}`,
    );
  }
  return outcome;
}

/**
 * Seals, `unfinished`, what the app holds of a record no runner will seal, with its own end
 * (`consolaEnd`: when the session ended, or now while it runs) and under no lease, through
 * `sealCopy` like every seal: as a runner's `hello` is judged (`sealUnclaimedRecords`), and in the
 * shared pool once the session's lease is gone (its runner let go of it, or the sweep ended it).
 * Answers what the seal made, or null when the copy moved meanwhile and nothing changed.
 */
export async function sealUnfinished(
  ports: RecordCopyPorts,
  held: HeldCopy,
  sessionEndedAt: number | null,
): Promise<SealedOutcome | null> {
  const end = consolaEnd(sessionEndedAt, ports.clock.nowSeconds(), 'unfinished');
  const sealed = { ...held.copy, sealed: true };
  const how = { sealedBy: 'consola' as const, refusal: null };
  const outcome = await sealCopy(ports, held, sealed, end, how, null);
  // A write under no lease reads none, so it is never lost.
  return outcome === 'lease-lost' ? null : outcome;
}

/**
 * What the app does with a record's numbered message from `writer`, and what it answers: the
 * cell's side of copying a record out (`packages/runner-protocol/AGENTS.md`, "Copying a record
 * out"). A message for a session the writer does not hold (`holds`: for the runner's socket, one
 * the app holds as that runner's, in its workspace) is refused, and no copy is touched: a runner
 * can only ever add to its own sessions' records. Otherwise `judgeConversationRecordMessage`
 * decides, against the copy the app holds:
 *
 * - `keep`: the batch and the copy that holds it are kept in one transaction, with the events and
 *   app documents the batch carries added to where the copy stands (`pointAfter`); the seal is kept
 *   with the record it makes, put together here (`sealConversationRecordParts`), and the batches
 *   are dropped. Then the ack. A seal whose parts cannot be put together is kept `unreadable`,
 *   and refused: the app could never keep that record;
 * - `repeat`: the ack of the last message held; `ahead`, a gap: a resend from the next it takes;
 * - `refuse`: the refusal, after sealing what the copy holds at once (`sealWith`: `too-large`
 *   for the cap, `unfinished` otherwise), with the app's own end and the reason.
 *
 * Null answers nothing: a copy that moved between its read and its write keeps nothing, and the
 * runner sends the message again. A store that fails throws, and nothing is answered either.
 * `lease-lost` answers nothing too: the writer's lease was no longer held at its number when a
 * write (a batch, a seal, or a refusal's seal) came to be kept, so nothing was kept: a takeover
 * cut its runner off ("Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38).
 */
export async function receiveRecordMessage(
  ports: RecordCopyPorts,
  writer: RecordWriter,
  message: RecordBatch | RecordSeal,
): Promise<RecordAnswer | 'lease-lost' | null> {
  const session = await ports.sessions.find(message.sessionId);
  if (!session || !writer.holds(session)) {
    // The id is the runner's to name, so it is quoted: it cannot pose as a line of its own.
    ports.report(
      `The cell refused a runner's ${message.type} for a session that is not its own: ${JSON.stringify(message.sessionId)}`,
    );
    return refusalOf(message, NOT_THE_RUNNERS_SESSION);
  }
  const found = await ports.records.copyOf(session.id);
  const held: HeldCopy = found ?? {
    workspaceId: session.workspaceId,
    sessionId: session.id,
    copy: EMPTY_CONVERSATION_RECORD_COPY,
  };
  const { copy } = held;
  const heldMessage =
    !copy.sealed && message.sequence < copy.held
      ? await ports.records.batchAt(session.id, message.sequence)
      : null;
  const step = judgeConversationRecordMessage(copy, message, heldMessage);

  switch (step.kind) {
    case 'repeat':
    case 'ahead':
      return step.answer;
    case 'keep': {
      if (message.type === 'record.batch') {
        // What the batch itself adds to where the copy stands, by the protocol's rule.
        const { events, appDocuments } = pointAfter(EMPTY_RECORD_COPY_POINT, message);
        const kept = await ports.records.keepBatch(
          held.workspaceId,
          message,
          copy,
          step.copy,
          { events, appDocuments },
          writer.lease,
        );
        if (kept === 'lease-lost') return kept;
        return kept === 'kept' ? step.answer : null;
      }
      const outcome = await sealCopy(
        ports,
        held,
        step.copy,
        message.end,
        { sealedBy: 'runner', refusal: null },
        writer.lease,
      );
      if (outcome === null || outcome === 'lease-lost') return outcome;
      if (outcome.kind === 'unreadable') {
        return refusalOf(
          message,
          `the record's parts could not be put together: ${outcome.reason}`,
        );
      }
      return step.answer;
    }
    case 'refuse': {
      if (step.sealWith !== null) {
        const end = consolaEnd(session.endedAt, ports.clock.nowSeconds(), step.sealWith);
        const sealing = { sealedBy: 'consola' as const, refusal: refusalReason(step.reason) };
        const sealed = await sealCopy(ports, held, step.copy, end, sealing, writer.lease);
        if (sealed === null || sealed === 'lease-lost') return sealed;
      }
      ports.report(
        `The cell refused session ${session.id}'s record at ${message.sequence}: ${step.reason}`,
      );
      return step.answer;
    }
  }
}

/**
 * As a runner's `hello` is judged, and only then: seals, `unfinished`, every record the app holds
 * unsealed of that runner's sessions, in its workspace, that the `hello` lists in neither
 * `runningSessionIds` nor `copyingSessionIds`. No runner will seal it (its runner restarted and
 * lost it, or gave it up), so the app seals what it holds, with its own end. Never at another
 * moment: a session's end is not one, since its runner may still be copying its record, and a
 * record sealed then would refuse the runner's own seal.
 *
 * A record that cannot be sealed now is logged and left for the next `hello`, so one record never
 * keeps the runner from being judged; a list that cannot be read throws, as the judgement does.
 */
export async function sealUnclaimedRecords(
  ports: RecordCopyPorts,
  runner: RunnerIdentity,
  hello: RunnerHello,
): Promise<void> {
  const claimed = new Set([...hello.runningSessionIds, ...(hello.copyingSessionIds ?? [])]);
  for (const held of await ports.records.listUnsealed(runner)) {
    if (claimed.has(held.sessionId)) continue;
    try {
      const session = await ports.sessions.find(held.sessionId);
      if (!session || !belongsToRunner(session, runner)) continue;
      await sealUnfinished(ports, held, session.endedAt);
    } catch {
      ports.report(
        `The cell could not seal session ${held.sessionId}'s record, which no runner will: it tries again at the next hello.`,
      );
    }
  }
}

export type SessionRecordAnswer =
  /** A record that is not sealed (`none`, `copying`), or `unreadable`. */
  | { kind: 'ok'; record: Exclude<SessionRecord, { state: 'sealed' }> }
  /** A sealed record: its facts, its tag, and the record as the text its sealer wrote. */
  | { kind: 'sealed'; facts: SealedRecordFacts; tag: string; recordJson: string }
  /** A sealed record whose answer the caller holds already, by its tag: the record is not read. */
  | { kind: 'unchanged'; tag: string }
  | { kind: 'not_found' };

/**
 * The record of a session the caller sees (their own, or an agent run of the workspace: `isSeenBy`),
 * as the app holds it: none, being copied, sealed, or unreadable. Another person's session, or
 * another workspace's, is `not_found`, as if it did not exist.
 *
 * A sealed record never changes, so its answer has a tag (`sealedRecordTag`). When `holds` says
 * the caller holds the answer of that tag already, it is `unchanged`, and the record is never
 * read; otherwise the record comes as the text its sealer wrote, which nothing parses.
 */
export async function getSessionRecord(
  ports: SessionRecordPorts,
  caller: Caller,
  sessionId: string,
  holds: (tag: string) => boolean = () => false,
): Promise<SessionRecordAnswer> {
  const session = await ports.sessions.findSeen(caller.workspaceId, caller.personId, sessionId);
  if (!session) return { kind: 'not_found' };
  const record = await ports.records.recordOf(session.workspaceId, session.id);
  if (record.state !== 'sealed') return { kind: 'ok', record };
  const { state: _sealed, ...facts } = record;
  const tag = sealedRecordTag(facts);
  if (holds(tag)) return { kind: 'unchanged', tag };
  const recordJson = await ports.records.recordTextOf(session.workspaceId, session.id);
  // Gone between the two reads: only with its session, which is then no longer seen.
  if (recordJson === null) return { kind: 'not_found' };
  return { kind: 'sealed', facts, tag, recordJson };
}

/** A grant to an app document lives the protocol's cap, a minute: its frame loads it at once. */
export const APP_DOCUMENT_GRANT_SECONDS = APP_DOCUMENT_GRANT_MAX_LIFETIME_SECONDS;

export type AppDocumentAddressAnswer =
  | { kind: 'ok'; url: string; expiresAt: number }
  | { kind: 'not_found' }
  | { kind: 'no_app_origin' };

/**
 * Where the caller's page may load an MCP app document a sealed record of a session they see
 * keeps (42.45, CON-213): the session gateway's app origin for the session, the attachment id, and
 * a grant for the caller and that one document (`appDocumentGrantClaims`), for
 * `APP_DOCUMENT_GRANT_SECONDS`, which the gateway checks before it serves the document (and asks
 * the app again whether the person still sees the session). `expiresAt` is the grant's `exp`.
 * `not_found`, as if it did not exist, for a session the caller does not see (another person's,
 * another workspace's, none) and a document its record does not keep (none sealed, one left out,
 * another id); `no_app_origin` when the deployment serves no app documents (no `APP_DOCUMENTS_URL`,
 * or no pass key). The document is never read here: the gateway asks for it with its own secret.
 */
export async function appDocumentAddress(
  ports: AppDocumentAddressPorts,
  caller: Caller,
  sessionId: string,
  attachmentId: string,
): Promise<AppDocumentAddressAnswer> {
  const session = await ports.sessions.findSeen(caller.workspaceId, caller.personId, sessionId);
  if (!session) return { kind: 'not_found' };
  if (!(await ports.records.hasAppDocument(session.workspaceId, session.id, attachmentId))) {
    return { kind: 'not_found' };
  }
  if (ports.appDocuments === null) return { kind: 'no_app_origin' };
  const origin = ports.appDocuments.origins.originOf(session.id);
  if (origin === null) return { kind: 'not_found' };
  // The record keeps only ids its frame reads, which a grant names too, so this never throws.
  const claims = appDocumentGrantClaims({
    personId: caller.personId,
    sessionId: session.id,
    attachmentId,
    issuedAt: ports.clock.nowSeconds(),
    lifetimeSeconds: APP_DOCUMENT_GRANT_SECONDS,
  });
  const grant = await ports.appDocuments.grants.sign(claims);
  return { kind: 'ok', url: appDocumentUrl(origin, attachmentId, grant), expiresAt: claims.exp };
}
