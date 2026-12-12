// What the use cases need from the world outside, each implemented by an adapter.

import type { AgentTeam } from '@consola/factory-spec';
import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import type {
  AgentRun,
  AppDocumentGrantClaims,
  ConversationRecordCopy,
  ConversationRecordPart,
  FollowUp,
  Harness,
  HostHeaders,
  PassClaims,
  RecordBatch,
  RecordCopyPoint,
  RunnerWork,
  SandboxLinkGrantClaims,
  Repository,
  WorkQuery,
} from '@consola/runner-protocol';
import type { CloudSession, CloudSessionStatus } from '../domain/cloudSession.js';
import type { HostAddressPolicy } from '../domain/hostAddress.js';
import type {
  GitPin,
  PoolSettings,
  RunnerLease,
  StartFacts,
  Waiting,
} from '../domain/runnerLease.js';
import type { ServerProblem } from '../domain/mcpConnections.js';
import type {
  HeldCopy,
  KeptAppDocument,
  RecordSealing,
  SessionRecord,
} from '../domain/sessionRecord.js';
import type { SandboxLink, SandboxLinkScope } from '../domain/sandboxLink.js';
import type { Sealed } from '../domain/slack.js';
import type { Factory, FactoryFile, FactoryIdentity, FactoryVersion } from '../domain/factory.js';
import type { CheckedRun, Phase, PhaseCounts, RunCursor, RunSummary } from '../domain/run.js';
import type { Team } from '../domain/team.js';
import type { SecretSealer } from './slackPorts.js';

/** What company says happened: ids and kinds as fields, a failure's cause as `err`. */
export type LogFields = Readonly<Record<string, unknown>>;

/**
 * Where company says what happened, one line per event, filled by the ring's one logger. A field
 * is an id, a kind or a count, and a caught error is `err`; never a header, a body, a token, a
 * pass, a grant, a URL or a config.
 */
export type Log = {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  child(fields: LogFields): Log;
};

export type HealthProbe = {
  /** Whether the database answers a query, never throwing when it does not. */
  databaseAnswers(): Promise<boolean>;
};

/**
 * Who belongs to which workspace, as accounts' `member` holds it now. Accounts implements it and
 * the composition hands it in, so company code reads membership through it alone, by ids.
 */
export interface MembershipReader {
  /** The person's role in the workspace, or null when they are not a member of it. */
  roleOf(personId: string, workspaceId: string): Promise<WorkspaceRole | null>;
  /** The ids of the workspace's members, in the order they joined it. */
  memberIds(workspaceId: string): Promise<readonly string[]>;
  /** The id of every workspace there is, for the demo seed. */
  workspaceIds(): Promise<readonly string[]>;
}

export type Clock = {
  /** The time now, in whole seconds since the epoch. */
  nowSeconds(): number;
};

/**
 * A workspace's teams. Every call is scoped by the workspace's id, and a team of another
 * workspace is one the store does not have (`not-found`). Every call throws when the database
 * does not answer.
 */
export type TeamStore = {
  /** The workspace's teams: its first team first, then the others by name, whatever their case. */
  list(workspaceId: string): Promise<Team[]>;
  /** Makes a team with no members. `name-taken` when another team has the name, in any case. */
  create(workspaceId: string, name: string): Promise<Team | 'name-taken'>;
  rename(
    workspaceId: string,
    teamId: string,
    name: string,
  ): Promise<Team | 'not-found' | 'name-taken'>;
  /**
   * Deletes a team and every place in it, unless it is the first team or owns a factory, which
   * stay.
   */
  remove(
    workspaceId: string,
    teamId: string,
  ): Promise<'removed' | 'not-found' | 'first-team' | 'owns-factories'>;
  /**
   * Makes the person a member of the team. A person already in it stays as they are. Whether they
   * are a member of the workspace is the use case's to ask first (`MembershipReader`).
   */
  addMember(workspaceId: string, teamId: string, personId: string): Promise<Team | 'not-found'>;
  /** Takes the person out of the team. Someone not in it changes nothing. */
  removeMember(workspaceId: string, teamId: string, personId: string): Promise<Team | 'not-found'>;
};

/** What saving a factory's files found. */
export type FactorySave =
  | { kind: 'saved'; version: FactoryVersion }
  | { kind: 'not-found' }
  /** The factory's latest version is no longer the one the files were saved from. */
  | { kind: 'moved'; latestVersion: number }
  /** Another factory of the workspace has the name the save gives, in any case. */
  | { kind: 'name-taken' }
  /** Another factory of the workspace has the alias the save gives. */
  | { kind: 'alias-taken' }
  /** The workspace has no team with the id the save moves the factory to. */
  | { kind: 'team-not-found' };

/**
 * A workspace's factories and the versions of their files. Every call is scoped by the
 * workspace's id, and a factory of another workspace is one the store does not have. Every call
 * throws when the database does not answer.
 */
