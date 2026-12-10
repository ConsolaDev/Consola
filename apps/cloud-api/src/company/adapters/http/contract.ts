import { AGENT_TYPES } from '@consola/factory-spec';
import { AGENT_RUN_STATES, DISPATCHED_AGENT_STATUSES, HARNESSES } from '@consola/runner-protocol';
import { createRoute, z } from '@hono/zod-openapi';
import { CELL_FAILURE_CODES, CLOUD_SESSION_STATUSES } from '../../domain/cloudSession.js';
import {
  FACTORY_ALIAS_MAX,
  FACTORY_BYTES_MAX,
  FACTORY_FILES_MAX,
  FACTORY_NAME_MAX,
  FACTORY_PROBLEMS,
} from '../../domain/factory.js';
import { CONNECTION_USES } from '../../domain/factoryTemplates.js';
import { ITEM_KINDS, PHASES, RUN_STATUSES, RUN_TRIGGERS, TITLE_MAX } from '../../domain/run.js';
import { WAITING_REASONS } from '../../domain/runnerLease.js';
import { HOST_VIAS } from '../../domain/sessionGateway.js';
import { RECORD_SEALERS } from '../../domain/sessionRecord.js';
import { TEAM_NAME_MAX, TEAM_PROBLEMS } from '../../domain/team.js';
import { REQUEST_TEXT_PROBLEMS, WEB_REQUEST_TEXT_MAX } from '../../domain/webRequests.js';
import { callerFailures, changeFailures } from './caller.js';

/**
 * Company's contract: every route it serves, what each takes and every answer it gives. `app.ts`
 * registers these routes, and TypeScript checks each handler's answers against them. The app's
 * `openapi.json` is generated from them and the other parts' (`src/openapi.test.ts`), and the web
 * app's client is generated from that.
 *
 * Every route is behind `requireCaller`, so each spreads its answers (`callerFailures`) into its
 * own, and a route that changes something (POST, PUT, PATCH, DELETE) the front door's 403
 * `bad_origin` with them (`changeFailures`). A status a route answers itself as well is one answer
 * holding both its codes and the check's (`forbidden`, `conflict`), since a status holds one
 * answer.
 *
 * Answers are strict objects: the HTTP suite checks every body it gets against them, so a field
 * the contract does not name fails a test. Request bodies are checked for their shape only, never
 * for the domain's rules: `checkTeamName` names a team name's problems, whatever its schema says.
 */

const failure = <const Code extends string>(code: Code) =>
  z.strictObject({ error: z.literal(code) });

const json = <Schema extends z.ZodType>(schema: Schema, description: string) => ({
  content: { 'application/json': { schema } },
  description,
});

const body = <Schema extends z.ZodType>(schema: Schema) => ({
  body: { content: { 'application/json': { schema } }, required: true },
});

const unsupportedMediaType = json(
  failure('unsupported_media_type'),
  'The body is not JSON (`Content-Type: application/json`).',
);

/**
 * A change's 403s before it runs: the person is not a member of the workspace, or no longer
 * (`requireCaller`), or the change did not come from the web app (the front door).
 */
const CHANGE_REFUSED = changeFailures[403].content['application/json'].schema.options;
/** `requireCaller`'s 409s: no workspace active, or another than the page shows. */
const SWITCHED = callerFailures[409].content['application/json'].schema.options;

/** A route's own 400, whose `invalid_request` `requireCaller` answers too: one answer, saying both. */
const badRequest = <Schema extends z.ZodType>(schema: Schema, description: string) =>
  json(schema, `${description} Or (\`invalid_request\`): ${callerFailures[400].description}`);

/**
 * A change's own 403, as one answer with those every change can get before it runs
 * (`changeFailures`). Only changes answer a 403 of their own: a read that did would need one
 * without `bad_origin`, which the front door never answers a read.
 */
const forbidden = <Own extends z.ZodType>(own: Own, description: string) =>
  json(z.union([own, ...CHANGE_REFUSED]), `${description} Or: ${changeFailures[403].description}`);

/** A route's own 409s, as one answer with `requireCaller`'s. */
const conflict = <const Own extends readonly z.ZodType[]>(description: string, ...own: Own) =>
  json(z.union([...own, ...SWITCHED]), `${description} Or: ${callerFailures[409].description}`);

const notAllowed = forbidden(
  failure('not_allowed'),
  'The caller’s role does not manage teams (`not_allowed`).',
);
const teamNotFound = json(
  failure('team_not_found'),
  'The workspace has no team with that id, whether or not another workspace does.',
);

const TeamId = z.string().openapi({ param: { name: 'teamId', in: 'path' } });
const PersonId = z
  .string()
  .openapi({ param: { name: 'personId', in: 'path' }, description: "The person's id." });

// Teams: a workspace's, each with its members (`domain/team.ts`).

export const Team = z
  .strictObject({
    id: z.string(),
    name: z.string(),
    first: z.boolean().openapi({
      description:
        "Whether it is the workspace's first team, which every new member joins and which is never deleted.",
    }),
    memberIds: z.array(z.string()).openapi({
      description:
        'Its members’ ids, in the order they joined it: only people who are members of the workspace now.',
    }),
    invitationIds: z.array(z.string()).openapi({
      description:
        'The pending invites that put the person they invite in it, by id, in the order they were made: for owners and admins; empty for a member.',
    }),
  })
  .openapi('Team');

export const TeamList = z
  .strictObject({
    teams: z.array(Team),
    canManage: z.boolean().openapi({
      description:
        'Whether the caller may make, rename and delete teams, and choose their members.',
    }),
  })
  .openapi('TeamList', {
    description:
      'The teams the caller sees: every team for owners and admins, the ones they are in for a member.',
  });

export const TeamName = z.object({ name: z.string() }).openapi('TeamName', {
  description: `A name (trimmed, 1 to ${TEAM_NAME_MAX} characters, no control characters), unique in the workspace whatever its case.`,
});

const InvalidTeam = z
  .strictObject({ error: z.literal('invalid_team'), problems: z.array(z.enum(TEAM_PROBLEMS)) })
  .openapi('InvalidTeam', { description: 'Every problem with the name, at once.' });

const refusedName = badRequest(
  z.union([InvalidTeam, failure('invalid_request')]),
  'The rules refuse the name, or the body is not what the route takes.',
);

export const listTeams = createRoute({
  method: 'get',
  path: '/api/teams',
  summary: "The caller's workspace's teams, as the caller sees them",
  responses: {
    ...callerFailures,
    200: json(TeamList, 'The teams.'),
  },
});

export const postTeam = createRoute({
  method: 'post',
  path: '/api/teams',
  summary: 'Make a team, with nobody in it',
  request: body(TeamName),
  responses: {
    ...changeFailures,
    201: json(Team, 'The team made.'),
    400: refusedName,
    403: notAllowed,
    409: conflict(
      'Another team of the workspace has the name, in any case (`name_taken`).',
      failure('name_taken'),
    ),
    415: unsupportedMediaType,
  },
});

const teamParams = z.object({ teamId: TeamId });
const memberParams = z.object({ teamId: TeamId, personId: PersonId });

export const patchTeam = createRoute({
  method: 'patch',
  path: '/api/teams/{teamId}',
  summary: 'Rename a team, the first one included',
  request: { params: teamParams, ...body(TeamName) },
  responses: {
    ...changeFailures,
    200: json(Team, 'The team, renamed.'),
    400: refusedName,
    404: teamNotFound,
    403: notAllowed,
    409: conflict(
      'Another team of the workspace has the name, in any case (`name_taken`).',
      failure('name_taken'),
    ),
    415: unsupportedMediaType,
  },
});

