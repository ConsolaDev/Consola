import { CONVERSATION_RECORD_ID_MAX } from './conversationRecord.js';
import { readRecordCopyPoint } from './conversationRecordCopy.js';
import type { RecordCopyPoint } from './conversationRecordCopy.js';
import { isHarness, readCellMessage, readRunnerMessage } from './messages.js';
import type {
  Harness,
  RecordAck,
  RecordBatch,
  RecordRefusal,
  RecordResend,
  RecordSeal,
  RunnerMessage,
  SessionStart,
  SessionUpdate,
} from './messages.js';
import { fieldProblem, isRecord, isStorableText, isWholeNumber, read, refused } from './read.js';
import type { ReadResult } from './read.js';

/*
 * What a pool's runner and cloud-api say to each other over HTTPS: the runner's long poll for work,
 * its calls about a session while it holds the session's lease, and the answers. The design is
 * "Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
 */

/** How long a lease holds after its last renewal: three renewals missed at one every 30 s. */
export const LEASE_SECONDS = 90;
/** The longest cloud-api holds a runner's long poll before it answers 204. */
export const WORK_POLL_SECONDS = 25;
/** A pool whose runners have not asked for work within this is offline. */
export const RUNNERS_ONLINE_WITHIN_SECONDS = 60;
/** How long after its runner's last renewal a session can be taken over: the sandbox's own lease. */
export const TAKEOVER_WITHIN_SECONDS = 600;
/** How long an offered start waits for that runner's claim before it is offered to another. */
export const OFFER_HOLD_SECONDS = 10;
/** The most slots one runner may offer. */
export const RUNNER_SLOTS_MAX = 1000;

const RUNNER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SANDBOX_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** A runner's id: what it names itself in every call. */
export function isRunnerId(value: unknown): value is string {
  return typeof value === 'string' && RUNNER_ID.test(value);
}

/** A sandbox's id, as a provider names one. */
export function isSandboxId(value: unknown): value is string {
  return typeof value === 'string' && SANDBOX_ID.test(value);
}

/** A session an offer or a stop names: an id a record can name, as the record's own rule. */
const isWorkSessionId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= CONVERSATION_RECORD_ID_MAX &&
  value.trim() === value &&
  isStorableText(value);

/** A lease number: a whole number from 0. */
const isLease = (value: unknown): value is number => isWholeNumber(value) && value >= 0;

/** What a runner's long poll asks: who it is, what room it has and what it can run. */
export type WorkQuery = {
  runnerId: string;
  slots: number;
  harnesses: Harness[];
  takeovers: boolean;
};

const SLOTS = /^(0|[1-9][0-9]*)$/;

/**
 * Reads the long poll's query parameters, strictly. A parameter whose value is `undefined` counts
 * as absent. `takeovers` is `'1'` or absent (false). A refusal names the parameter, never its value.
 */
export function readWorkQuery(
  params: Readonly<Record<string, string | undefined>>,
): ReadResult<WorkQuery> {
  // No prototype, so a parameter named `__proto__` is kept as the own key it is and then refused.
  if (!isRecord(params)) return refused('the query is not an object');
  const present: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) present[key] = value;
  }
  const withTakeovers = Object.hasOwn(present, 'takeovers');
  const fields = fieldProblem(
    present,
    ['runnerId', 'slots', 'harnesses', ...(withTakeovers ? ['takeovers'] : [])],
    'the query',
  );
  if (fields !== null) return refused(fields);
  const { runnerId, slots, harnesses, takeovers } = present;
  if (!isRunnerId(runnerId)) return refused("`runnerId` is not a runner's id");
  if (typeof slots !== 'string' || !SLOTS.test(slots) || Number(slots) > RUNNER_SLOTS_MAX) {
    return refused(`\`slots\` is not a whole number from 0 to ${RUNNER_SLOTS_MAX}`);
  }
  if (typeof harnesses !== 'string') return refused('`harnesses` is not a list of harnesses');
  const names = harnesses.split(',');
  if (!names.every(isHarness) || new Set(names).size !== names.length) {
    return refused('`harnesses` is not a list of harnesses, each once');
  }
  if (withTakeovers && takeovers !== '1') return refused("`takeovers` is not '1'");
  return read({ runnerId, slots: Number(slots), harnesses: names, takeovers: withTakeovers });
}