export type FactoryStore = {
  /** The workspace's factories, by name whatever its case. */
  list(workspaceId: string): Promise<Factory[]>;
  /** One factory, or null when the workspace has no factory with that id. */
  get(workspaceId: string, factoryId: string): Promise<Factory | null>;
  /**
   * The workspace that holds the factory, whichever it is, or null when no factory has that id:
   * for Slack's events, which name a factory alone. The one call not scoped by a workspace.
   */
  workspaceOf(factoryId: string): Promise<string | null>;
  /**
   * Makes a factory owned by the team, named `name` and `alias`, its files stored here, with a
   * first version holding `files`, saved by `personId`, all at once or not at all. `name-taken`
   * when another factory of the workspace has the name, in any case; `alias-taken` when another
   * has the alias; `team-not-found` when the workspace has no such team.
   */
  create(
    workspaceId: string,
    input: {
      name: string;
      alias: string;
      teamId: string;
      personId: string;
      files: readonly FactoryFile[];
    },
  ): Promise<Factory | 'name-taken' | 'alias-taken' | 'team-not-found'>;
  /**
   * Moves the factory to another team of the workspace. Its name, its alias and its versions stay
   * as they are: those change only with a save. `not-found` when the workspace has no such
   * factory, and `team-not-found` when it has no such team. A team being deleted at the same
   * moment is one or the other: the move finds it gone, or the delete finds it owns the factory.
   */
  move(
    workspaceId: string,
    factoryId: string,
    teamId: string,
  ): Promise<Factory | 'not-found' | 'team-not-found'>;
  /** One version of a factory's files, its files by path, or null when there is no such version. */
  version(workspaceId: string, factoryId: string, version: number): Promise<FactoryVersion | null>;
  /**
   * Saves `files` as the factory's next version, saved by `personId`, if its latest version is
   * still `baseVersion`: a compare-and-set, so of two saves from one version only the first
   * lands, and the other is `moved`, with nothing changed. With `identity`, the factory takes the
   * name and alias its new `factory.yml` gives, and with `teamId` it moves to that team, in the
   * same statement as the compare-and-set: the version, the names and the move land together or
   * not at all (`name-taken`, `alias-taken`, `team-not-found`). The use cases always hand
   * `identity`, so a factory's name and alias are its latest `factory.yml`'s.
   */
  save(
    workspaceId: string,
    factoryId: string,
    input: {
      baseVersion: number;
      files: readonly FactoryFile[];
      personId: string;
      identity?: FactoryIdentity;
      teamId?: string;
    },
  ): Promise<FactorySave>;
};

/**
 * The factories each person starred in a workspace (`factory_star`). Every call is scoped by the
 * workspace and the person, so a person's stars are theirs alone. Every call throws when the
 * database does not answer.
 */
export type FactoryStarStore = {
  /** When the person starred each factory they starred, by the factory's id, as ISO 8601 times. */
  starredBy(workspaceId: string, personId: string): Promise<ReadonlyMap<string, string>>;
  /**
   * Stars the factory for the person; one already starred keeps when it was first starred.
   * `not-found` when the workspace has no such factory (gone since it was looked up).
   */
  star(workspaceId: string, personId: string, factoryId: string): Promise<'starred' | 'not-found'>;
  /** Takes the person's star off the factory. One not starred changes nothing. */
  unstar(workspaceId: string, personId: string, factoryId: string): Promise<void>;
};

/**
 * Which of a workspace's runs the list reads. Only runs of `factoryIds` are ever read:
 * the use case names the factories the caller sees, narrowed by the query's factory and team. A
 * private run (a request from the web app, `isPrivateRun`) is read only for its starter: the
 * `viewerId`.
 */
export type RunFilter = {
  readonly factoryIds: readonly string[];
  /** Who reads: a private run is theirs to see only when they started it (`mayViewRun`). */
  readonly viewerId: string;
  /** Started by this person, by id; null: by anyone or nothing. */
  readonly startedBy: string | null;
  /** Held by the title, in any case; null: no such filter. */
  readonly q: string | null;
};

/** One page of the list: runs newest first, and where the next page starts, if there is one. */
export type RunPage = { runs: RunSummary[]; next: RunCursor | null };

/** What recording a run found. */
export type RunRecording =
  | 'recorded'
  /** The workspace holds a newer record of the run (a later `updatedAt`): nothing changed. */
  | 'stale'
  /** The workspace has no such factory, or the factory no such version. */
  | 'factory-not-found'
  /** The run is held already with another factory, which never changes. */
  | 'identity-changed';

/** One run, with what its page shows beside it. */
export type RunFound = {
  run: RunSummary;
  /** The agent that takes its first turn, by name. */
  agent: string;
  /** What that agent was sent. */
  request: { text: string };
  /** The cloud session holding its conversation, by id. */
  conversation: string;
  /**
   * The harness that session runs on, as its row records it, which every agent of the run runs
   * on; null when the workspace holds no such session (a run recorded alone, as tests do).
   */
  harness: Harness | null;
};

/**
 * A workspace's runs, as the app records them (`domain/run.ts`). Every call is scoped by the
 * workspace's id, and a run of another workspace is one the store does not have. Every call
 * throws when the database does not answer.
 */