export const deleteTeam = createRoute({
  method: 'delete',
  path: '/api/teams/{teamId}',
  summary: 'Delete a team, and every place in it',
  request: { params: teamParams },
  responses: {
    ...changeFailures,
    204: { description: 'The team is gone.' },
    404: teamNotFound,
    403: notAllowed,
    409: conflict(
      "The workspace's first team, which is never deleted (`first_team`), or a team that owns a factory, which is not deleted while it does (`owns_factories`).",
      failure('first_team'),
      failure('owns_factories'),
    ),
  },
});

export const putTeamMember = createRoute({
  method: 'put',
  path: '/api/teams/{teamId}/members/{personId}',
  summary: 'Make a member of the workspace a member of a team',
  description: 'Someone already in the team stays as they are.',
  request: { params: memberParams },
  responses: {
    ...changeFailures,
    200: json(Team, 'The team, with the person in it.'),
    404: teamNotFound,
    403: notAllowed,
    409: conflict(
      'The person is not a member of the workspace (`not_a_workspace_member`).',
      failure('not_a_workspace_member'),
    ),
  },
});

export const deleteTeamMember = createRoute({
  method: 'delete',
  path: '/api/teams/{teamId}/members/{personId}',
  summary: 'Take a person out of a team',
  description: 'Someone not in the team changes nothing.',
  request: { params: memberParams },
  responses: {
    ...changeFailures,
    200: json(Team, 'The team, without the person.'),
    403: notAllowed,
    404: teamNotFound,
  },
});

// Factories: a team's, its files stored here and versioned (`domain/factory.ts`).

const factoryNotFound = json(
  failure('factory_not_found'),
  'The workspace has no factory with that id that the caller sees: none, or one of a team a member is not in.',
);

const FactoryId = z.string().openapi({ param: { name: 'factoryId', in: 'path' } });
const VersionNumber = z
  .string()
  .regex(/^[1-9][0-9]{0,8}$/)
  .openapi({
    param: { name: 'version', in: 'path' },
    description:
      "A version's number: 1 for the version a factory is made with, its `factory.yml` alone.",
  });

export const FactorySource = z
  .strictObject({ kind: z.literal('stored') })
  .openapi('FactorySource', {
    description:
      "Where the factory's files come from: `stored`, saved in Consola. A GitHub repository comes later.",
  });

export const Factory = z
  .strictObject({
    id: z.string(),
    name: z.string().openapi({
      description:
        "Its name, as its latest version's `factory.yml` gives it (or as it was before a version named it), unique in the workspace whatever its case.",
    }),
    alias: z.string().openapi({
      description:
        "Its short handle, as its latest version's `factory.yml` gives it (or as Consola made it from the name before a version named it), unique in the workspace.",
    }),
    teamId: z.string().openapi({ description: 'The team that owns it.' }),
    source: FactorySource,
    latestVersion: z.number().int().openapi({
      description:
        "Its latest version's number: 1 for the `factory.yml` it is made with, and one more with each save and each rename.",
    }),
    updatedAt: z
      .string()
      .openapi({ description: 'When its latest version was saved, as an ISO 8601 time.' }),
    starredAt: z.string().nullable().openapi({
      description:
        'When the caller starred it, as an ISO 8601 time, or null when they have not: stars are each person’s own.',
    }),
  })
  .openapi('Factory');

export const FactoryList = z.strictObject({ factories: z.array(Factory) }).openapi('FactoryList', {
  description:
    'The factories the caller sees, by name: every factory for owners and admins, the factories of the teams they are in for a member.',
});

export const FactoryFile = z
  .strictObject({
    path: z.string().openapi({
      description:
        "Its path inside the factory's folder, an agent team's: `factory.yml`, `agents/<name>/agent.md`, `automations/<name>/automation.md`, `skills/<name>/…`.",
    }),
    content: z.string().openapi({ description: 'Its text.' }),
  })
  .openapi('FactoryFile');

export const FactoryVersion = z
  .strictObject({
    factoryId: z.string(),
    version: z.number().int(),
    savedAt: z.string().openapi({ description: 'When it was saved, as an ISO 8601 time.' }),
    savedBy: z.string().openapi({ description: 'The id of the person who saved it.' }),
    files: z.array(FactoryFile).openapi({ description: 'Its files, by path.' }),
  })
  .openapi('FactoryVersion', { description: "One version of a factory's files, as saved." });

export const FactoryWithFiles = z
  .strictObject({ factory: Factory, version: FactoryVersion })
  .openapi('FactoryWithFiles', {
    description: 'A factory, and its latest version with its files.',
  });

const FactoryIssue = z
  .strictObject({
    message: z.string(),
    file: z.string().optional().openapi({
      description: 'The file the problem is in; absent for a problem with the set as a whole.',
    }),
    path: z.string().openapi({
      description:
        "Where in the file, as a dotted path into its document (`repos[1]` in `factory.yml`); empty for the whole file or where the file's place has no path.",
    }),
    line: z.number().int().optional().openapi({ description: 'The line, from 1, when known.' }),
    automation: z
      .string()
      .optional()
      .openapi({ description: 'The automation the problem belongs to, when it has a name.' }),
    cause: z.string().optional().openapi({
      description:
        "The file (or skill's folder) whose own problems this one only shows through, where it names one: the problem is counted there.",
    }),
  })
  .openapi('FactoryIssue', {
    description:
      "A problem with the files, as factory-spec's agent team check (`checkAgentTeamFiles`) words it.",
  });

export const SavedFactoryVersion = z
  .strictObject({ version: FactoryVersion })
  .openapi('SavedFactoryVersion', { description: 'The version saved.' });

const InvalidFactory = z
  .strictObject({
    error: z.literal('invalid_factory'),
    problems: z.array(z.enum(FACTORY_PROBLEMS)),
  })
  .openapi('InvalidFactory', {
    description:
      'Every problem with the name (`name_…`) and the alias (`alias_…`) sent, at once. Nothing is changed.',
  });

const InvalidFiles = z
  .strictObject({ error: z.literal('invalid_files'), issues: z.array(FactoryIssue) })
  .openapi('InvalidFiles', {
    description:
      'Files that are not an agent team factory-spec reads with no problem: every problem, each naming its file. Nothing is saved.',
  });

const NAME_RULE = `trimmed, 1 to ${FACTORY_NAME_MAX} characters, no control characters`;
const ALIAS_RULE = `trimmed, 1 to ${FACTORY_ALIAS_MAX} lowercase letters, digits, \`-\` and \`_\`, starting with a letter or a digit`;

/** A save's compare-and-set lost: a save's, or a rename's, which is one. */
const VersionMoved = z
  .strictObject({ error: z.literal('version_moved'), latestVersion: z.number().int() })
  .openapi('VersionMoved', {
    description:
      'The latest version is no longer the one the change was made from: someone saved since. Nothing is saved.',
  });

export const NewFactory = z
  .object({
    name: z.string().openapi({
      description: `Its name (${NAME_RULE}), unique in the workspace whatever its case.`,
    }),
    alias: z.string().openapi({
      description: `Its short handle (${ALIAS_RULE}), unique in the workspace. The web app suggests one from the name (factory-spec's \`suggestFactoryAlias\`).`,
    }),
    teamId: z.string().openapi({ description: 'The id of the team that owns it.' }),
  })
  .openapi('NewFactory', {
    description:
      'A new factory: its name and alias, which its first version’s `factory.yml` holds, and its team.',
  });