/** The query parameters of a `WorkQuery`: `readWorkQuery`'s inverse. */
export function workQueryParams(query: WorkQuery): Record<string, string> {
  return {
    runnerId: query.runnerId,
    slots: String(query.slots),
    harnesses: query.harnesses.join(','),
    ...(query.takeovers ? { takeovers: '1' } : {}),
  };
}

/** What a runner's long poll answers: a session to start (or take over) or one to stop. */
export type RunnerWork =
  | { kind: 'start'; sessionId: string; lease: number; takeover: boolean }
  | { kind: 'stop'; sessionId: string; lease: number };

/** Reads the work a long poll answered, strictly. */
export function readRunnerWork(json: unknown): ReadResult<RunnerWork> {
  if (!isRecord(json)) return refused('the work is not an object');
  const { kind } = json;
  if (kind !== 'start' && kind !== 'stop') return refused('`kind` is not a kind of work');
  const fields = fieldProblem(
    json,
    kind === 'start' ? ['kind', 'sessionId', 'lease', 'takeover'] : ['kind', 'sessionId', 'lease'],
    'the work',
  );
  if (fields !== null) return refused(fields);
  const { sessionId, lease, takeover } = json;
  if (!isWorkSessionId(sessionId)) return refused("`sessionId` is not a session's id");
  if (!isLease(lease)) return refused('`lease` is not a whole number from 0');
  if (kind === 'stop') return read({ kind, sessionId, lease });
  if (typeof takeover !== 'boolean') return refused('`takeover` is not a boolean');
  return read({ kind, sessionId, lease, takeover });
}

/** What every call a runner makes while it holds a lease carries. */
export type LeaseCall = { runnerId: string; lease: number };

function readLeaseFields(json: Record<string, unknown>): ReadResult<LeaseCall> {
  if (!isRunnerId(json.runnerId)) return refused("`runnerId` is not a runner's id");
  if (!isLease(json.lease)) return refused('`lease` is not a whole number from 0');
  return read({ runnerId: json.runnerId, lease: json.lease });
}

/** Reads a lease call (a renewal), strictly. */
export function readLeaseCall(json: unknown): ReadResult<LeaseCall> {
  if (!isRecord(json)) return refused('the call is not an object');
  const fields = fieldProblem(json, ['runnerId', 'lease'], 'the call');
  if (fields !== null) return refused(fields);
  return readLeaseFields(json);
}

/**
 * Reads the message a call carries under `field`, as `readRunnerMessage` reads it, and checks it
 * is the `type` the call is for and that it speaks of the session the call's path names.
 */
function readInner<T extends RunnerMessage>(
  value: unknown,
  field: string,
  type: T['type'],
  what: string,
  sessionId: string,
): ReadResult<T> {
  const message = readRunnerMessage(value);
  if (!message.ok) return refused(`\`${field}\` is not ${what}: ${message.reason}`);
  if (message.value.type !== type) return refused(`\`${field}\` is not ${what}`);
  const found = message.value;
  if (found.sessionId !== sessionId) {
    return refused(`\`${field}.sessionId\` is not the session the call is for`);
  }
  return read(found as T);
}

/** A runner's report of a session, with the sandbox it runs in when it has just started one. */
export type UpdateCall = LeaseCall & { sandboxId?: string; update: SessionUpdate };

/** Reads an update call for the session its path names (`sessionId`, trusted, not validated). */
export function readUpdateCall(json: unknown, sessionId: string): ReadResult<UpdateCall> {
  if (!isRecord(json)) return refused('the call is not an object');
  const withSandbox = Object.hasOwn(json, 'sandboxId');
  const fields = fieldProblem(
    json,
    ['runnerId', 'lease', 'update', ...(withSandbox ? ['sandboxId'] : [])],
    'the call',
  );
  if (fields !== null) return refused(fields);
  const lease = readLeaseFields(json);
  if (!lease.ok) return lease;
  const { sandboxId } = json;
  if (withSandbox && !isSandboxId(sandboxId)) {
    return refused("`sandboxId` is not a sandbox's id");
  }
  const update = readInner<SessionUpdate>(
    json.update,
    'update',
    'session.update',
    'a session update',
    sessionId,
  );
  if (!update.ok) return update;
  return read({
    ...lease.value,
    ...(withSandbox && isSandboxId(sandboxId) ? { sandboxId } : {}),
    update: update.value,
  });
}