export type RunStore = {
  /**
   * Stores a checked run, or replaces the workspace's record of it unless that one is newer
   * (`stale`).
   */
  record(workspaceId: string, run: CheckedRun): Promise<RunRecording>;
  /** A page of runs in one of `phases` (empty: any), newest first, after `after`. */
  list(
    workspaceId: string,
    filter: RunFilter,
    page: { phases: readonly Phase[]; after: RunCursor | null; limit: number },
  ): Promise<RunPage>;
  /** How many runs the filter keeps, in each phase. */
  count(workspaceId: string, filter: RunFilter): Promise<PhaseCounts>;
  /**
   * One run, or null when the workspace has none with that id that `viewerId` may see: a private
   * run is null for anyone but its starter. `viewerId` null is the app's own read, which sees
   * every run: keeping an agent run's run in step with its session (`keepingRunsInStep`), never a
   * person's request.
   */
  get(workspaceId: string, runId: string, viewerId: string | null): Promise<RunFound | null>;
};

/**
 * Whoever runs a workspace's sessions, as every start, stop and option read sees it: the shared
 * pool of runners that lease each session (`createLeasedPool`; "Cloud · Design: Shared runner
 * pools", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38). A
 * start is checked against `startFacts` (`startRefusal`) before anything is recorded or sent.
 */
export type SessionPool = {
  /** What a start in the workspace may ask for now. */
  startFacts(workspaceId: string): Promise<StartFacts>;
  /**
   * Hands a recorded `starting` session on (`agentRun` for an agent run); rejects when it can't,
   * and the caller ends the session `failed`, `runner_unreachable` (`queueOnPool`).
   */
  queue(session: CloudSession, agentRun: AgentRun | null): Promise<void>;
  /** Tells whoever holds the session to stop it, once its row has ended. Never throws. */
  stop(session: CloudSession): Promise<void>;
  /**
   * Why each of these `starting` sessions' start still waits (`Waiting`), by id; an id it says
   * nothing of waits for nothing. Handed only ids of sessions the caller already read as theirs to
   * see (`findSeen`, `listOwn`, or one it just started): it checks no workspace.
   */
  waiting(sessionIds: readonly string[]): Promise<ReadonlyMap<string, Waiting>>;
};

/**
 * What a use case may change on a row; a key left out stays. `hostHeaders` is what a request to
 * the host's address must carry, sealed (`SecretSealer`), written with the address it belongs to:
 * null when that address needs none.
 */
export type CloudSessionChanges = Partial<
  Pick<
    CloudSession,
    'status' | 'title' | 'hostUrl' | 'error' | 'errorCode' | 'endedAt' | 'agentRun'
  >
> & { hostHeaders?: Sealed | null };

/**
 * A session with what a request to its host must carry, still sealed: read only where the app or
 * the gateway calls the host, so the headers never ride with a session anywhere else.
 */
export type SessionWithHost = { session: CloudSession; hostHeaders: Sealed | null };

/** The app's record of its cloud sessions. Every method throws when the database does not answer. */
export type CloudSessionStore = {
  insert(session: CloudSession): Promise<void>;
  /**
   * Inserts the session with its run, in one transaction: both are written, or neither. Any answer
   * but `recorded` is the run's refusal (`RunStore.record`), and nothing was written. A throw wrote
   * nothing either, unless the database kept both and its answer was lost on the way.
   */
  insertWithRun(session: CloudSession, run: CheckedRun): Promise<RunRecording>;
  /**
   * One session by id, whoever's. For the runner's updates and the app's own follow-ups (which
   * check the workspace), never for a person's request.
   */
  find(sessionId: string): Promise<CloudSession | null>;
  /**
   * The session if `personId` sees it in `workspaceId` (`isSeenBy`): their own (one with a
   * factory included), or one of the workspace's agent runs no person owns. Else null.
   */
  findSeen(workspaceId: string, personId: string, sessionId: string): Promise<CloudSession | null>;
  /**
   * The person's own sessions on a repository in the workspace, newest first: those with no
   * origin. An agent run is not one: it is a run's conversation, listed with the runs
   * (`agentRunRecord`), though `findSeen` finds it; and a session with a factory is a request,
   * listed with the runs too, for its person alone (`isPrivateRun`).
   */
  listOwn(workspaceId: string, personId: string): Promise<CloudSession[]>;
  /** Every session the person started in the workspace, whatever its origin, newest first. */
  listOwned(workspaceId: string, personId: string): Promise<CloudSession[]>;
  /**
   * One session by id, whoever's, with its host's sealed headers: for the app's own calls to a
   * host (a follow-up) and the gateway's route to it, never for a person's request.
   */
  findWithHost(sessionId: string): Promise<SessionWithHost | null>;
  /** The sessions of these ids that the app holds, whoever's, in no order: for the gateway. */
  findMany(sessionIds: readonly string[]): Promise<CloudSession[]>;
  /**
   * Applies `changes` only if the row still has the status `expected`: a compare-and-set, so a
   * late update never overwrites an end. True when it applied.
   */
  update(
    sessionId: string,
    expected: CloudSessionStatus,
    changes: CloudSessionChanges,
  ): Promise<boolean>;
};

export type Ids = {
  /** A new unguessable id. */
  newId(): string;
};