export const FactoryChange = z
  .object({
    name: z
      .string()
      .optional()
      .openapi({
        description: `Its new name (${NAME_RULE}), unique in the workspace whatever its case.`,
      }),
    alias: z
      .string()
      .optional()
      .openapi({ description: `Its new alias (${ALIAS_RULE}), unique in the workspace.` }),
    teamId: z
      .string()
      .optional()
      .openapi({ description: 'The id of the team that owns it from now on.' }),
  })
  .refine(
    (change) =>
      change.name !== undefined || change.alias !== undefined || change.teamId !== undefined,
  )
  .openapi('FactoryChange', {
    minProperties: 1,
    description:
      "What changes, at least one: all at once is one change, made whole or not at all. A new name or alias is saved as the factory's next version, its latest files with `factory.yml` renamed, by the caller; a move alone changes no file.",
  });

export const NewFactoryVersion = z
  .object({
    baseVersion: z.number().int().openapi({
      description:
        'The version the files were edited from, which must still be the latest: a save never undoes one it did not see.',
    }),
    files: z.array(z.object({ path: z.string(), content: z.string() })).openapi({
      description: `Every file of the new version (at most ${FACTORY_FILES_MAX}, ${FACTORY_BYTES_MAX / (1024 * 1024)} MB in all): a file left out is not in it.`,
    }),
  })
  .openapi('NewFactoryVersion');

export const listFactories = createRoute({
  method: 'get',
  path: '/api/factories',
  summary: "The caller's workspace's factories, as the caller sees them",
  responses: {
    ...callerFailures,
    200: json(FactoryList, 'The factories.'),
  },
});

export const postFactory = createRoute({
  method: 'post',
  path: '/api/factories',
  summary: 'Make a factory, owned by a team',
  description:
    'Its files are stored in Consola, and its first version holds a `factory.yml` naming it, alone. Owners and admins may make one for any team, a member for a team they are in.',
  request: body(NewFactory),
  responses: {
    ...changeFailures,
    201: json(Factory, 'The factory made.'),
    400: badRequest(
      z.union([InvalidFactory, failure('invalid_request')]),
      'The rules refuse the name or the alias, or the body is not what the route takes.',
    ),
    404: json(
      failure('team_not_found'),
      'The workspace has no team with that id that the caller sees: none, or one a member is not in.',
    ),
    409: conflict(
      'Another factory of the workspace has the name, in any case (`name_taken`), or the alias (`alias_taken`).',
      failure('name_taken'),
      failure('alias_taken'),
    ),
    415: unsupportedMediaType,
  },
});

const factoryParams = z.object({ factoryId: FactoryId });

export const getFactory = createRoute({
  method: 'get',
  path: '/api/factories/{factoryId}',
  summary: 'A factory, with its latest version’s files',
  request: { params: factoryParams },
  responses: {
    ...callerFailures,
    200: json(FactoryWithFiles, 'The factory and its latest version.'),
    404: factoryNotFound,
  },
});

export const patchFactory = createRoute({
  method: 'patch',
  path: '/api/factories/{factoryId}',
  summary: 'Rename a factory, give it another alias, or move it to another team',
  description:
    "Whoever sees the factory may rename it or change its alias: the caller saves its next version, the latest files with `factory.yml`'s `name` and `alias` changed and every other line kept, checked as any save is. Latest files that cannot be saved so (no `factory.yml` in the current version, or another problem) are refused with their problems, and nothing changes. A name and alias it has already write no version. Moving it needs the caller to see the team it moves to as well: owners and admins any team, a member a team they are in; a move alone writes no version.",
  request: { params: factoryParams, ...body(FactoryChange) },
  responses: {
    ...changeFailures,
    200: json(Factory, 'The factory, changed: with its new latest version when it was renamed.'),
    400: badRequest(
      z.union([InvalidFactory, InvalidFiles, failure('invalid_request')]),
      'The rules refuse the name or the alias (`invalid_factory`), the latest files cannot be saved with `factory.yml` renamed (`invalid_files`, each problem naming its file: fix the definition first), or the body is not what the route takes: neither a name, an alias nor a team is one.',
    ),
    404: {
      content: {
        'application/json': {
          schema: z.union([failure('factory_not_found'), failure('team_not_found')]),
        },
      },
      description:
        'The caller sees no such factory (`factory_not_found`), or no such team to move it to (`team_not_found`): none, or one a member is not in.',
    },
    409: conflict(
      'Another factory of the workspace has the name, in any case (`name_taken`), or the alias (`alias_taken`); or others kept saving the factory as it was renamed (`version_moved`).',
      failure('name_taken'),
      failure('alias_taken'),
      VersionMoved,
    ),
    415: unsupportedMediaType,
  },
});

export const putFactoryStar = createRoute({
  method: 'put',
  path: '/api/factories/{factoryId}/star',
  summary: 'Star a factory, for the caller alone',
  description:
    'A factory starred already keeps when it was first starred. Every answer about a factory says when the caller starred it (`starredAt`).',
  request: { params: factoryParams },
  responses: {
    ...changeFailures,
    204: { description: 'The factory is starred.' },
    404: factoryNotFound,
  },
});

export const deleteFactoryStar = createRoute({
  method: 'delete',
  path: '/api/factories/{factoryId}/star',
  summary: "Take the caller's star off a factory",
  description: 'A factory the caller has not starred changes nothing.',
  request: { params: factoryParams },
  responses: {
    ...changeFailures,
    204: { description: 'The factory is not starred.' },
    404: factoryNotFound,
  },
});

export const getFactoryVersion = createRoute({
  method: 'get',
  path: '/api/factories/{factoryId}/versions/{version}',
  summary: "One version of a factory's files, an earlier one or the latest",
  request: { params: z.object({ factoryId: FactoryId, version: VersionNumber }) },
  responses: {
    ...callerFailures,
    200: json(FactoryVersion, 'The version.'),
    400: badRequest(failure('invalid_request'), 'The version is not a number from 1.'),
    404: {
      content: {
        'application/json': {
          schema: z.union([failure('factory_not_found'), failure('version_not_found')]),
        },
      },
      description:
        'The caller sees no such factory (`factory_not_found`), or it has no version with that number (`version_not_found`).',
    },
  },
});

export const postFactoryVersion = createRoute({
  method: 'post',
  path: '/api/factories/{factoryId}/versions',
  summary: "Save a factory's files as its next version",
  description:
    "The files must be an agent team factory-spec's `checkAgentTeamFiles` finds no problem in (`factory.yml`, which every version holds, naming the factory; `agents/<name>/agent.md`, `automations/<name>/automation.md`, `skills/<name>/…`; a file of the old steps format is refused), and `baseVersion` must still be the latest version. The factory takes the name and alias its `factory.yml` gives, with the version. Whoever sees the factory may save it.",
  request: { params: factoryParams, ...body(NewFactoryVersion) },
  responses: {
    ...changeFailures,
    201: json(SavedFactoryVersion, 'The version saved.'),
    400: badRequest(
      z.union([InvalidFiles, failure('invalid_request')]),
      'The files are refused, each problem naming its file (`invalid_files`), or the body is not what the route takes.',
    ),
    404: factoryNotFound,
    409: conflict(
      'The factory has a newer version than the one the files were edited from (`version_moved`), or `factory.yml` gives a name (`name_taken`, in any case) or an alias (`alias_taken`) another factory of the workspace has. Nothing is saved.',
      VersionMoved,
      failure('name_taken'),
      failure('alias_taken'),
    ),
    413: json(failure('too_large'), 'The body is larger than any factory’s files can be.'),
    415: unsupportedMediaType,
  },
});

const ConnectionUse = z.enum(CONNECTION_USES).openapi('ConnectionUse', {
  description:
    'How a template uses a connection: `required`, it cannot work without it; `optional`, it works without it and does more with it; `unused`, it never uses it.',
});