/** A numbered batch of a session's record, from the runner holding its lease. */
export type BatchCall = LeaseCall & { batch: RecordBatch };

/** Reads a batch call for the session its path names. */
export function readBatchCall(json: unknown, sessionId: string): ReadResult<BatchCall> {
  if (!isRecord(json)) return refused('the call is not an object');
  const fields = fieldProblem(json, ['runnerId', 'lease', 'batch'], 'the call');
  if (fields !== null) return refused(fields);
  const lease = readLeaseFields(json);
  if (!lease.ok) return lease;
  const batch = readInner<RecordBatch>(
    json.batch,
    'batch',
    'record.batch',
    'a record batch',
    sessionId,
  );
  if (!batch.ok) return batch;
  return read({ ...lease.value, batch: batch.value });
}

/** A record's seal, from the runner holding its lease. */
export type SealCall = LeaseCall & { seal: RecordSeal };

/** Reads a seal call for the session its path names. */
export function readSealCall(json: unknown, sessionId: string): ReadResult<SealCall> {
  if (!isRecord(json)) return refused('the call is not an object');
  const fields = fieldProblem(json, ['runnerId', 'lease', 'seal'], 'the call');
  if (fields !== null) return refused(fields);
  const lease = readLeaseFields(json);
  if (!lease.ok) return lease;
  const seal = readInner<RecordSeal>(json.seal, 'seal', 'record.seal', 'a record seal', sessionId);
  if (!seal.ok) return seal;
  return read({ ...lease.value, seal: seal.value });
}

/**
 * Why a runner gives a session's claim up: `claim_unreadable`, the cell answered the claim (a
 * 200) and the runner's reader refused the answer, which it would refuse however often it claimed
 * again, so the session cannot run.
 */
export const GIVE_UP_REASONS = ['claim_unreadable'] as const;
export type GiveUpReason = (typeof GIVE_UP_REASONS)[number];

/** The most characters of the field a give-up names. */
export const GIVE_UP_FIELD_MAX = 128;

/** A field of the protocol, as a reader's reason names one: `gitToken.token`, `start`. */
const FIELD_PATH = /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/;

/** A field of the protocol, named by its path: letters and digits, dotted, `GIVE_UP_FIELD_MAX` at most. */
export function isFieldPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= GIVE_UP_FIELD_MAX && FIELD_PATH.test(value);
}

/**
 * The field a reader's reason names first (its first span in backquotes), when that is a field's
 * path, else undefined. A reason names fields and never their contents, and this keeps only a
 * path, so it can go to the cell.
 */