/**
 * Signs session passes with the app's own key (`PASS_PRIVATE_KEY`), whose public half each
 * session's host is handed in `session.start`.
 */
export type PassSigner = {
  /** The pass for `claims`: a compact JWS, EdDSA, with `typ` `PASS_TYPE`. */
  sign(claims: PassClaims): Promise<string>;
};

/**
 * Signs app documents' grants (42.45, CON-213) with the app's pass key, which the session gateway
 * holds the public half of: never a pass, since a grant's `typ` and `aud` are its own.
 */
export type AppDocumentGrantSigner = {
  /** The grant for `claims`: a compact JWS, EdDSA, with `typ` `APP_DOCUMENT_GRANT_TYPE`. */
  sign(claims: AppDocumentGrantClaims): Promise<string>;
};

/**
 * Signs sandbox links' grants (42.49, CON-217) with the app's pass key, which the session gateway
 * holds the public half of: never a pass or an app document's grant, since its `typ` and `aud` are
 * its own.
 */
export type SandboxLinkGrantSigner = {
  /** The grant for `claims`: a compact JWS, EdDSA, with `typ` `SANDBOX_LINK_GRANT_TYPE`. */
  sign(claims: SandboxLinkGrantClaims): Promise<string>;
};

/**
 * Where the app keeps each session's sandbox links (`domain/sandboxLink.ts`), with the headers its
 * sandbox needs for each port sealed beside it, never riding with a link. Every method throws when
 * the database does not answer.
 */
export type SandboxLinkStore = {
  /**
   * Keeps a runner's report of a link: a new port while the session holds fewer than `max`, or a
   * port it holds already, whose address, headers and end are replaced and whose scope is kept.
   * `full` when the session holds `max` other ports, and nothing was kept.
   */
  keep(
    link: Pick<SandboxLink, 'workspaceId' | 'sessionId' | 'port' | 'url' | 'endsBy'> & {
      hostHeaders: Sealed | null;
      now: number;
    },
    max: number,
  ): Promise<'kept' | 'full'>;
  /** The session's links in the workspace, by port. */
  list(workspaceId: string, sessionId: string): Promise<SandboxLink[]>;
  /**
   * One link, whoever's, with its sandbox's sealed headers: for the gateway's route to it, never
   * for a person's request.
   */
  findWithHeaders(
    sessionId: string,
    port: number,
  ): Promise<{ link: SandboxLink; hostHeaders: Sealed | null } | null>;
  /** One link of the session, in the workspace, or null. */
  find(workspaceId: string, sessionId: string, port: number): Promise<SandboxLink | null>;
  /** Sets who may open a link, by whom and when; the link as it now is, or null for none. */
  setScope(
    workspaceId: string,
    sessionId: string,
    port: number,
    change: { scope: SandboxLinkScope; by: string; at: number },
  ): Promise<SandboxLink | null>;
};

/**
 * Where the session gateway serves a session's saved app documents: an origin of their own per
 * session (`APP_DOCUMENTS_URL`, with the session's id and its address tag), never the page's or a
 * session's gateway address. Null for an id that cannot be a host's label.
 */
export type AppDocumentOrigins = { originOf(sessionId: string): string | null };

/**
 * What a session's host said of a follow-up: `delivered` now, or `already-delivered` (the same
 * follow-up, before); `not-ready` while its run's first message is not yet sent; `not-here` when
 * the host at that address takes no follow-up for the session (it refused the pass, or runs no
 * agent run); `not-allowed` when the address is not one the deployment calls
 * (`hostAddressAllowed`), and nothing was sent; `failed` when it could not be reached in time, or
 * answered anything else.
 */
export type HostFollowUpAnswer =
  | 'delivered'
  | 'already-delivered'
  | 'not-ready'
  | 'not-here'
  | 'not-allowed'
  | 'failed';

/** How the app reaches a running session's host, at the address its runner reported. */
export type HostChannel = {
  /**
   * Sends a follow-up with a pass for its author to the session's host, if its address is one the
   * deployment calls. Never throws: a failure is `failed`.
   */
  sendFollowUp(
    session: { id: string; hostUrl: string; headers: HostHeaders },
    pass: string,
    followUp: FollowUp,
  ): Promise<HostFollowUpAnswer>;
};

/**
 * Seals and opens what the app keeps secret for a session (`SESSION_SECRETS_KEY`): a sandbox's
 * credential its runner reported. The same port as a connection's sealer, under a key of its own.
 */
export type SessionSecrets = SecretSealer;

/**
 * Where the browser reaches a session's host through the session gateway (`SESSION_GATEWAY_URL`):
 * its address for a session, or null for an id that cannot be a host's label.
 */
export type SessionGateway = { addressOf(sessionId: string): string | null };