export const FactoryTemplate = z
  .strictObject({
    id: z.string().openapi({ description: 'The template’s id, such as `code-review-team`.' }),
    name: z.string(),
    summary: z.string().openapi({
      description: 'One short line for a list row, such as `Reviews every pull request`.',
    }),
    description: z.string(),
    connections: z
      .strictObject({ github: ConnectionUse, slack: ConnectionUse })
      .openapi({ description: 'How the template uses each connection.' }),
    agents: z
      .array(
        z.strictObject({
          name: z.string().openapi({ description: 'Its folder’s name, as in `agents/<name>/`.' }),
          description: z.string(),
          agentType: z.enum(AGENT_TYPES),
        }),
      )
      .openapi({
        description:
          'The agents its files define, as their `agent.md` describes them: the orchestrator first, then the others in file order.',
      }),
    starts: z.array(z.strictObject({ provider: z.string(), event: z.string() })).openapi({
      description:
        'The events its enabled automations start a run on, each once, in file order, such as `github` `pull_request_opened`. Empty when only a request starts one (from Slack, or a New session).',
    }),
    files: z.array(FactoryFile).openapi({
      description:
        "Its files, by path inside a factory's folder, as the template writes them, its own `factory.yml` (naming the template) included: to merge into a factory through the ordinary save.",
    }),
  })
  .openapi('FactoryTemplate', {
    description: 'Ready-made factory files a person can start from, such as an agent team.',
  });

export const listFactoryTemplates = createRoute({
  method: 'get',
  path: '/api/factory-templates',
  summary: 'The ready-made factory files a person can start from',
  description:
    'The same for every workspace. A template’s files reach a factory only through `POST /api/factories/{factoryId}/versions`, which checks them as any other files.',
  responses: {
    ...callerFailures,
    200: json(z.array(FactoryTemplate), 'The templates.'),
  },
});

// Runs: the agent runs of each factory, each a request handed to an agent of its team, whose
// conversation is a cloud session (`domain/run.ts`). Read only: the app records runs itself, never
// over HTTP.

const iso = (what: string) => z.string().openapi({ description: `${what}, as an ISO 8601 time.` });

export const Phase = z.enum(PHASES).openapi('Phase', {
  description:
    "Consola's grouping of a run's status, which the list filters and counts by: `active` (queued, running), `needs-you` (waiting for a person's answer), `completed`, `failed` and `stopped` (cancelled).",
});

export const RunStatus = z.enum(RUN_STATUSES).openapi('RunStatus', {
  description:
    "A run's status: `queued` while its session starts, `running`, `waiting` for a person's answer, `completed`, `failed`, or `cancelled` (its session stopped before its agent said it was done).",
});

export const RunTrigger = z.enum(RUN_TRIGGERS).openapi('RunTrigger', {
  description:
    'How a run was started: on an event (a pull request’s, a Slack message), or by a person’s act in Consola (`manual`).',
});

export const RunItem = z
  .strictObject({
    url: z.string().openapi({
      description: 'Its page, an https address: for a Slack message, its permalink.',
    }),
    title: z.string().openapi({
      description:
        'Written by its author: text, never markup. For a Slack message, its first line.',
    }),
    kind: z.enum(ITEM_KINDS).nullable().openapi({
      description:
        '`pr`, or `slack`: the Slack message a request came from, with no `repo` or `number`.',
    }),
    repo: z.string().nullable().openapi({ description: '`owner/name`, when known.' }),
    number: z.number().int().nullable(),
  })
  .openapi('RunItem', {
    description: 'The pull request a run is about, or the Slack message a request came from.',
  });

export const PhaseCounts = z
  .strictObject({
    active: z.number().int(),
    'needs-you': z.number().int(),
    completed: z.number().int(),
    failed: z.number().int(),
    stopped: z.number().int(),
  })
  .openapi('PhaseCounts', { description: 'How many runs are in each phase.' });

export const RunSummary = z
  .strictObject({
    id: z.string().openapi({ description: 'Its id, which is its session’s.' }),
    title: z.string().openapi({
      description: `Its item's title, else its request's first line; for a request from the web app, the first line of the person's message. At most ${TITLE_MAX} characters, on one line.`,
    }),
    status: RunStatus,
    phase: Phase,
    factory: z
      .strictObject({ id: z.string(), name: z.string(), version: z.number().int() })
      .openapi({ description: 'Its factory, and the version of it the run started from.' }),
    teamId: z.string().openapi({ description: "The team that owns the run's factory now." }),
    trigger: RunTrigger,
    triggerDetail: z.string().nullable().openapi({
      description:
        'What the trigger was: the event (`pull_request`), how a request from Slack came (`slack_mention`, `slack_dm` or `slack_reply`), or `web`, a request a person made in Consola, which only they see.',
    }),
    startedBy: z.string().nullable().openapi({
      description:
        'The id of the person who started it, who may no longer be a member; null for a run no person started.',
    }),
    item: z.union([RunItem, z.null()]),
    runner: z.string().openapi({ description: 'Which runner ran it: `cloud` for now.' }),
    summary: z.string().nullable().openapi({ description: 'One sentence once it ends.' }),
    error: z.string().nullable(),
    costUsd: z.number().nullable().openapi({
      description: "The CLI's estimate, in dollars. Null while none was reported.",
    }),
    createdAt: iso('When it was made'),
    startedAt: iso('When it started working').nullable(),
    finishedAt: iso('When it ended').nullable(),
    updatedAt: iso('When it last changed'),
  })
  .openapi('RunSummary');

export const RunAgent = z
  .strictObject({
    name: z.string().openapi({ description: 'Its name in the factory.' }),
    file: z.string().openapi({ description: 'The file that defines it, in the factory.' }),
    model: z.string().nullable().openapi({
      description:
        "The model the files ask it to run on, on the harness the run's session runs on, as written: its own file's `model:`, else `factory.yml`'s `defaults.model` when the run is on `defaults.harness`. Never what it ran on. Null otherwise, so it runs on its harness’s default.",
    }),
    modelFrom: z.enum(['agent', 'defaults']).nullable().openapi({
      description:
        "Where `model` is set: `agent`, its own file; `defaults`, `factory.yml`'s `defaults.model`, on `defaults.harness`. Null when `model` is.",
    }),
  })
  .openapi('RunAgent', {
    description:
      'An agent of the team that takes a run, as its file says at the factory version the run started from.',
  });

export const RunDetail = z
  .strictObject({
    run: RunSummary,
    agent: z.string().openapi({
      description:
        'The agent of the factory’s team that takes the first turn, by name: by default the orchestrator.',
    }),
    request: z
      .strictObject({
        text: z.string().openapi({
          description:
            'What that agent was sent: Consola’s prompt, with the event or the person’s message. Untrusted (it may quote a pull request or a pasted ticket): show it as plain text only.',
        }),
      })
      .openapi({ description: 'The request the run was handed.' }),
    conversation: z.strictObject({ sessionId: z.string() }).openapi({
      description: 'The cloud session holding its conversation.',
    }),
    agents: z.array(RunAgent).openapi({
      description:
        "The agents of the factory's team: the one that takes the first turn and those it may dispatch, among others. Empty when the version the run started from holds no team.",
    }),
  })
  .openapi('RunDetail');

export const RunList = z
  .strictObject({
    runs: z.array(RunSummary),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: "The next page's `cursor`; null on the last page." }),
    // Under every filter but `phase`, `cursor` and `limit`.
    counts: PhaseCounts,
    facets: z
      .strictObject({
        factories: z.array(
          z.strictObject({
            id: z.string(),
            name: z.string(),
            teamId: z.string(),
            latestVersion: z.number().int(),
          }),
        ),
        teams: z.array(z.strictObject({ id: z.string(), name: z.string() })),
      })
      .openapi({
        description:
          "What the filters offer, whatever the query's filters: the factories and teams the caller sees, by name.",
      }),
  })
  .openapi('RunList', {
    description:
      'The runs the caller sees, newest first: every run for owners and admins, the runs of their teams’ factories for a member, and a private run for its person alone.',
  });