export function fieldOfReason(reason: string): string | undefined {
  const named = /`([^`]*)`/.exec(reason)?.[1];
  return isFieldPath(named) ? named : undefined;
}

/**
 * A runner gives up the claim it made at `lease` (the number it was offered, as its claim named
 * it, since it could not read the lease the cell granted), for `reason`, naming the `field` its
 * reader refused when the reason named one. Never a value: no key or token reaches the cell.
 */
export type GiveUpCall = LeaseCall & { reason: GiveUpReason; field?: string };

/** Reads a give-up call, strictly. */
export function readGiveUpCall(json: unknown): ReadResult<GiveUpCall> {
  if (!isRecord(json)) return refused('the call is not an object');
  const withField = Object.hasOwn(json, 'field');
  const fields = fieldProblem(
    json,
    ['runnerId', 'lease', 'reason', ...(withField ? ['field'] : [])],
    'the call',
  );
  if (fields !== null) return refused(fields);
  const lease = readLeaseFields(json);
  if (!lease.ok) return lease;
  const { reason, field } = json;
  if (!GIVE_UP_REASONS.some((known) => known === reason)) {
    return refused('`reason` is not a reason to give a claim up');
  }
  const why = reason as GiveUpReason;
  if (!withField) return read({ ...lease.value, reason: why });
  if (!isFieldPath(field)) return refused("`field` is not a field's path");
  return read({ ...lease.value, reason: why, field });
}

/** What cloud-api answers a batch or a seal: an ack, a resend or a refusal of the record. */
export type RecordAnswer = RecordAck | RecordResend | RecordRefusal;

/** Reads an answer to a batch or a seal, for the session the call was about. */
export function readRecordAnswer(json: unknown, sessionId: string): ReadResult<RecordAnswer> {
  if (
    !isRecord(json) ||
    (json.type !== 'record.ack' && json.type !== 'record.resend' && json.type !== 'record.refused')
  ) {
    return refused('`type` is not a record answer');
  }
  const message = readCellMessage(json);
  if (!message.ok) return message;
  const answer = message.value;
  if (
    answer.type !== 'record.ack' &&
    answer.type !== 'record.resend' &&
    answer.type !== 'record.refused'
  ) {
    return refused('`type` is not a record answer');
  }
  if (answer.sessionId !== sessionId) {
    return refused('`sessionId` is not the session the call is for');
  }
  return read(answer);
}

/** The fewest characters of a workspace's model key. */
export const MODEL_KEY_MIN = 8;
/** The most characters of a workspace's model key. */
export const MODEL_KEY_MAX = 512;

/** A string of visible ASCII (`!` to `~`): no space and no control character. */
const isVisibleAscii = (value: string): boolean => /^[\x21-\x7e]+$/.test(value);

/** A workspace's model key: `MODEL_KEY_MIN` to `MODEL_KEY_MAX` characters of visible ASCII. */
export function isModelKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= MODEL_KEY_MIN &&
    value.length <= MODEL_KEY_MAX &&
    isVisibleAscii(value)
  );
}

/**
 * The most characters of a git token. GitHub's installation tokens are stateless since 2026
 * (`ghs_<app id>_<JWT>`, about 520 characters, longer as GitHub adds claims), and GitHub documents
 * no maximum, so the cap is generous: it bounds what a reader holds, never a token's format.
 */
export const GIT_TOKEN_MAX = 4096;

/**
 * A git token, read as opaque: 1 to `GIT_TOKEN_MAX` characters of visible ASCII. Visible ASCII
 * alone, so no line break or space reaches git's credential protocol (the sandbox's helper prints
 * `password=<token>` from the token file's first line).
 */
export function isGitToken(value: unknown): value is string {
  return typeof value === 'string' && value.length <= GIT_TOKEN_MAX && isVisibleAscii(value);
}

/** A time in whole seconds since the epoch, above 0, as `SandboxLinkReport.endsBy` is. */
const isEpochSeconds = (value: unknown): value is number => isWholeNumber(value) && value > 0;

/** A short-lived git token for a session's repository, with when it runs out (whole seconds). */
export type GitToken = { token: string; expiresAt: number };

function readGitToken(value: unknown, field: string): ReadResult<GitToken> {
  if (!isRecord(value)) return refused(`\`${field}\` is not an object`);
  const fields = fieldProblem(value, ['token', 'expiresAt'], `\`${field}\``);
  if (fields !== null) return refused(fields);
  const { token, expiresAt } = value;
  if (!isGitToken(token)) return refused(`\`${field}.token\` is not a git token`);
  if (!isEpochSeconds(expiresAt)) {
    return refused(`\`${field}.expiresAt\` is not a time in whole seconds`);
  }
  return read({ token, expiresAt });
}

/**
 * The session a runner takes over from another that died: the sandbox it runs in, when the session
 * started (whole seconds), and where the cell's copy of the record stands (`null` when the record
 * is sealed already, so the new runner copies nothing).
 */
export type Takeover = { sandboxId: string; startedAt: number; copy: RecordCopyPoint | null };

function readTakeover(value: unknown): ReadResult<Takeover> {
  if (!isRecord(value)) return refused('`takeover` is not an object');
  const fields = fieldProblem(value, ['sandboxId', 'startedAt', 'copy'], '`takeover`');
  if (fields !== null) return refused(fields);
  const { sandboxId, startedAt, copy } = value;
  if (!isSandboxId(sandboxId)) return refused("`takeover.sandboxId` is not a sandbox's id");
  if (!isEpochSeconds(startedAt)) {
    return refused('`takeover.startedAt` is not a time in whole seconds');
  }
  if (copy === null) return read({ sandboxId, startedAt, copy });
  const point = readRecordCopyPoint(copy);
  if (!point.ok) return refused(`\`takeover.copy\`: ${point.reason}`);
  return read({ sandboxId, startedAt, copy: point.value });
}

