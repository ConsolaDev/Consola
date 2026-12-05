// The company's tables, each exported from here so `drizzle-kit generate` finds it
// (drizzle.config.ts).
//
// Every table carries a not-null `workspace_id`, the workspace's id (accounts' `organization`),
// but `pool_runner`, a runner of a pool that serves every workspace (`WORKSPACE_FREE_TABLES` in
// `src/rules.test.ts`). A person is a column holding their id, never a copy of their account. No
// foreign key leaves these tables: a workspace and its members are accounts', read through
// `MembershipReader`.

import { sql } from 'drizzle-orm';
import type { SQLWrapper } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { HARNESSES } from '@consola/runner-protocol';
import type { Harness } from '@consola/runner-protocol';
import type { CellFailureCode, CloudSessionStatus } from '../../domain/cloudSession.js';
import type { FactorySource } from '../../domain/factory.js';
import { SHARED_POOL } from '../../domain/runnerLease.js';
import { SANDBOX_LINK_SCOPES } from '../../domain/sandboxLink.js';
import type { SandboxLinkScope } from '../../domain/sandboxLink.js';
import type { Sealed } from '../../domain/slack.js';
import { RECORD_SEALERS } from '../../domain/sessionRecord.js';
import type { RecordSealer } from '../../domain/sessionRecord.js';
import { APPROVAL_DECISIONS } from '../../domain/runApproval.js';
import type { ApprovalDecision } from '../../domain/runApproval.js';
import { PHASES, RUN_KINDS, RUN_STATUSES, RUN_TRIGGERS, WAITING_ON } from '../../domain/run.js';
import type {
  Phase,
  RequestFacts,
  RunItem,
  RunKind,
  RunStatus,
  RunTrigger,
  StepRecord,
  WaitingOn,
} from '../../domain/run.js';

/**
 * A workspace's teams (`domain/team.ts`). Names are unique in a workspace whatever their case,
 * and each workspace has exactly one first team (`is_first`), made in the transaction that makes
 * the workspace (`openWorkspace`) and never deleted. The company gives a team its id.
 */
export const teams = pgTable(
  'team',
  {
    teamId: text('team_id').primaryKey().default(sql`gen_random_uuid()::text`),
    workspaceId: text('workspace_id').notNull(),
    name: text('name').notNull(),
    isFirst: boolean('is_first').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // What a team member's row points at, so a member is always in a team of their workspace.
    unique('team_workspace_id_team_id_unique').on(table.workspaceId, table.teamId),
    uniqueIndex('team_name_unique').on(table.workspaceId, sql`lower(${table.name})`),
    uniqueIndex('team_first_unique').on(table.workspaceId).where(sql`${table.isFirst}`),
  ],
);

/**
 * Who is in each team, by id. A row points at its team through both ids, so a place is always in
 * a team of its own workspace, and deleting a team takes its rows too. Whether the person is a
 * member of the workspace is asked of `MembershipReader` before a row is written, since no
 * foreign key reaches accounts' `member`.
 */
export const teamMembers = pgTable(
  'team_member',
  {
    workspaceId: text('workspace_id').notNull(),
    teamId: text('team_id').notNull(),
    personId: text('person_id').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.teamId, table.personId] }),
    // Named here, since the names drizzle makes up are past Postgres's 63 characters.
    foreignKey({
      name: 'team_member_team_fk',
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [teams.workspaceId, teams.teamId],
    }).onDelete('cascade'),
  ],
);

/**
 * The teams an invitation holds a place in for its invitee, by id: a row becomes a `team_member`
 * row when the invitation is accepted. `invitation_id` is accounts' invitation, so no foreign key
 * reaches it (rule 2); the team is pointed at through both ids, so a held place is always in a
 * team of its own workspace, and deleting the team takes the hold too.
 */