/** A query parameter that may be given several times; once, it is a string, which is one value. */
const several = <Schema extends z.ZodType>(schema: Schema) =>
  z.preprocess((value) => (typeof value === 'string' ? [value] : value), z.array(schema));

export const RUNS_Q_MAX = 200;
export const RUNS_LIMIT_MAX = 100;
export const RUNS_LIMIT_DEFAULT = 50;

const RunsQuery = z.object({
  phase: several(Phase)
    .optional()
    .openapi({ description: 'Only runs in one of these phases. Repeat it for several.' }),
  factoryId: z.string().optional().openapi({
    description: "Only this factory's runs; one the caller does not see gives an empty page.",
  }),
  teamId: z
    .string()
    .optional()
    .openapi({ description: 'Only runs of the factories this team owns now.' }),
  mine: z
    .enum(['true', 'false'])
    .optional()
    .openapi({ description: '`true`: only runs the caller started.' }),
  q: z
    .string()
    .max(RUNS_Q_MAX)
    .optional()
    .openapi({ description: 'Text the title holds, in any case.' }),
  cursor: z.string().optional().openapi({ description: "The page before's `nextCursor`." }),
  limit: z.coerce.number().int().min(1).max(RUNS_LIMIT_MAX).default(RUNS_LIMIT_DEFAULT),
});

const RunId = z.string().openapi({ param: { name: 'runId', in: 'path' } });

export const listRuns = createRoute({
  method: 'get',
  path: '/api/runs',
  summary: 'The runs the caller sees, newest first',
  description: 'Filters combine; the values of one filter are alternatives.',
  request: { query: RunsQuery },
  responses: {
    ...callerFailures,
    200: json(RunList, 'A page of runs, the counts and what the filters offer.'),
    400: badRequest(
      failure('invalid_request'),
      'A phase Consola does not know, a cursor it did not give, a `limit` out of range or a `q` too long.',
    ),
  },
});

export const getRun = createRoute({
  method: 'get',
  path: '/api/runs/{runId}',
  summary: 'One run: its first agent, its request, its conversation and its team’s agents',
  request: { params: z.object({ runId: RunId }) },
  responses: {
    ...callerFailures,
    200: json(RunDetail, 'The run.'),
    404: json(
      failure('run_not_found'),
      'The workspace has no run with that id that the caller sees: none, one of a factory of a team a member is not in, or another person’s private run.',
    ),
  },
});

// Cloud sessions: a person's sandboxes, and the agent runs automations start, run by the shared
// pool's runners (`domain/cloudSession.ts`).

const sessionNotFound = json(
  failure('not_found'),
  "The caller sees no such session: none, another person's or another workspace's, as if it did not exist.",
);

/** A route's 503: no runner to reach. */
const runnerMissing = (description: string) => json(failure('no_runner'), description);

/** A start's 503: no runner online, or GitHub not answering when the repository needs it. */
const cannotStart = (description: string) =>
  json(z.union([failure('no_runner'), failure('github_unavailable')]), description);

/** A start's 409 of its own: the workspace has no model key for the harness, which it names. */
const NoModelKey = z.strictObject({
  error: z.literal('no_model_key'),
  harness: z.enum(HARNESSES).openapi({ description: 'The harness the workspace has no key for.' }),
});

const SessionId = z.string().openapi({ param: { name: 'sessionId', in: 'path' } });
const sessionParams = z.object({ sessionId: SessionId });

const Harness = z.enum(HARNESSES).openapi({ description: 'The agent CLI the session runs.' });

export const CloudSessionOrigin = z
  .strictObject({
    kind: z.literal('automation'),
    factoryId: z.string(),
    factoryName: z.string(),
    automation: z.string().openapi({ description: 'The automation that fired, by name.' }),
    agent: z.string().openapi({
      description:
        "The agent that takes the first turn: the automation's, by default the orchestrator.",
    }),
    item: z
      .strictObject({
        kind: z.literal('pull_request'),
        repository: z.string().openapi({ description: 'As `owner/name`.' }),
        number: z.number().int(),
        url: z.string(),
        title: z.string(),
        headSha: z.string().openapi({ description: 'The commit the run checks out.' }),
      })
      .openapi({ description: 'The GitHub pull request the event was about.' }),
  })
  .openapi('CloudSessionOrigin', {
    description: "What started an agent run: an automation of a factory's agent team, on an item.",
  });

export const SlackSessionOrigin = z
  .strictObject({
    kind: z.literal('slack'),
    factoryId: z.string(),
    factoryName: z.string(),
    agent: z
      .string()
      .openapi({ description: 'The agent that takes the first turn: the orchestrator.' }),
    via: z.enum(['mention', 'dm', 'reply']).openapi({
      description:
        '`mention`: the bot was mentioned in a channel; `dm`: sent a direct message; `reply`: a ' +
        'plain reply in a channel’s thread where the bot answered before.',
    }),
    message: z
      .strictObject({
        teamId: z.string().openapi({ description: 'The Slack workspace (`T…`).' }),
        channelId: z.string().openapi({ description: 'The channel, or the direct message.' }),
        threadTs: z.string().openapi({ description: 'The thread Consola answers in.' }),
        messageTs: z.string().openapi({ description: 'The message itself.' }),
        permalink: z.string().openapi({ description: "The message's permalink, from Slack." }),
        title: z.string().openapi({
          description: "The message's first line, cut: written by a person, shown as text.",
        }),
      })
      .openapi({ description: 'The Slack message the request came from.' }),
  })
  .openapi('SlackSessionOrigin', {
    description:
      "What started a request from Slack: a person mentioned a factory's bot, or sent it a direct message, and its orchestrator takes it.",
  });

export const WebSessionOrigin = z
  .strictObject({
    kind: z.literal('web'),
    factoryId: z.string(),
    factoryName: z.string(),
    agent: z
      .string()
      .openapi({ description: 'The agent that takes the first turn: the orchestrator.' }),
    title: z.string().openapi({
      description:
        "The first line of the person's first message, cut: written by the person, shown as text.",
    }),
  })
  .openapi('WebSessionOrigin', {
    description:
      "What started a person's session with a factory, from the web app, with their first message: its orchestrator takes it. The session and its run are the person's alone.",
  });

export const AgentRunReport = z
  .strictObject({
    state: z.enum(AGENT_RUN_STATES),
    summary: z
      .string()
      .optional()
      .openapi({ description: "The first agent's last message, as the runner reported it." }),
    agents: z
      .array(
        z.strictObject({
          id: z.string().openapi({ description: "The dispatched agent's conversation." }),
          agent: z.string().openapi({ description: 'Its name in the factory.' }),
          status: z.enum(DISPATCHED_AGENT_STATUSES),
          summary: z.string().optional(),
        }),
      )
      .optional()
      .openapi({ description: 'The agents the first agent dispatched.' }),
  })
  .openapi('AgentRunReport', {
    description: "The runner's last report of an agent run, as it sent it.",
  });

