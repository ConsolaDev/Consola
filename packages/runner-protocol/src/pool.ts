import { CONVERSATION_RECORD_ID_MAX } from './conversationRecord.js';
import { isHarness, readCellMessage, readRunnerMessage } from './messages.js';
import type {
  Harness,
  RecordAck,
  RecordBatch,
  RecordRefusal,
  RecordResend,
  RecordSeal,
  RunnerMessage,
  SessionUpdate,
} from './messages.js';
import { fieldProblem, isRecord, isWholeNumber, read, refused } from './read.js';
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
  value.trim() === value;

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
  const present: Record<string, unknown> = {};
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
 * Reads the message a call carries under `field`, as the socket's reader reads it, and checks it is
 * the `type` the call is for and that it speaks of the session the call's path names.
 */
function readInner<T extends Exclude<RunnerMessage, { type: 'hello' }>>(
  value: unknown,
  field: string,
  type: T['type'],
  what: string,
  sessionId: string,
): ReadResult<T> {
  const message = readRunnerMessage(value);
  if (!message.ok) return refused(`\`${field}\` is not ${what}: ${message.reason}`);
  if (message.value.type !== type) return refused(`\`${field}\` is not ${what}`);
  // The type is the expected one, so it is not a hello and it names a session.
  const found = message.value as T & { readonly sessionId: string };
  if (found.sessionId !== sessionId) {
    return refused(`\`${field}.sessionId\` is not the session the call is for`);
  }
  return read<T>(found);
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
  if (withSandbox && !isSandboxId(json.sandboxId)) {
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
    ...(withSandbox ? { sandboxId: json.sandboxId as string } : {}),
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

/** What cloud-api answers a batch or a seal: the cell's answers over the socket, as they are. */
export type RecordAnswer = RecordAck | RecordResend | RecordRefusal;

/** Reads an answer to a batch or a seal, for the session the call was about. */
export function readRecordAnswer(json: unknown, sessionId: string): ReadResult<RecordAnswer> {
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