export const invitationTeams = pgTable(
  'invitation_team',
  {
    workspaceId: text('workspace_id').notNull(),
    invitationId: text('invitation_id').notNull(),
    teamId: text('team_id').notNull(),
    heldAt: timestamp('held_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.invitationId, table.teamId] }),
    foreignKey({
      name: 'invitation_team_team_fk',
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [teams.workspaceId, teams.teamId],
    }).onDelete('cascade'),
  ],
);

/**
 * A workspace's factories (`domain/factory.ts`), each owned by one of its teams: the team is
 * pointed at through both ids, so it is always a team of the factory's own workspace, and a team
 * that owns a factory cannot be deleted. Names are unique in a workspace whatever their case.
 * `latest_version` is the number of its latest version, which a save moves by a compare-and-set.
 * The app gives a factory its id. `source` says where its files come from: `stored`, here.
 */
export const factories = pgTable(
  'factory',
  {
    factoryId: text('factory_id').primaryKey().default(sql`gen_random_uuid()::text`),
    workspaceId: text('workspace_id').notNull(),
    teamId: text('team_id').notNull(),
    name: text('name').notNull(),
    source: text('source').$type<FactorySource['kind']>().notNull().default('stored'),
    latestVersion: integer('latest_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // What a version's row points at, so a version is always of a factory of its workspace.
    unique('factory_workspace_id_factory_id_unique').on(table.workspaceId, table.factoryId),
    uniqueIndex('factory_name_unique').on(table.workspaceId, sql`lower(${table.name})`),
    // No action on delete: a team that owns a factory stays.
    foreignKey({
      name: 'factory_team_fk',
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [teams.workspaceId, teams.teamId],
    }),
  ],
);

/**
 * Each version of a factory's files: who saved it, by id, and when. Versions are numbered
 * from 1, the blank version a factory is made with, and are never changed once saved.
 */
export const factoryVersions = pgTable(
  'factory_version',
  {
    workspaceId: text('workspace_id').notNull(),
    factoryId: text('factory_id').notNull(),
    version: integer('version').notNull(),
    savedBy: text('saved_by_person_id').notNull(),
    savedAt: timestamp('saved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.factoryId, table.version] }),
    foreignKey({
      name: 'factory_version_factory_fk',
      columns: [table.workspaceId, table.factoryId],
      foreignColumns: [factories.workspaceId, factories.factoryId],
    }).onDelete('cascade'),
  ],
);

/** The files of each version, a row each: its path inside the factory's folder and its text. */
export const factoryFiles = pgTable(
  'factory_file',
  {
    workspaceId: text('workspace_id').notNull(),
    factoryId: text('factory_id').notNull(),
    version: integer('version').notNull(),
    path: text('path').notNull(),
    content: text('content').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.factoryId, table.version, table.path] }),
    foreignKey({
      name: 'factory_file_version_fk',
      columns: [table.workspaceId, table.factoryId, table.version],
      foreignColumns: [
        factoryVersions.workspaceId,
        factoryVersions.factoryId,
        factoryVersions.version,
      ],
    }).onDelete('cascade'),
  ],
);

/** A run's time, to the millisecond, as runners write it: a cursor holding one finds it again. */
const runTime = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

/** `column in (…)`, for a check: the words are the domain's own constants, written as literals. */
const oneOf = (column: SQLWrapper, words: readonly string[]) =>
  sql`${column} in (${sql.raw(words.map((word) => `'${word}'`).join(', '))})`;

/**
 * A workspace's runs (`domain/run.ts`), each as its runner last recorded it, keyed by the
 * runner's id. A run points at the version of its factory it ran, so its factory and version are
 * always the workspace's own. A run a request started points at the request through the
 * request's factory too, so a child is always of its request's factory, and whoever sees the
 * child sees the request. `title` and `phase` are the app's, stored when the run is recorded so
 * the list filters, searches and counts by them; a request's phase rolls up its children's. The
 * item, the steps and a request's facts are JSON; a request's text, which only its page reads, is
 * a column of its own. The checks hold the domain's rules on the row as a backstop to
 * `checkRun`.
 */