export const CloudSession = z
  .strictObject({
    id: z.string(),
    workspaceId: z.string(),
    personId: z.string().nullable().openapi({
      description:
        "The id of the person who started it, the only one who sees it (a session with a factory, started from the web app, included); null for an agent run no person owns (an automation's, a request from Slack's), which every member of the workspace sees.",
    }),
    repository: z.string().nullable().openapi({
      description:
        'The repository it works in, as `owner/name`. Null for an agent run of a factory that names none (a request from Slack), which starts in an empty folder with no git credentials. A person’s session, and an agent run on a pull request, always have one.',
    }),
    harness: Harness,
    status: z.enum(CLOUD_SESSION_STATUSES).openapi({
      description:
        '`starting` goes to `running` or `failed`, and `running` to `stopped` or `failed`; `stopped` and `failed` are ends.',
    }),
    title: z.string().nullable().openapi({
      description:
        "What the runner named it; for an agent run, Consola's own title (`<automation> · <owner/name>#<number> <title>`), which the runner never replaces.",
    }),
    hostUrl: z.string().nullable().openapi({
      description: "The origin the session's host listens on, once the runner reported it.",
    }),
    error: z.string().nullable().openapi({
      description:
        'The message the runner reported for a failure (its provider’s or its start script’s), shown as it came. A failed session has this or `errorCode`, never both.',
    }),
    errorCode: z.enum(CELL_FAILURE_CODES).nullable().openapi({
      description:
        'A failure Consola decided itself, which the web app words and never shows as a code: `runner_restarted` (the runner restarted, and the sandbox is gone), `runner_unreachable` (Consola could not hand the start on, or no runner ever held it) or `runner_failed` (the runner reported a failure with no message of its own); for an agent run that never started, also `runner_unavailable` (no runner online), `repository_not_offered`, `harness_not_offered`, `agent_run_invalid` (a start Consola could not compose from the factory’s files) and `connections_unresolved` (an agent’s MCP server does not resolve); and the shared pool’s `runner_lost` (the runner holding the session went away, and no other took it over), `start_waited_too_long` (no runner took the start in time), `no_model_key` (the workspace had no model key for the harness), `github_unavailable` (GitHub did not answer when the start needed it) and `claim_unreadable` (the runner could not read the session’s start from the API, a fault in Consola), which an agent run that never started can carry too.',
    }),
    runnerId: z.string().nullable().openapi({
      description:
        "Null: the runner that claims the session's lease runs it, and none is named here. A session of an older deployment may name the runner its start went to.",
    }),
    createdAt: z.number().int().openapi({ description: 'When it was started, in epoch seconds.' }),
    endedAt: z
      .number()
      .int()
      .nullable()
      .openapi({ description: 'When it ended, in epoch seconds; null while it lives.' }),
    origin: z.union([CloudSessionOrigin, SlackSessionOrigin, WebSessionOrigin, z.null()]).openapi({
      description:
        "What started an agent run: an automation (`CloudSessionOrigin`), a request from Slack (`SlackSessionOrigin`), or a person's session with a factory from the web app (`WebSessionOrigin`); null for a person's session on a repository.",
    }),
    agentRun: z.union([AgentRunReport, z.null()]).openapi({
      description: "The runner's last report of an agent run; null until it sent one.",
    }),
    waiting: z.enum(WAITING_REASONS).nullable().openapi({
      description:
        'Why a `starting` session’s start still waits in the shared pool’s line: `workspace_cap`, the workspace runs as many sessions at once as the pool allows it, and this one starts when one of them ends; `runner_room`, no runner has had room for it yet. Null for any other session.',
    }),
  })
  .openapi('CloudSession', {
    description:
      "A cloud session: a sandbox a runner of Consola's pool runs for a person, or an agent run an automation started, which nobody types into.",
  });

export const CloudSessionOptions = z
  .strictObject({
    repositories: z.array(z.string()).openapi({ description: 'Each as `owner/name`.' }),
    harnesses: z.array(Harness).openapi({
      description: 'Those a runner online runs that the workspace has a model key for.',
    }),
  })
  .openapi('CloudSessionOptions', {
    description:
      "Where a new session in the workspace can start, and with what: the repositories the workspace's GitHub installations cover, and the harnesses a runner of the shared pool runs.",
  });

export const NewCloudSession = z
  .strictObject({
    repository: z.string().openapi({
      description:
        "One the options list, as `owner/name`, in any case: one the workspace's GitHub installations cover. Its name may not start with a dot.",
    }),
    harness: Harness,
  })
  .openapi('NewCloudSession', {
    description:
      'Exactly these two fields: a body naming anything else, a workspace above all, is refused.',
  });

export const CloudSessionPass = z
  .strictObject({
    pass: z.string().openapi({
      description:
        "The session pass, a compact JWS signed with Consola's own pass key, which the session's host checks.",
    }),
    hostUrl: z.string().openapi({ description: "The origin the session's host listens on." }),
    via: z.enum(HOST_VIAS).openapi({
      description:
        "Where `hostUrl` leads: `gateway`, the session gateway's address for this session, which the gateway checks the pass against; `host`, the session host's own address, as its runner reported it, when the deployment has no gateway. A page told `gateway` refuses an address that does not name this session before it sends a pass.",
    }),
    expiresAt: z
      .number()
      .int()
      .openapi({ description: 'When the pass expires, in epoch seconds: its `exp`.' }),
  })
  .openapi('CloudSessionPass');

export const DroppedAppDocument = z
  .strictObject({
    index: z.number().int().openapi({
      description: "Its place among the documents the record's batches named, from 0.",
    }),
    reason: z.string().openapi({ description: 'Why: names the field, never what it held.' }),
  })
  .openapi('DroppedAppDocument', {
    description:
      'An MCP app document the record leaves out, as its reader would: its tool shows as a plain row.',
  });

export const CloudSessionRecord = z
  .discriminatedUnion('state', [
    z.strictObject({ state: z.literal('none') }).openapi({
      description:
        'Consola holds no part of a record for the session: none was copied out yet, or none ever will be (its runner copies none, or never connects again). It may stay so for good.',
    }),
    z.strictObject({ state: z.literal('copying') }).openapi({
      description:
        'The runner is copying the record out, and has not sealed it yet. It may stay so for good, should its runner never connect again under the same id.',
    }),
    z
      .strictObject({
        state: z.literal('sealed'),
        sealedBy: z.enum(RECORD_SEALERS).openapi({
          description:
            '`runner`: its runner sealed it. `consola`: Consola sealed it itself, for a copy it refused (`refusal`) or one no runner will seal (its runner restarted, or gave the copy up), with what it held.',
        }),
        refusal: z.string().nullable().openapi({
          description:
            'Why Consola refused the copy and sealed it, such as the size cap; null when it refused nothing.',
        }),
        record: z.record(z.string(), z.unknown()).openapi({
          description:
            "The record, as its sealer wrote it: `@consola/runner-protocol`'s frame (`format`, `version`, `threadId`, `startedAt`, `events`, `appDocuments`, `endedAt`, `cutOff`), whose `events` only a reader of a conversation's items opens (`@consola/conversation`'s envelope). Its `cutOff` says whether it is whole. Consola never opens it.",
        }),
        droppedAppDocuments: z.array(DroppedAppDocument),
      })
      .openapi({ description: 'The whole record, sealed.' }),
    z
      .strictObject({
        state: z.literal('unreadable'),
        reason: z.string().openapi({ description: 'Why: names the field, never what it held.' }),
      })
      .openapi({ description: 'Sealed, but its parts could not be put together into a record.' }),
  ])
  .openapi('CloudSessionRecord', {
    description:
      "An ended session's record, as its runner copied it out of the sandbox: none, being copied, sealed, or unreadable.",
  });

/** A pass is a credential: no answer of its route is kept by a cache. */
const noStore = {
  'Cache-Control': {
    schema: { type: 'string' as const, enum: ['no-store'] },
    description: 'Never kept by a cache.',
  },
};