/** Everything the cloud session use cases need. */
export type CloudSessionPorts = {
  sessions: CloudSessionStore;
  /** Whoever runs the workspace's sessions: every start, stop and option read goes through it. */
  pool: SessionPool;
  ids: Ids;
  clock: Clock;
  /** Null when the app has no pass key: then it has no runner either, and issues no pass. */
  passes: PassSigner | null;
  /** The sessions' hosts, for a follow-up to a running agent run (`sendFollowUp`). */
  hosts: HostChannel;
  /**
   * Seals what a session's host needs to be reached, as its runner reports it, and opens it for
   * the app's own calls and the gateway's. Null without a runner, whose key it is.
   */
  sessionSecrets: SessionSecrets | null;
  /**
   * The session gateway, when one is configured: a session's host is then named by its gateway
   * address wherever the app names it to a browser (its pass, its answers), never by its sandbox's.
   */
  gateway: SessionGateway | null;
  /** Hears ids, codes and causes: a start the pool could not take, say. */
  log: Log;
};

/** What sending a follow-up needs: the sessions, the time, a pass for its author, and the host. */
export type FollowUpPorts = Pick<
  CloudSessionPorts,
  'sessions' | 'clock' | 'passes' | 'hosts' | 'sessionSecrets'
>;

/** What a runner's messages need: the sessions, the time, and the sealer of a host's headers. */
export type RunnerUpdatePorts = Pick<CloudSessionPorts, 'sessions' | 'clock' | 'sessionSecrets'>;

/**
 * Where the app keeps each cloud session's record as its runner copies it out
 * (`domain/sessionRecord.ts`): the copy's state (`ConversationRecordCopy`) and where it stands
 * (`RecordCopyPoint`), the parts of the batches it holds until the seal, then the whole record, as
 * JSON text, never opened. A batch and the copy that holds it are kept in one transaction, and so
 * are a seal, the record it makes and the copy that holds it, which drops the batches. Each write
 * is a compare-and-set on the copy it was judged against, so a write judged against a copy that
 * moved keeps nothing (`moved`). A write under a lease (`lease`, its number, from a pool's runner)
 * first locks the session's lease, held at that number, in its transaction, and keeps nothing when
 * no runner holds it there (`lease-lost`), so a runner cut off by a takeover never lands a batch
 * or a seal; with none (`null`: the app's own seal, `sealUnfinished`) no lease is read. Every
 * method throws when the database does not answer.
 */
export type ConversationRecordStore = {
  /** The copy of the session's record the app holds, or null while it holds none. */
  copyOf(sessionId: string): Promise<HeldCopy | null>;
  /** The batch an unsealed copy holds at `sequence`, as it was read, or null when it holds none. */
  batchAt(sessionId: string, sequence: number): Promise<RecordBatch | null>;
  /**
   * Keeps `batch`, the next one, with `to`, the copy that holds it, in one transaction, if the
   * session's copy is still `from` (none yet, for the first batch, which makes it in the session's
   * workspace), and adds `counts`, the events and app documents the batch itself carries, to where
   * the copy stands. `moved` when the copy moved meanwhile, `lease-lost` when `lease` is no longer
   * held at that number; either way nothing was kept. Under a lease it checks the number, and that
   * the lease is held there, not the runner: its caller checks `heldBy` first. At a held number
   * the holder is fixed, since every claim and every offer for takeover moves the number on.
   */
  keepBatch(
    workspaceId: string,
    batch: RecordBatch,
    from: ConversationRecordCopy,
    to: ConversationRecordCopy,
    counts: { events: number; appDocuments: number },
    lease: number | null,
  ): Promise<'kept' | 'moved' | 'lease-lost'>;
  /** The parts of the batches the copy holds, in `sequence` order. */
  partsOf(sessionId: string): Promise<ConversationRecordPart[]>;
  /**
   * Seals `held` as `to` (sealed), with what the seal made and how, and drops its batches, in one
   * transaction, if the copy is still `held.copy`. `moved` when it moved, `lease-lost` when
   * `lease` is no longer held at that number; either way nothing changed. Under a lease it checks
   * the number, and that the lease is held there, not the runner, as `keepBatch` does.
   */
  seal(
    held: HeldCopy,
    to: ConversationRecordCopy,
    sealing: RecordSealing,
    lease: number | null,
  ): Promise<'sealed' | 'moved' | 'lease-lost'>;
  /**
   * Where the session's copy stands, for a runner that takes it over: `EMPTY_RECORD_COPY_POINT`
   * while the app holds none, null once it is sealed.
   */
  pointOf(sessionId: string): Promise<RecordCopyPoint | null>;
  /**
   * The copies the app holds unsealed of sessions with no runner lease, in every workspace: those
   * no runner will seal, for the pool's sweep.
   */
  listUnleasedUnsealed(): Promise<HeldCopy[]>;
  /**
   * Where the session's record stands in the workspace, and a sealed one's facts: never the
   * record itself, so a page told it holds the answer already costs no read of it.
   */
  recordOf(workspaceId: string, sessionId: string): Promise<SessionRecord>;
  /**
   * A sealed record as the JSON text its sealer wrote, read and handed on as it is, never parsed;
   * null when the workspace holds no sealed record of the session.
   */
  recordTextOf(workspaceId: string, sessionId: string): Promise<string | null>;
  /**
   * An MCP app document a sealed record of the session keeps beside it, by the attachment id its
   * entry names, with its bytes; null when none is kept under that id.
   */
  appDocumentOf(sessionId: string, attachmentId: string): Promise<KeptAppDocument | null>;
  /**
   * Whether a sealed record of the session, in the workspace, keeps an MCP app document under the
   * attachment id, its bytes left unread.
   */
  hasAppDocument(workspaceId: string, sessionId: string, attachmentId: string): Promise<boolean>;
};