/** What the cell answers a runner's claim of a session's start: all it needs to run it. */
export type SessionClaim = {
  lease: number;
  leaseExpiresAt: number;
  start: SessionStart;
  modelKey: string;
  gitToken: GitToken | null;
  takeover: Takeover | null;
};

/**
 * Reads the answer to a claim for the session its path names (`sessionId`, trusted, compared and
 * not validated). The git token is there exactly when the start names a repository. A reason never
 * holds the model key or a token.
 */
export function readSessionClaim(json: unknown, sessionId: string): ReadResult<SessionClaim> {
  if (!isRecord(json)) return refused('the claim is not an object');
  const fields = fieldProblem(
    json,
    ['lease', 'leaseExpiresAt', 'start', 'modelKey', 'gitToken', 'takeover'],
    'the claim',
  );
  if (fields !== null) return refused(fields);
  const { lease, leaseExpiresAt, start, modelKey, gitToken, takeover } = json;
  if (!isLease(lease)) return refused('`lease` is not a whole number from 0');
  if (!isEpochSeconds(leaseExpiresAt)) {
    return refused('`leaseExpiresAt` is not a time in whole seconds');
  }
  const message = readCellMessage(start);
  if (!message.ok) return refused(`\`start\` is not a session start: ${message.reason}`);
  const started = message.value;
  if (started.type !== 'session.start') return refused('`start` is not a session start');
  if (started.sessionId !== sessionId) {
    return refused('`start.sessionId` is not the session the claim is for');
  }
  if (!isModelKey(modelKey)) return refused('`modelKey` is not a model key');
  let token: GitToken | null = null;
  if (gitToken !== null) {
    const tokenRead = readGitToken(gitToken, 'gitToken');
    if (!tokenRead.ok) return tokenRead;
    token = tokenRead.value;
  }
  if ((started.repository === undefined) !== (token === null)) {
    return refused(
      token === null
        ? '`gitToken` is null though `start` names a repository'
        : '`gitToken` is set though `start` names no repository',
    );
  }
  let taken: Takeover | null = null;
  if (takeover !== null) {
    const found = readTakeover(takeover);
    if (!found.ok) return found;
    taken = found.value;
  }
  return read({
    lease,
    leaseExpiresAt,
    start: started,
    modelKey,
    gitToken: token,
    takeover: taken,
  });
}

/** What the cell answers a lease renewal: when the lease runs out now, and a fresh git token if due. */
export type Renewal = { leaseExpiresAt: number; stop: boolean; gitToken?: GitToken };

/** Reads the answer to a renewal. An absent `gitToken` means no new token; `null` is refused. */
export function readRenewal(json: unknown): ReadResult<Renewal> {
  if (!isRecord(json)) return refused('the renewal is not an object');
  const withToken = Object.hasOwn(json, 'gitToken');
  const fields = fieldProblem(
    json,
    ['leaseExpiresAt', 'stop', ...(withToken ? ['gitToken'] : [])],
    'the renewal',
  );
  if (fields !== null) return refused(fields);
  const { leaseExpiresAt, stop } = json;
  if (!isEpochSeconds(leaseExpiresAt)) {
    return refused('`leaseExpiresAt` is not a time in whole seconds');
  }
  if (typeof stop !== 'boolean') return refused('`stop` is not a boolean');
  if (!withToken) return read({ leaseExpiresAt, stop });
  const token = readGitToken(json.gitToken, 'gitToken');
  if (!token.ok) return token;
  return read({ leaseExpiresAt, stop, gitToken: token.value });
}

/** What the runner asks a session's host: print the record again from this point. */
export type HostFollowRequest = { type: 'follow'; from: RecordCopyPoint };

/** Reads the host's follow request. */
export function readHostFollowRequest(json: unknown): ReadResult<HostFollowRequest> {
  if (!isRecord(json)) return refused('the request is not an object');
  const fields = fieldProblem(json, ['type', 'from'], 'the request');
  if (fields !== null) return refused(fields);
  if (json.type !== 'follow') return refused("`type` is not 'follow'");
  const from = readRecordCopyPoint(json.from);
  if (!from.ok) return refused(`\`from\`: ${from.reason}`);
  return read({ type: 'follow', from: from.value });
}