export const runs = pgTable(
  'run',
  {
    workspaceId: text('workspace_id').notNull(),
    runId: text('run_id').notNull(),
    factoryId: text('factory_id').notNull(),
    factoryVersion: integer('factory_version').notNull(),
    parentRunId: text('parent_run_id'),
    parentMove: integer('parent_move'),
    kind: text('kind').$type<RunKind>().notNull(),
    automation: text('automation'),
    title: text('title').notNull(),
    status: text('status').$type<RunStatus>().notNull(),
    waitingOn: text('waiting_on').$type<WaitingOn>(),
    phase: text('phase').$type<Phase>().notNull(),
    trigger: text('trigger').$type<RunTrigger>().notNull(),
    triggerDetail: text('trigger_detail'),
    startedBy: text('started_by_person_id'),
    item: jsonb('item').$type<RunItem>(),
    runner: text('runner').notNull(),
    steps: jsonb('steps').$type<StepRecord[]>().notNull(),
    request: jsonb('request').$type<RequestFacts>(),
    requestText: text('request_text'),
    /** The cloud session holding a request's conversation with its orchestrator. */
    conversationSessionId: text('conversation_session_id'),
    summary: text('summary'),
    error: text('error'),
    costUsd: doublePrecision('cost_usd'),
    createdAt: runTime('created_at').notNull(),
    startedAt: runTime('started_at'),
    finishedAt: runTime('finished_at'),
    updatedAt: runTime('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.runId] }),
    // What a child's row points at, so a child is always of its request's factory.
    unique('run_factory_run_unique').on(table.workspaceId, table.factoryId, table.runId),
    foreignKey({
      name: 'run_factory_version_fk',
      columns: [table.workspaceId, table.factoryId, table.factoryVersion],
      foreignColumns: [
        factoryVersions.workspaceId,
        factoryVersions.factoryId,
        factoryVersions.version,
      ],
    }),
    foreignKey({
      name: 'run_parent_fk',
      columns: [table.workspaceId, table.factoryId, table.parentRunId],
      foreignColumns: [table.workspaceId, table.factoryId, table.runId],
    }),
    // The list: a workspace's top-level runs, newest first.
    index('run_list_idx')
      .on(table.workspaceId, table.createdAt.desc(), table.runId.desc())
      .where(sql`${table.parentRunId} is null`),
    // A request's runs, in the order it started them.
    index('run_children_idx')
      .on(table.workspaceId, table.parentRunId, table.parentMove)
      .where(sql`${table.parentRunId} is not null`),
    check('run_kind_check', oneOf(table.kind, RUN_KINDS)),
    check('run_status_check', oneOf(table.status, RUN_STATUSES)),
    check('run_phase_check', oneOf(table.phase, PHASES)),
    check('run_trigger_check', oneOf(table.trigger, RUN_TRIGGERS)),
    check(
      'run_waiting_on_check',
      sql`(${table.status} = 'waiting') = (${table.waitingOn} is not null) and (${table.waitingOn} is null or ${oneOf(table.waitingOn, WAITING_ON)})`,
    ),
    check(
      'run_request_check',
      sql`(${table.kind} = 'request') = (${table.automation} is null) and (${table.kind} = 'request') = (${table.request} is not null) and (${table.kind} = 'request') = (${table.requestText} is not null)`,
    ),
    check(
      'run_parent_check',
      sql`(${table.parentRunId} is null) = (${table.parentMove} is null) and (${table.parentRunId} is null or ${table.kind} = 'automation')`,
    ),
    check(
      'run_conversation_check',
      sql`${table.conversationSessionId} is null or ${table.kind} = 'request'`,
    ),
  ],
);

/**
 * The answers people gave runs waiting for approval (`domain/runApproval.ts`): one per run and
 * factory version, the first given, by id. The app records an answer and never changes
 * the run for it: its runner acts on it. An answer goes with its run.
 */
export const runApprovals = pgTable(
  'run_approval',
  {
    workspaceId: text('workspace_id').notNull(),
    runId: text('run_id').notNull(),
    version: integer('version').notNull(),
    decision: text('decision').$type<ApprovalDecision>().notNull(),
    personId: text('person_id').notNull(),
    answeredAt: timestamp('answered_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.runId, table.version] }),
    foreignKey({
      name: 'run_approval_run_fk',
      columns: [table.workspaceId, table.runId],
      foreignColumns: [runs.workspaceId, runs.runId],
    }).onDelete('cascade'),
    check('run_approval_decision_check', oneOf(table.decision, APPROVAL_DECISIONS)),
  ],
);

/**
 * A cloud session: a person's, or an agent run an automation started, which has no `person_id`
 * and has its `origin`. `repository` is null for an agent run of a factory that names none. `error` is a message a runner reported and `error_code` a code the
 * cell decided (`CELL_FAILURE_CODES`); a failure has one of them. `runner_id` is null for an agent
 * run no runner took. `origin` and `agent_run` (the runner's last report) are JSON as text, not
 * `json` or `jsonb`, which refuse a `\u0000` escape that a pull request's title or an agent's
 * summary can hold.
 * `host_headers` is what a request to `host_url` must carry to reach the host through its sandbox's
 * provider (a locked sandbox's credential, as its runner reported it), sealed under
 * `SESSION_SECRETS_KEY` as the JSON of its headers; null when it needs none.
 */
export const cloudSessions = pgTable(
  'cloud_session',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    personId: text('person_id'),
    repository: text('repository'),
    harness: text('harness').notNull(),
    status: text('status').$type<CloudSessionStatus>().notNull(),
    title: text('title'),
    hostUrl: text('host_url'),
    hostHeaders: text('host_headers').$type<Sealed>(),
    error: text('error'),
    errorCode: text('error_code').$type<CellFailureCode>(),
    runnerId: text('runner_id'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    endedAt: bigint('ended_at', { mode: 'number' }),
    origin: text('origin'),
    agentRun: text('agent_run'),
  },
  (table) => [
    index('cloud_session_owner').on(table.workspaceId, table.personId, table.createdAt),
    index('cloud_session_workspace').on(table.workspaceId, table.createdAt),
    // The pool's sweep reads the live sessions with no lease, oldest first, every few seconds.
    index('cloud_session_live_idx')
      .on(table.createdAt, table.id)
      .where(sql`${table.status} in ('starting', 'running')`),
  ],
);

/**
 * A person's cloud session's sandbox links (42.49, CON-217; `domain/sandboxLink.ts`), one row per
 * port its runner exposed, made from the runner's report and gone with the session. `url` is the
 * sandbox's address for the port and `host_headers` the credential a request there needs, sealed
 * under `SESSION_SECRETS_KEY` as `cloud_session.host_headers` is; neither ever reaches a browser.
 * `scope` is who may open it, which only the session's person changes (`scope_changed_by`, their id
 * alone, with no foreign key: rule 2). `ends_by` is when the sandbox ends at the latest, its
 * runner's cap; a link ends with its session, sooner when the session does.
 */
export const cloudSessionLinks = pgTable(
  'cloud_session_link',
  {
    workspaceId: text('workspace_id').notNull(),
    sessionId: text('session_id').notNull(),
    port: integer('port').notNull(),
    url: text('url').notNull(),
    hostHeaders: text('host_headers').$type<Sealed>(),
    endsBy: bigint('ends_by', { mode: 'number' }).notNull(),
    scope: text('scope').$type<SandboxLinkScope>().notNull().default('person'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    scopeChangedAt: bigint('scope_changed_at', { mode: 'number' }),
    scopeChangedBy: text('scope_changed_by'),
  },
  (table) => [
    primaryKey({ name: 'cloud_session_link_pk', columns: [table.sessionId, table.port] }),
    foreignKey({
      name: 'cloud_session_link_session_fk',
      columns: [table.sessionId],
      foreignColumns: [cloudSessions.id],
    }).onDelete('cascade'),
    check('cloud_session_link_port_check', sql`${table.port} between 1 and 65535`),
    check('cloud_session_link_scope_check', oneOf(table.scope, SANDBOX_LINK_SCOPES)),
    check(
      'cloud_session_link_scope_change_check',
      sql`(${table.scopeChangedAt} is null) = (${table.scopeChangedBy} is null)`,
    ),
  ],
);

/**
 * What the app holds of each cloud session's record as its runner copies it out
 * (`domain/sessionRecord.ts`; `packages/runner-protocol/AGENTS.md`, "Copying a record out"), one
 * row per session, made with its first batch and gone with the session. `held`, `bytes` and
 * `sealed` are the copy the next message is judged against (`ConversationRecordCopy`);
 * `events_held` and `documents_held` count the events and app documents its batches held, which,
 * with `held` and `bytes`, say where the copy stands (`RecordCopyPoint`) to a runner that takes the
 * session over. Once it is
 * sealed: who sealed it (`sealed_by`), why the app refused it if it did (`refusal`), and the record
 * as the JSON text its sealer wrote (`record`, with the app documents it leaves out in
 * `dropped_app_documents`), or why its parts could not be put together (`unreadable`). Text, never
 * `json` or `jsonb`, which refuse the `\u0000` escape an event can hold; the app never opens it.
 */
export const conversationRecords = pgTable(
  'conversation_record',
  {
    workspaceId: text('workspace_id').notNull(),
    sessionId: text('session_id').primaryKey(),
    held: integer('held').notNull(),
    bytes: integer('bytes').notNull(),
    eventsHeld: integer('events_held').notNull().default(0),
    documentsHeld: integer('documents_held').notNull().default(0),
    sealed: boolean('sealed').notNull().default(false),
    sealedBy: text('sealed_by').$type<RecordSealer>(),
    refusal: text('refusal'),
    record: text('record'),
    droppedAppDocuments: text('dropped_app_documents'),
    unreadable: text('unreadable'),
  },
  (table) => [
    // What a batch's row points at, so a batch is always of a record of its own workspace.
    unique('conversation_record_workspace_session_unique').on(table.workspaceId, table.sessionId),
    foreignKey({
      name: 'conversation_record_session_fk',
      columns: [table.sessionId],
      foreignColumns: [cloudSessions.id],
    }).onDelete('cascade'),
    // A runner's `hello` looks for the records no runner will seal.
    index('conversation_record_unsealed_idx').on(table.workspaceId).where(sql`not ${table.sealed}`),
    check('conversation_record_copy_check', sql`${table.held} >= 1 and ${table.bytes} >= 0`),
    check(
      'conversation_record_sealed_by_check',
      sql`${table.sealed} = (${table.sealedBy} is not null) and (${table.sealedBy} is null or ${oneOf(table.sealedBy, RECORD_SEALERS)}) and (${table.refusal} is null or ${table.sealedBy} = 'consola')`,
    ),
    check(
      'conversation_record_outcome_check',
      sql`(${table.sealed} or (${table.record} is null and ${table.unreadable} is null)) and (not ${table.sealed} or ((${table.record} is null) <> (${table.unreadable} is null))) and ((${table.record} is null) = (${table.droppedAppDocuments} is null))`,
    ),
  ],
);

/** Bytes as Postgres keeps them, which a `text` column cannot: an MCP app's document may hold NUL. */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => 'bytea',
});

/**
 * The bytes of the MCP app documents a sealed record keeps beside it (42.46, CON-214), one row per
 * distinct document (`sha256`) of the record, however many of its entries name it: t3 saves a
 * fresh document under a new id on every call of an app's tool, so an app called often has many
 * entries of the same bytes. `content` is the document's bytes and `bytes` their length, kept only
 * once they were checked against the entries that name them. Written with the seal, at most
 * `CONVERSATION_RECORD_APP_DOCUMENT_CONTENTS_KEPT_MAX` a record, and gone with the record and its
 * session.
 */
export const conversationRecordAppDocumentContents = pgTable(
  'conversation_record_app_document_content',
  {
    workspaceId: text('workspace_id').notNull(),
    sessionId: text('session_id').notNull(),
    sha256: text('sha256').notNull(),
    bytes: integer('bytes').notNull(),
    content: bytea('content').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.sha256] }),
    unique('conversation_record_app_document_content_workspace_unique').on(
      table.workspaceId,
      table.sessionId,
      table.sha256,
    ),
    foreignKey({
      name: 'conversation_record_app_document_content_record_fk',
      columns: [table.workspaceId, table.sessionId],
      foreignColumns: [conversationRecords.workspaceId, conversationRecords.sessionId],
    }).onDelete('cascade'),
    check(
      'conversation_record_app_document_content_bytes_check',
      sql`${table.bytes} = octet_length(${table.content}) and ${table.sha256} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

/**
 * The MCP app documents a sealed record keeps beside it (42.46, CON-214), one row per entry its
 * `appDocuments` names (`attachment_id`, the policy the tool declared, `csp`, as JSON text, null for
 * none), each referring to its bytes by their hash (`conversation_record_app_document_content`).
 * Written with the seal, at most `CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX` a record, gone with
 * its bytes, the record and its session, and served to the session gateway alone
 * (`GET /api/gateway/sessions/{sessionId}/app-documents/{attachmentId}`).
 */
export const conversationRecordAppDocuments = pgTable(
  'conversation_record_app_document',
  {
    workspaceId: text('workspace_id').notNull(),
    sessionId: text('session_id').notNull(),
    attachmentId: text('attachment_id').notNull(),
    sha256: text('sha256').notNull(),
    csp: text('csp'),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.attachmentId] }),
    foreignKey({
      name: 'conversation_record_app_document_content_fk',
      columns: [table.workspaceId, table.sessionId, table.sha256],
      foreignColumns: [
        conversationRecordAppDocumentContents.workspaceId,
        conversationRecordAppDocumentContents.sessionId,
        conversationRecordAppDocumentContents.sha256,
      ],
    }).onDelete('cascade'),
  ],
);

/**
 * The part each batch of an unsealed record carried (`ConversationRecordPart`), as the JSON text
 * the runner's batch was read into, kept until the record is sealed and put together, which drops
 * them: a repeat to a sealed record is acknowledged without being compared.
 */
export const conversationRecordBatches = pgTable(
  'conversation_record_batch',
  {
    workspaceId: text('workspace_id').notNull(),
    sessionId: text('session_id').notNull(),
    sequence: integer('sequence').notNull(),
    part: text('part').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.sequence] }),
    foreignKey({
      name: 'conversation_record_batch_record_fk',
      columns: [table.workspaceId, table.sessionId],
      foreignColumns: [conversationRecords.workspaceId, conversationRecords.sessionId],
    }).onDelete('cascade'),
  ],
);

/**
 * A session's runner lease (`domain/runnerLease.ts`): the right of one runner of a pool to run the
 * session, and the line its start waits in before one takes it, one row per session, made as the
 * start is queued and gone with the session. A runner claims it by a compare-and-set on `number`,
 * which moves on with every claim and every offer for takeover, so at a held number the holder is
 * fixed. `runner_id` and `expires_at` are null while it waits or is offered for takeover
 * (`takeover`, which stays once claimed). The git pin is the installation and repository the
 * session's git token is minted for. `agent_run` is the `AgentRun` as JSON text, as
 * `cloud_session.origin` is. Times are whole seconds since the epoch. See "Cloud · Design: Shared
 * runner pools", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
 */
export const runnerLeases = pgTable(
  'runner_lease',
  {
    workspaceId: text('workspace_id').notNull(),
    sessionId: text('session_id').primaryKey(),
    pool: text('pool').notNull().default(SHARED_POOL),
    harness: text('harness').$type<Harness>().notNull(),
    number: integer('number').notNull().default(0),
    runnerId: text('runner_id'),
    expiresAt: bigint('expires_at', { mode: 'number' }),
    renewedAt: bigint('renewed_at', { mode: 'number' }),
    takeover: boolean('takeover').notNull().default(false),
    queuedAt: bigint('queued_at', { mode: 'number' }).notNull(),
    offeredAt: bigint('offered_at', { mode: 'number' }),
    stopAsked: boolean('stop_asked').notNull().default(false),
    stopToldAt: bigint('stop_told_at', { mode: 'number' }),
    sandboxId: text('sandbox_id'),
    gitInstallationId: bigint('git_installation_id', { mode: 'number' }),
    gitRepositoryId: bigint('git_repository_id', { mode: 'number' }),
    gitTokenExpiresAt: bigint('git_token_expires_at', { mode: 'number' }),
    agentRun: text('agent_run'),
  },
  (table) => [
    foreignKey({
      name: 'runner_lease_session_fk',
      columns: [table.sessionId],
      foreignColumns: [cloudSessions.id],
    }).onDelete('cascade'),
    // The line: a pool's waiting starts and offered takeovers, oldest first.
    index('runner_lease_waiting_idx')
      .on(table.pool, table.queuedAt)
      .where(sql`${table.runnerId} is null`),
    index('runner_lease_runner_idx').on(table.runnerId),
    index('runner_lease_workspace_idx').on(table.workspaceId),
    check('runner_lease_number_check', sql`${table.number} >= 0`),
    check(
      'runner_lease_held_check',
      sql`(${table.runnerId} is null) = (${table.expiresAt} is null)`,
    ),
    check(
      'runner_lease_git_pin_check',
      sql`(${table.gitInstallationId} is null) = (${table.gitRepositoryId} is null)`,
    ),
  ],
);

/**
 * A runner of a pool, as its long poll last said: the harnesses it runs (a JSON array of their
 * names, as text), its free slots, whether it takes sessions over, and when it last asked for work.
 * The shared pool serves every workspace, so its runners belong to none, and this is the one
 * company table with no `workspace_id` (`WORKSPACE_FREE_TABLES` in `src/rules.test.ts`).
 */
export const poolRunners = pgTable(
  'pool_runner',
  {
    runnerId: text('runner_id').primaryKey(),
    pool: text('pool').notNull(),
    harnesses: text('harnesses').notNull(),
    slots: integer('slots').notNull(),
    takeovers: boolean('takeovers').notNull(),
    askedAt: bigint('asked_at', { mode: 'number' }).notNull(),
  },
  (table) => [index('pool_runner_pool_asked_idx').on(table.pool, table.askedAt)],
);

/**
 * A workspace's model key for a harness: the API key its runners hand that harness's CLI, one per
 * harness. `sealed` is the v2 bound sealer's text (`<workspaceId>|model-key|<harness>`, under
 * `CONNECTION_SECRETS_KEY`), which names its own key, so there is no key id column. `set_by` is a
 * person's id and names no accounts table (rule 2); `set_at` is epoch seconds.
 */
export const workspaceModelKeys = pgTable(
  'workspace_model_key',
  {
    workspaceId: text('workspace_id').notNull(),
    harness: text('harness').$type<Harness>().notNull(),
    sealed: text('sealed').$type<Sealed>().notNull(),
    setBy: text('set_by').notNull(),
    setAt: bigint('set_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.harness] }),
    check('workspace_model_key_harness_check', oneOf(table.harness, HARNESSES)),
  ],
);