/** A session's start, put in its pool's line to wait for a runner. */
export type QueuedStart = {
  workspaceId: string;
  sessionId: string;
  pool: string;
  harness: Harness;
  queuedAt: number;
  agentRun: AgentRun | null;
};

/**
 * The last git token a lease handed out, sealed under the session secrets key, with when it runs
 * out and the lease's number it was handed out at: what a claim made again at that number is
 * answered, rather than a token minted again. Never the token itself.
 */
export type KeptGitToken = { sealed: Sealed; number: number; expiresAt: number };

/** A git token a lease hands out, as it is kept: when it runs out, and sealed (null: not kept). */
export type GitTokenToKeep = { expiresAt: number; sealed: Sealed | null };

/**
 * What a runner's claim of a lease it was offered comes to. A claim is the one read of the agent
 * run the start was queued with (`agentRun`, null for a person's session), of the git token the
 * lease keeps (`gitToken`), and of the session's sealed relay token (`relayTokenSealed`): no other
 * read of a lease reads any of them.
 */
export type ClaimResult =
  | {
      kind: 'claimed';
      lease: RunnerLease;
      copy: RecordCopyPoint | null; // null: the record is sealed already
      agentRun: AgentRun | null;
      gitToken: KeptGitToken | null;
      relayTokenSealed: Sealed | null;
    }
  | { kind: 'taken' } // another runner was first, the number moved, or its workspace has no free slot
  | { kind: 'gone' }; // no lease: the session ended and was released, or was never queued

/**
 * Where the app keeps the runner leases of its pools and the runners that last asked them for
 * work (`domain/runnerLease.ts`; "Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38). A claim,
 * a holder's changes and the sweep's are compare-and-sets on a lease's `number` (the sweep's on the
 * expiry it read too), which moves on with every claim and every offer for takeover, so a change
 * made at a number the lease left changes nothing; putting a start in line, offering work and a
 * person's stop are not. Times are whole seconds since the epoch. Every method throws when the
 * database does not answer.
 */
export type RunnerLeaseStore = {
  queue(start: QueuedStart): Promise<void>;
  noteRunner(runner: {
    runnerId: string;
    pool: string;
    harnesses: Harness[];
    slots: number;
    takeovers: boolean;
    at: number;
  }): Promise<void>;
  onlineRunners(
    pool: string,
    since: number,
  ): Promise<Array<{ runnerId: string; harnesses: Harness[]; takeovers: boolean }>>;
  /** This runner's next work: a stop it wasn't told yet, else a takeover (only if it takes them), else the oldest start it can run within its workspace's cap (its live slots and its starts offered within `OFFER_HOLD_SECONDS`); marks it told or offered. */
  nextWork(
    query: WorkQuery,
    pool: string,
    now: number,
    settings: PoolSettings,
  ): Promise<RunnerWork | null>;
  /**
   * Compare-and-set from `offered` to `offered + 1`, held for `settings.leaseSeconds`. The same
   * runner at `offered + 1` gets the same answer, so a claim whose answer was lost on the wire is
   * answered the lease it took, even when that claim took the workspace's last slot while the one
   * made again waited for it. A start's claim first takes its workspace's lock in the pool and is
   * `taken` when the workspace has no free slot (`settings.maxSessionsPerWorkspace`), so the cap
   * is strict; a takeover's, or a claim made again, holds its slot already. Reads the copy point
   * in the same transaction.
   */
  claim(
    sessionId: string,
    runnerId: string,
    offered: number,
    now: number,
    settings: PoolSettings,
  ): Promise<ClaimResult>;
  renew(
    sessionId: string,
    runnerId: string,
    number: number,
    now: number,
    leaseSeconds: number,
  ): Promise<RunnerLease | null>;
  heldBy(sessionId: string, runnerId: string, number: number): Promise<RunnerLease | null>;
  /**
   * Keeps the sandbox the session runs in on its lease, if the lease is held at `number`. It
   * checks the number, not the runner: its caller checks `heldBy` first. At a held number the
   * holder is fixed, since every claim and every offer for takeover moves the number on.
   */
  setSandbox(sessionId: string, number: number, sandboxId: string): Promise<boolean>;
  /**
   * Keeps the session's git pin and the token it hands out on its lease (when it runs out, and the
   * token sealed, at `number`; a token not sealed leaves none kept), if the lease is held at
   * `number`. Like `setSandbox`, it checks the number, not the runner: its caller checks `heldBy`
   * first.
   */
  pinGit(sessionId: string, number: number, pin: GitPin, token: GitTokenToKeep): Promise<boolean>;
  /**
   * Keeps the session's sealed relay token (and optional git pin) on its lease if held at
   * `number`, so a retried claim at the same number or a takeover hands out the exact same relay
   * token without minting a second one. Like `setSandbox`, it checks the number alone.
   */
  keepRelayToken(
    sessionId: string,
    number: number,
    sealed: Sealed,
    gitPin?: GitPin | null,
  ): Promise<boolean>;
  /** `asked` for a held or offered-for-takeover lease; an unheld start's lease is removed (`removed`); `none` when there is none. */
  askStop(sessionId: string): Promise<'asked' | 'removed' | 'none'>;
  release(sessionId: string, runnerId: string, number: number): Promise<boolean>;
  /**
   * The sweep's offer for takeover: moves a lease held at `number` that runs out at `expiresAt`,
   * as the sweep read it, on to `number + 1`, unheld, a takeover. False when it was not held
   * there, or a renewal moved its expiry since, and nothing changed.
   */
  offerTakeover(sessionId: string, number: number, expiresAt: number | null): Promise<boolean>;
  /**
   * The sweep's removal of a lease at `number` that runs out at `expiresAt` (none while unheld),
   * as the sweep read it. False when the number moved, a renewal moved its expiry since, or it is
   * gone, and nothing changed.
   */
  remove(sessionId: string, number: number, expiresAt: number | null): Promise<boolean>;
  ofPool(pool: string): Promise<RunnerLease[]>;
  /**
   * Every `starting` or `running` session with no lease, in every workspace and pool, oldest
   * first: a start not put in line yet (or never), or a session whose lease went without its end
   * being written, for the pool's sweep.
   */
  unleasedLive(): Promise<CloudSession[]>;
  liveSlots(workspaceId: string, pool: string): Promise<number>; // takesSlot, counted in SQL
  waiting(
    sessionIds: readonly string[],
    now: number,
    settings: PoolSettings,
  ): Promise<ReadonlyMap<string, Waiting>>;
  forgetRunners(askedBefore: number): Promise<number>;
};