export const getCloudSessionOptions = createRoute({
  method: 'get',
  path: '/api/cloud-sessions/options',
  summary: 'What a new session in the workspace can start on',
  responses: {
    ...callerFailures,
    200: json(CloudSessionOptions, 'Where a session can start, and with what.'),
    503: cannotStart(
      'No runner is configured or online for the workspace (`no_runner`), or GitHub did not answer, so the repositories could not be read (`github_unavailable`).',
    ),
  },
});

export const postCloudSession = createRoute({
  method: 'post',
  path: '/api/cloud-sessions',
  summary: 'Start a cloud session on a runner: the workspace’s own, or one of the shared pool',
  description:
    'Nothing is recorded or sent unless a runner is online, the repository is one a session may start on, the workspace has a model key for the harness, and a runner runs it. The session starts as `starting`, and says why it still waits (`waiting`); its runner moves it on.',
  request: body(NewCloudSession),
  responses: {
    ...changeFailures,
    201: json(CloudSession, 'The session, recorded and handed on.'),
    400: badRequest(
      z.union([
        failure('repository_not_offered'),
        failure('harness_not_offered'),
        failure('invalid_request'),
      ]),
      'The repository is not one a session may start on (`repository_not_offered`), no runner runs the harness (`harness_not_offered`), or the body is not exactly `{ repository, harness }`, each valid (`invalid_request`).',
    ),
    409: conflict(
      'The workspace has no model key for the harness (`no_model_key`, naming it): nothing was recorded.',
      NoModelKey,
    ),
    415: unsupportedMediaType,
    503: cannotStart(
      'No runner is configured or online for the workspace (`no_runner`), or GitHub did not answer when the repository had to be checked (`github_unavailable`): nothing was recorded.',
    ),
  },
});

export const listCloudSessions = createRoute({
  method: 'get',
  path: '/api/cloud-sessions',
  summary: "The caller's own cloud sessions, newest first (an agent run is listed with the runs)",
  description:
    "A person's session is theirs alone; an agent run, which an automation started, is seen by every member of the workspace.",
  responses: {
    ...callerFailures,
    200: json(z.array(CloudSession), 'The sessions.'),
  },
});

export const getCloudSession = createRoute({
  method: 'get',
  path: '/api/cloud-sessions/{sessionId}',
  summary: 'One of the caller’s own cloud sessions, or one of the workspace’s agent runs',
  request: { params: sessionParams },
  responses: {
    ...callerFailures,
    200: json(CloudSession, 'The session.'),
    404: sessionNotFound,
  },
});

/** What a sealed record's answer carries, since it never changes; another state carries neither. */
const recordCacheHeaders = {
  ETag: {
    schema: { type: 'string' as const },
    description: "A sealed record's tag, which a later read names in `If-None-Match`.",
  },
  'Cache-Control': {
    schema: { type: 'string' as const, enum: ['private, immutable'] },
    description: 'A sealed record never changes; it is kept by the browser alone.',
  },
};

export const getCloudSessionRecord = createRoute({
  method: 'get',
  path: '/api/cloud-sessions/{sessionId}/record',
  summary:
    "The record of one of the caller's own cloud sessions, or of one of the workspace's agent runs",
  description:
    "What Consola keeps of the session's conversation once its sandbox stops: its runner copies it out as the session runs, and seals it when it ends. A `sealed` or `unreadable` record never changes. `none` and `copying` may: read again while the session runs, and for a grace period after it ends (a few minutes), then stop, since either can stay so for good (a runner that never connects again). A `sealed` answer has an `ETag` and is `Cache-Control: private, immutable`, so a read that names it (`If-None-Match`) is 304, with no body.",
  request: { params: sessionParams },
  responses: {
    ...callerFailures,
    200: {
      ...json(CloudSessionRecord, "The session's record, as Consola holds it."),
      headers: recordCacheHeaders,
    },
    304: {
      description:
        'The sealed record the request names by its tag (`If-None-Match`) is unchanged, as a sealed record always is: no body.',
      headers: recordCacheHeaders,
    },
    404: sessionNotFound,
  },
});

export const postCloudSessionStop = createRoute({
  method: 'post',
  path: '/api/cloud-sessions/{sessionId}/stop',
  summary: 'Stop one of the caller’s own cloud sessions, or one of the workspace’s agent runs',
  description:
    'The session ends at once, whether or not a runner holds it or can be told. The runner that holds it is told on its next poll or renewal; a start still in line leaves the line. Stopping an ended session changes nothing.',
  request: { params: sessionParams },
  responses: {
    ...changeFailures,
    202: json(CloudSession, 'The session, ended: `stopped`, or the end it had already.'),
    404: sessionNotFound,
  },
});

export const postCloudSessionPass = createRoute({
  method: 'post',
  path: '/api/cloud-sessions/{sessionId}/pass',
  summary:
    'A pass to a running session the caller sees: their own, or an agent run of the workspace',
  description:
    "The pass lasts five minutes (the runner protocol's cap); ask for another when it runs out. No answer of the route is kept by a cache (`Cache-Control: no-store`) but the refusals before it runs: `requireCaller`'s and the origin check's.",
  request: { params: sessionParams },
  responses: {
    ...changeFailures,
    200: { ...json(CloudSessionPass, 'The pass, and the host it opens.'), headers: noStore },
    404: {
      ...json(
        failure('not_found'),
        "The caller sees no such running session whose host has an address: none, one still starting or ended, another person's or another workspace's.",
      ),
      headers: noStore,
    },
    503: runnerMissing('Consola has no pass key here, and so no runner (`no_runner`).'),
  },
});

export const CloudSessionAppDocumentAddress = z
  .strictObject({
    url: z.string().openapi({
      description:
        "Where the page's frame loads the document: the session gateway's app origin for this session (never the page's, never a session's gateway address), the attachment id, and a grant for the caller and this one document. The document is served there with the policy its tool declared.",
    }),
    expiresAt: z.number().int().openapi({
      description:
        'When the grant expires, in epoch seconds: its `exp`, a minute on. A frame that opens again asks for another.',
    }),
  })
  .openapi('CloudSessionAppDocumentAddress');

export const postCloudSessionAppDocumentAddress = createRoute({
  method: 'post',
  path: '/api/cloud-sessions/{sessionId}/app-documents/{attachmentId}/address',
  summary:
    'Where the page may load an MCP app document of an ended session the caller sees: their own, or an agent run of the workspace',
  description:
    "For a document the session's sealed record keeps (the copy its runner carried out of the sandbox), never one fetched from the sandbox. Each answer carries a new grant, so the route is a change and sits behind the origin check. No answer of the route is kept by a cache (`Cache-Control: no-store`) but the refusals before it runs: `requireCaller`'s and the origin check's.",
  request: {
    params: z.object({
      sessionId: SessionId,
      attachmentId: z.string().openapi({ param: { name: 'attachmentId', in: 'path' } }),
    }),
  },
  responses: {
    ...changeFailures,
    200: {
      ...json(CloudSessionAppDocumentAddress, "The document's address, with its grant."),
      headers: noStore,
    },
    404: {
      ...json(
        failure('not_found'),
        'The caller sees no such session, or its record keeps no document under that id: none sealed, one left out of it, another id. The tool shows as a plain row.',
      ),
      headers: noStore,
    },
    503: {
      ...json(
        failure('no_app_origin'),
        'This deployment serves no app documents: no `APP_DOCUMENTS_URL`, or no pass key to sign a grant with.',
      ),
      headers: noStore,
    },
  },
});

const LinkPort = z.string().openapi({
  param: { name: 'port', in: 'path' },
  description: 'The port, in decimal, from 1 to 65535. Any other text names no link (404).',
});
const linkParams = z.object({ sessionId: SessionId, port: LinkPort });

export const SandboxLinkScope = z.enum(['person', 'workspace']).openapi('SandboxLinkScope', {
  description:
    "Who may open a sandbox link: the session's person (`person`, as every link starts), or anyone in its workspace (`workspace`), once that person chose to share it.",
});

export const SandboxLink = z
  .strictObject({
    port: z.number().int().openapi({ description: 'The port the link reaches in the sandbox.' }),
    url: z.string().openapi({
      description:
        "The link's origin at the session gateway (`SANDBOX_LINKS_URL`), never the sandbox's address. Opening it with no visit of the person's own yet sends them to the web app, which asks for the link's address first.",
    }),
    scope: SandboxLinkScope,
    endsBy: z.number().int().openapi({
      description:
        "When the link ends at the latest, in epoch seconds: its sandbox's own end (its runner's cap). It ends sooner, with its session, if the session ends first.",
    }),
    state: z.enum(['open', 'ended']).openapi({
      description: '`open` while the session runs; `ended` with the session, for good.',
    }),
    canShare: z.boolean().openapi({
      description:
        "Whether the caller may change who opens it: the session's person alone, while it is open.",
    }),
  })
  .openapi('SandboxLink');

export const SandboxLinks = z.strictObject({ links: z.array(SandboxLink) }).openapi('SandboxLinks');

const noLinkOrigin = {
  ...json(
    failure('no_link_origin'),
    'This deployment serves no sandbox links: no `SANDBOX_LINKS_URL` (or, for an address, no pass key to sign a grant with).',
  ),
  headers: noStore,
};

export const getCloudSessionLinks = createRoute({
  method: 'get',
  path: '/api/cloud-sessions/{sessionId}/links',
  summary: "The sandbox links of one of the caller's own cloud sessions",
  description:
    "Each port the session's agent asked a link for (42.49, CON-217), as its runner exposed it, by port: its origin at the session gateway, who may open it, when it ends and whether the caller may share it. No answer of the route is kept by a cache (`Cache-Control: no-store`) but the refusals before it runs.",
  request: { params: sessionParams },
  responses: {
    ...callerFailures,
    200: { ...json(SandboxLinks, "The session's links."), headers: noStore },
    404: {
      ...json(
        failure('not_found'),
        "The caller sees no such session: none, another person's or another workspace's.",
      ),
      headers: noStore,
    },
    503: noLinkOrigin,
  },
});

export const SandboxLinkScopeChange = z
  .object({ scope: SandboxLinkScope })
  .openapi('SandboxLinkScopeChange');

export const putCloudSessionLinkScope = createRoute({
  method: 'put',
  path: '/api/cloud-sessions/{sessionId}/links/{port}/scope',
  summary: "Set who may open a link of the caller's own running session",
  description:
    "The session's person alone chooses, on the link's card: the agent never does. Sharing with the workspace lets every member open it until the session ends; `person` takes that back. No answer of the route is kept by a cache (`Cache-Control: no-store`) but the refusals before it runs.",
  request: { params: linkParams, ...body(SandboxLinkScopeChange) },
  responses: {
    ...changeFailures,
    200: { ...json(SandboxLink, 'The link, as it now is.'), headers: noStore },
    400: badRequest(
      failure('invalid_request'),
      'The body is not exactly `{ scope }`, `person` or `workspace` (`invalid_request`).',
    ),
    404: {
      ...json(
        failure('not_found'),
        "The caller's own sessions hold no such link: no such session, another person's, or no link on that port.",
      ),
      headers: noStore,
    },
    409: conflict(
      'The session has ended, and its links with it (`link_ended`).',
      failure('link_ended'),
    ),
    415: unsupportedMediaType,
    503: noLinkOrigin,
  },
});

export const SandboxLinkAddress = z
  .strictObject({
    url: z.string().openapi({
      description:
        "Where the caller opens the link: its origin at the session gateway with a grant for the caller and this one link. The gateway trades the grant for a cookie of its own on the link's origin and sends the browser on without it.",
    }),
    expiresAt: z.number().int().openapi({
      description: 'When the grant expires, in epoch seconds: its `exp`, a minute on.',
    }),
  })
  .openapi('SandboxLinkAddress');

export const postCloudSessionLinkAddress = createRoute({
  method: 'post',
  path: '/api/cloud-sessions/{sessionId}/links/{port}/address',
  summary: 'Where the caller may open a sandbox link now',
  description:
    "For a running session's link the caller may open: the session's person, or anyone in its workspace once the person shared it. Each answer carries a new grant, so the route is a change and sits behind the origin check. No answer of the route is kept by a cache (`Cache-Control: no-store`) but the refusals before it runs.",
  request: { params: linkParams },
  responses: {
    ...changeFailures,
    200: { ...json(SandboxLinkAddress, "The link's address, with its grant."), headers: noStore },
    404: {
      ...json(
        failure('not_found'),
        "No link the caller may open now: no such session or link, the session ended, another workspace's, or one shared with nobody but its person.",
      ),
      headers: noStore,
    },
    503: noLinkOrigin,
  },
});

// Sessions with factories: a person starts one from the web app with their first message, for the
// factory's orchestrator (`application/webSessions.ts`).

export const NewFactorySession = z.object({ text: z.string() }).openapi('NewFactorySession', {
  description: `The person's first message (trimmed, not empty, at most ${WEB_REQUEST_TEXT_MAX} characters, no NUL or lone surrogate), for the factory's orchestrator.`,
});

export const postFactorySession = createRoute({
  method: 'post',
  path: '/api/factories/{factoryId}/sessions',
  summary: 'Start a session with a factory, for its orchestrator, private to the caller',
  description:
    "Every check comes before anything is recorded or sent: the message, the factory seen, the factory's team and orchestrator, its servers, and whether its repository and its orchestrator's harness can start: a runner online, the repository one a session may start on, a model key for the harness and a runner that runs it. The session and its run are the caller's alone, and saved together before a runner hears of them: when they cannot be saved, nothing starts (`not_saved`). A start that could not be handed on is still 201, with the session `failed` (`runner_unreachable`).",
  request: { params: factoryParams, ...body(NewFactorySession) },
  responses: {
    ...changeFailures,
    201: json(CloudSession, 'The session, recorded and handed on, with why it still waits.'),
    400: badRequest(
      z.union([
        z.strictObject({
          error: z.literal('invalid_text'),
          problem: z.enum(REQUEST_TEXT_PROBLEMS),
        }),
        failure('repository_not_offered'),
        failure('harness_not_offered'),
        failure('invalid_request'),
      ]),
      "The message is refused (`invalid_text`: `empty`, `too_long` or `invalid`), the factory's repository is not one a session may start on (`repository_not_offered`), no runner runs its orchestrator's harness (`harness_not_offered`), or the body is not `{ text }`.",
    ),
    404: factoryNotFound,
    409: conflict(
      "The factory's latest files hold no agent team with no issues and an orchestrator (`no_orchestrator`), a server one of its agents names does not resolve (`connections_unresolved`, the first problem in `message`), Consola could not compose a start the runner reads from its files (`agent_run_invalid`), or the workspace has no model key for its orchestrator's harness (`no_model_key`, naming it). Nothing was recorded.",
      failure('no_orchestrator'),
      z.strictObject({ error: z.literal('connections_unresolved'), message: z.string() }),
      failure('agent_run_invalid'),
      NoModelKey,
    ),
    415: unsupportedMediaType,
    503: json(
      z.union([failure('no_runner'), failure('github_unavailable'), failure('not_saved')]),
      'No runner is configured or online for the workspace (`no_runner`), GitHub did not answer when the repository had to be checked (`github_unavailable`), or the session and its run could not be saved (`not_saved`): nothing was recorded, and nothing was sent.',
    ),
  },
});