/** What reading a workspace's model key for a harness came to. */
export type ModelKeyRead =
  | { kind: 'ok'; key: string }
  | { kind: 'not_set' }
  | { kind: 'unavailable' };

/**
 * A workspace's model keys, one per harness (`createModelKeys` in `application/modelKeys.ts`
 * implements it). A key is a secret: never logged, answered to a person or kept in a record.
 */
export type ModelKeyReader = {
  /** The workspace's key for the harness, or null when it has none. */
  keyFor(workspaceId: string, harness: Harness): Promise<string | null>;
  /** The harnesses the workspace has a key for. */
  harnessesWithKeys(workspaceId: string): Promise<Harness[]>;
};

/**
 * Opens a workspace's model key for a harness, telling a missing key apart from one that cannot
 * be opened (`createModelKeys` implements it).
 */
export type RelayModelKeyReader = {
  readKeyFor(workspaceId: string, harness: Harness): Promise<ModelKeyRead>;
};

/** What listing the repositories a workspace's GitHub installations cover came to. */
export type CoveredRepositories =
  | { kind: 'ok'; repositories: Repository[] }
  | { kind: 'unavailable' };

/** The repositories a workspace's GitHub installations cover, as GitHub says now (`sessionGitTokens` implements it). */
export type SessionRepositories = {
  covered(workspaceId: string): Promise<CoveredRepositories>;
};

/** What pinning a session's repository came to. */
export type GitPinAnswer =
  | { kind: 'ok'; pin: GitPin }
  | { kind: 'not-covered' }
  | { kind: 'unavailable' };

/**
 * What minting a session's git token came to. The token is a secret: never logged or kept.
 */
export type SessionTokenOutcome =
  | { kind: 'minted'; token: string; expiresAt: number; workflows: boolean }
  | {
      kind: 'refused';
      why:
        | 'not-covered'
        | 'installation-gone'
        | 'refused'
        | 'not-as-asked'
        | 'not-configured'
        | 'installation-not-found';
    }
  | { kind: 'unavailable' };

/**
 * A session's git token, narrowed to its one repository (`sessionGitTokens` implements it): `pin`
 * finds the installation and the repository once, when the session's lease is first claimed, and
 * `mint` makes a token for that pin, at the claim and again before one runs out.
 */
export type SessionGitTokens = {
  pin(workspaceId: string, repository: Repository): Promise<GitPinAnswer>;
  mint(workspaceId: string, pin: GitPin): Promise<SessionTokenOutcome>;
};

/**
 * A session's git token for the relay (`sessionGitTokens` implements it): adds `ownsInstallation`
 * so a cached sealed token is refused as soon as the workspace disconnects its GitHub installation.
 */
export type RelayGitTokens = SessionGitTokens & {
  ownsInstallation(workspaceId: string, installationId: number): Promise<boolean>;
};

/**
 * What the shared pool's use cases need (`runnerPool.ts`; "Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38): the leases,
 * the sessions they run, their records and sandbox links, the time, the pool's settings, the
 * sealer of a host's headers, a log that hears ids and causes, how an app document's bytes are hashed,
 * and how this copy's held polls are woken.
 */
export type PoolPorts = {
  leases: RunnerLeaseStore;
  sessions: CloudSessionStore;
  records: ConversationRecordStore;
  links: SandboxLinkStore;
  clock: Clock;
  settings: PoolSettings;
  sessionSecrets: SessionSecrets | null;
  log: Log;
  /** The SHA-256 of `bytes`, in lowercase hex: how an app document's bytes are checked. */
  sha256: (bytes: Uint8Array) => string;
  /**
   * Wakes this copy's held polls at once, on every change of the pool this copy makes (a start put
   * in line, a stop asked, a takeover offered): the runner's long poll waits on it, and looks again
   * at least every second besides, for the changes other copies make.
   */
  wake: () => void;
};

/**
 * What keeping a session's record as its runner copies it out needs: the sessions (whose runner
 * a record's messages must come from), where records are kept, the time, and a log that hears
 * ids, numbers and the reasons the protocol's rules give, never what a record holds.
 */
export type RecordCopyPorts = Pick<CloudSessionPorts, 'sessions' | 'clock'> & {
  records: ConversationRecordStore;
  log: Log;
  /** The SHA-256 of `bytes`, in lowercase hex: how an app document's bytes are checked. */
  sha256: (bytes: Uint8Array) => string;
};

/** What reading a session's record needs: the sessions the caller sees, and their records. */
export type SessionRecordPorts = Pick<CloudSessionPorts, 'sessions'> & {
  records: ConversationRecordStore;
};

/**
 * What handing a page a saved app document's address needs (42.45, CON-213): the sessions the
 * caller sees, whether their records keep the document, the time, and, when the deployment serves
 * app documents (`APP_DOCUMENTS_URL` and a pass key), where and with what grant.
 */
export type AppDocumentAddressPorts = Pick<CloudSessionPorts, 'sessions' | 'clock'> & {
  records: Pick<ConversationRecordStore, 'hasAppDocument'>;
  appDocuments: { origins: AppDocumentOrigins; grants: AppDocumentGrantSigner } | null;
};

/**
 * What keeping a runner's report of a sandbox link needs (42.49, CON-217): the sessions (whose
 * runner a report must come from), where links are kept, the sealer of a sandbox's headers, the
 * time, and a log that hears ids, never a link's address or headers.
 */
export type SandboxLinkReportPorts = Pick<
  CloudSessionPorts,
  'sessions' | 'clock' | 'sessionSecrets'
> & {
  links: SandboxLinkStore;
  log: Log;
};

/**
 * What a person's sandbox link routes need (42.49, CON-217): the sessions, the links, the time,
 * and, when the deployment serves links (`SANDBOX_LINKS_URL`), where (`template`) and, with a pass
 * key, with what grant.
 */
export type SandboxLinkPorts = Pick<CloudSessionPorts, 'sessions' | 'clock'> & {
  links: SandboxLinkStore;
  sandboxLinks: { template: string; grants: SandboxLinkGrantSigner | null } | null;
};

/**
 * What the session gateway's routes need: the sessions, who is in which workspace, the opener of
 * a host's headers, and which host addresses the deployment calls (`hostAddressAllowed`), so a
 * gateway is never routed to an address the app itself would not call.
 */
export type GatewayPorts = {
  sessions: CloudSessionStore;
  membership: MembershipReader;
  sessionSecrets: SessionSecrets | null;
  addresses: HostAddressPolicy;
  /** Hears a route refused for an address the deployment does not call, by session id alone. */
  log: Log;
  /** The MCP app documents sealed records keep beside them. */
  records: Pick<ConversationRecordStore, 'appDocumentOf'>;
  /** Sessions' sandbox links, with their sandboxes' sealed headers (42.49, CON-217). */
  links: Pick<SandboxLinkStore, 'findWithHeaders'>;
};

/**
 * What starting agent runs needs: the workspace's factories, to find their teams, and what a
 * session's start needs. `log` hears why a run failed to start or an event started nothing,
 * one line each, never what the event says beyond ids, names and a failure's cause.
 */
export type AgentRunPorts = Pick<CloudSessionPorts, 'sessions' | 'pool' | 'ids' | 'clock'> & {
  factories: FactoryStore;
  /**
   * What each agent of a team names that does not resolve (`serversForRun`): a run starts only
   * when no agent has a problem.
   */
  serversForRun: (
    workspaceId: string,
    factoryId: string,
    team: AgentTeam,
  ) => Promise<{ problems: ReadonlyMap<string, readonly ServerProblem[]> }>;
  /** Where each agent run's run is recorded, as a request of the Runs pages. */
  runs: RunStore;
  log: Log;
};

/** A workspace's model key for one harness: the key sealed, never in the clear. */
export type ModelKeyRow = {
  workspaceId: string;
  harness: Harness;
  sealed: Sealed;
  /** The person's id who entered it, with no foreign key (rule 2). */
  setBy: string;
  /** Epoch seconds. */
  setAt: number;
};

/** A workspace's model keys, one per harness. */
export type ModelKeyStore = {
  list(workspaceId: string): Promise<ModelKeyRow[]>;
  get(workspaceId: string, harness: Harness): Promise<ModelKeyRow | null>;
  /** Inserts the key, or replaces the harness's. */
  set(row: ModelKeyRow): Promise<void>;
  /** Whether there was a key to remove. */
  remove(workspaceId: string, harness: Harness): Promise<boolean>;
};
