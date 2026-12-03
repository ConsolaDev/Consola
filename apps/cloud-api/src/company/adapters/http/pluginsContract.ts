import { createRoute, z } from '@hono/zod-openapi';
import { GIVEN_STATES, PLUGIN_FACTS } from '../../domain/plugins.js';
import { callerFailures, changeFailures } from './caller.js';

/**
 * Agent plugins' part of the API's contract (CON-268): the sources a workspace sees plugins
 * of, the plugins installed for it, and what they brought. `plugins.ts` implements these routes.
 *
 * Every route is behind `requireCaller`, so it spreads `callerFailures`, or `changeFailures` for a
 * change. Answers are strict objects. Every text of a plugin or a source is untrusted: it was
 * written in someone else's repository, and is shown as text, never run and never logged.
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

const CHANGE_REFUSED = changeFailures[403].content['application/json'].schema.options;
const SWITCHED = callerFailures[409].content['application/json'].schema.options;

/** A change's own 403, as one answer with those every change can get before it runs. */
const managersOnly = json(
  z.union([failure('not_allowed'), ...CHANGE_REFUSED]),
  'Only an owner or admin of the workspace may (`not_allowed`). Or: ' +
    changeFailures[403].description,
);

const conflict = <const Own extends readonly z.ZodType[]>(description: string, ...own: Own) =>
  json(z.union([...own, ...SWITCHED]), `${description} Or: ${callerFailures[409].description}`);

const unsupportedMediaType = json(
  failure('unsupported_media_type'),
  'The body is not JSON (`Content-Type: application/json`).',
);

const invalidRequest = json(
  failure('invalid_request'),
  'The body is not what the route takes. Or: ' + callerFailures[400].description,
);

const SOURCE_NOT_FOUND = 'The workspace sees no source with that id (`source_not_found`)';
const REPOSITORY_NOT_FOUND =
  'the repository is not one the workspace can read: none has that name, or it is private and ' +
  'not one the workspace’s GitHub connection covers, with no word on which ' +
  '(`repository_not_found`)';

const time = () => z.string().openapi({ format: 'date-time' });

const gitHubStopped = json(
  z.union([
    failure('repository_unavailable'),
    z
      .strictObject({
        error: z.literal('github_rate_limited'),
        message: z.string(),
        resetsAt: z.union([time(), z.null()]).openapi({
          description: 'When Consola may read GitHub again, or null when it is not known.',
        }),
      })
      .openapi('GitHubLimited'),
  ]),
  'GitHub did not answer (`repository_unavailable`), or a limit on reading it was reached: GitHub’s, ' +
    'or the workspace’s part of it (`github_rate_limited`). What is stored stays as it was.',
);
/** A commit, by its full id. */
const commit = () => z.string().openapi({ description: 'A commit’s full id, 40 hex digits.' });
/** Generous: a value this long has no use, so it is refused before a use case reads it. */
const LINK_MAX = 500;
const SHA_MAX = 64;
const NAME_MAX = 200;

const SourceId = z.string().openapi({ param: { name: 'sourceId', in: 'path' } });
const sourceParams = z.object({ sourceId: SourceId });
const InstallId = z.string().openapi({ param: { name: 'installId', in: 'path' } });
const installParams = z.object({ installId: InstallId });
const entryParams = z.object({
  sourceId: SourceId,
  name: z.string().openapi({
    param: { name: 'name', in: 'path' },
    description: 'The plugin’s name, as the source’s list writes it.',
  }),
});

const MCP_TRANSPORTS = ['http', 'sse', 'stdio', 'incomplete'] as const;
const SYNC_STATES = ['ok', 'syncing', 'failed'] as const;
const ENTRY_STATES = ['ready', 'refused', 'not_read'] as const;
const SOURCE_KINDS = ['list', 'link', 'private'] as const;
const READING_STATES = ['ready', 'refused', 'reading', 'waiting', 'failed'] as const;
const VISIBILITIES = ['public', 'private'] as const;

// What the routes answer.

const PluginProblem = z
  .strictObject({
    path: z.string().openapi({ description: 'Where, inside the repository or the plugin.' }),
    message: z.string(),
  })
  .openapi('PluginProblem', { description: 'Something that could not be read, where and why.' });

const PluginCounts = z
  .strictObject({
    skills: z.number().int(),
    mcpServers: z.number().int(),
    agents: z.number().int(),
    commands: z.number().int(),
    hooks: z.number().int(),
  })
  .openapi('PluginCounts', { description: 'How many of each a plugin brings.' });

const PluginSummary = z
  .strictObject({
    installId: z.string(),
    name: z.string().openapi({ description: 'The name its source lists it under.' }),
    title: z.string().openapi({ description: 'Its display name, or its name when it has none.' }),
    description: z.string(),
    version: z.string().optional(),
    sourceId: z.string(),
    repository: z.string().openapi({
      description: 'The GitHub repository its files came from, as `owner/name`.',
    }),
    commit: commit().openapi({ description: 'The commit its files were read at, 40 hex digits.' }),
    installedAt: time().openapi({
      description: 'When it was installed, or last updated.',
      format: 'date-time',
    }),
    installedBy: z.string().openapi({
      description: 'The id of the person who installed it, or last updated it.',
    }),
    updateAvailable: z.union([z.string(), z.null()]).openapi({
      description: 'The commit an update would move it to, or null when nothing new was found.',
    }),
    counts: PluginCounts,
    problems: z.number().int().openapi({ description: 'How many parts of it could not be read.' }),
  })
  .openapi('PluginSummary', { description: 'A plugin installed for the workspace.' });

const PluginSourceView = z
  .strictObject({
    sourceId: z.string(),
    kind: z.enum(SOURCE_KINDS).openapi({
      description:
        '`list`: a public list Consola keeps, which every workspace sees. `link`: a public ' +
        'repository, or a folder of one, that someone linked. `private`: a private repository of ' +
        'the workspace.',
    }),
    repository: z.string().openapi({ description: 'On GitHub, as `owner/name`.' }),
    ref: z.string().optional().openapi({
      description:
        'The branch, tag or commit it is read at, or left out for the repository’s default branch.',
    }),
    path: z.string().optional().openapi({
      description: 'The folder a link names. Left out for the whole repository.',
    }),
    title: z.string(),
    description: z.string(),
    pluginCount: z.number().int(),
    readCount: z.union([z.number().int(), z.null()]).openapi({
      description:
        'Of a private source, how many of its plugins a sync has read. Null for a list or a link, ' +
        'whose plugins are read as someone opens them.',
    }),
    problems: z.array(PluginProblem),
    syncState: z.enum(SYNC_STATES).openapi({
      description:
        '`ok`: its last sync finished. `syncing`: a sync runs now, or the first is on its way. ' +
        '`failed`: its last sync did not finish, and it keeps what was stored (`syncProblem` says ' +
        'why, `syncWaiting` whether anything went wrong).',
    }),
    syncWaiting: z.boolean().openapi({
      description:
        'True only beside `failed`: nothing went wrong. A limit stopped its last sync (GitHub’s, ' +
        'the share of reads it may use, or what one sync reads), and it goes on by itself at ' +
        '`nextSyncAt`. False beside `failed`: something went wrong.',
    }),
    syncedAt: z.union([time(), z.null()]).openapi({
      description:
        'When the list of a `list` or a `link` was last read, or when a private source’s last ' +
        'whole sync ended. Null before the first.',
    }),
    syncProblem: z.union([z.string(), z.null()]).openapi({
      description: 'Why its last sync did not finish, in words, or null.',
    }),
    nextSyncAt: z.union([time(), z.null()]).openapi({
      description:
        'When it syncs next on its own, or null while a sync runs and for a link nothing is ' +
        'installed from, which syncs no more on its own. Syncs start in rounds, every ten minutes, ' +
        'so it may be a little past: then the next round has it.',
    }),
  })
  .openapi('PluginSourceView', { description: 'Where plugins come from, as it is stored.' });

const PluginPlace = z
  .union([
    z.strictObject({ kind: z.literal('path'), path: z.string() }),
    z.strictObject({
      kind: z.literal('github'),
      repository: z.string(),
      path: z.string().optional(),
      ref: z.string().optional(),
      sha: z.string().optional(),
    }),
    z.strictObject({ kind: z.literal('unsupported'), message: z.string() }),
  ])
  .openapi('PluginPlace', {
    description:
      'Where a plugin’s files are: a folder of its source’s own repository, another GitHub ' +
      'repository, or somewhere Consola does not read from, and why.',
  });

const AvailablePlugin = z
  .strictObject({
    sourceId: z.string(),
    name: z.string(),
    title: z.string(),
    description: z.string(),
    version: z.string().optional(),
    category: z.string().optional(),
    keywords: z.array(z.string()),
    author: z.string().optional(),
    place: PluginPlace,
    installId: z.union([z.string(), z.null()]).openapi({
      description: 'The install, when the workspace has it installed from this source.',
    }),
    state: z.enum(ENTRY_STATES).openapi({
      description:
        '`ready`: its files are stored, which a preview reads. `refused`: it cannot be installed ' +
        '(`problem` says why). `not_read`: no files Consola may offer now are stored. Opening it ' +
        'reads them (`POST …/plugins/{name}/read`); a private source’s sync does.',
    }),
    commit: z.union([commit(), z.null()]).openapi({
      description: 'The commit its stored files are of, or null when none are stored.',
    }),
    problem: z.union([z.string(), z.null()]).openapi({
      description: 'Why it cannot be installed, in words, or null.',
    }),
    counts: z.union([PluginCounts, z.null()]).openapi({
      description:
        'What it brings, as its files were last stored: null unless `ready`, and for a member ' +
        'where the source is private.',
    }),
    serverHosts: z.array(z.string()).openapi({
      description:
        'The hosts of its remote MCP servers, in lowercase, each once: only of an https address ' +
        'whose host has nothing left to fill in. Empty where `counts` is null.',
    }),
  })
  .openapi('AvailablePlugin', { description: 'A plugin a source lists, installed or not.' });

const AvailablePlugins = z
  .strictObject({
    plugins: z.array(AvailablePlugin).openapi({
      description:
        'Those of the lists Consola keeps, then those of each private source in the order they ' +
        'were added. No link’s. The sources themselves are `GET /api/plugins`’s.',
    }),
  })
  .openapi('AvailablePlugins', {
    description: 'Every plugin the workspace could install, as they are stored.',
  });

const PluginSourceDetail = z
  .strictObject({
    canManage: z.boolean(),
    source: PluginSourceView,
    plugins: z.array(AvailablePlugin).openapi({
      description: 'In the source’s own order. One alone when a link named that one.',
    }),
  })
  .openapi('PluginSourceDetail', { description: 'A source, and the plugins it lists.' });

const PluginReading = z
  .strictObject({
    state: z.enum(READING_STATES).openapi({
      description:
        '`ready`: it can be previewed and installed, with what it needs. `refused`: it cannot be ' +
        '(`problem`). `reading`: it is being read: ask again in two seconds. `waiting`: a limit ' +
        'stops it: ask again at `resumesAt`, or in 30 seconds when that is null. `failed`: GitHub ' +
        'did not answer. Nothing goes on without a page asking.',
    }),
    problem: z.union([z.string(), z.null()]).openapi({
      description: 'Why it cannot be installed, in words. Only for `refused`.',
    }),
    resumesAt: z.union([time(), z.null()]).openapi({
      description: 'When it may be read again. Only for `waiting`, when it is known.',
    }),
  })
  .openapi('PluginReading', { description: 'How the reading of one plugin stands.' });

const skillShape = {
  name: z.string(),
  description: z.string(),
  path: z.string().openapi({ description: 'Its folder inside the plugin.' }),
  personOnly: z.boolean().openapi({
    description: 'Only a person may run it: it is never offered to an agent.',
  }),
};

const partShape = {
  name: z.string(),
  description: z.string(),
  path: z.string().openapi({ description: 'Its file inside the plugin.' }),
};

const mcpShape = {
  name: z.string(),
  transport: z.enum(MCP_TRANSPORTS).openapi({
    description: '`incomplete`: the plugin names a server without saying how to reach it.',
  }),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).openapi({
    description: 'As written, placeholders unfilled. A literal credential is left out.',
  }),
  command: z.string().optional(),
  args: z.array(z.string()),
  needs: z.array(z.string()).openapi({
    description: 'The placeholder names a person has to fill.',
  }),
  connectable: z.boolean().openapi({
    description:
      'Whether the server can be connected as an MCP connection: one reached over HTTP at an ' +
      '`https` address.',
  }),
};

const hookShape = {
  event: z.string(),
  matcher: z.string().optional(),
  type: z.string(),
  command: z.string().optional().openapi({
    description: 'What it would run, for a person to read. Consola runs no plugin hook.',
  }),
};

/** Where a row came from. */
const fromShape = {
  installId: z.string(),
  plugin: z.string().openapi({ description: 'The plugin’s title.' }),
  source: z.string().openapi({ description: 'Its source’s title.' }),
};

const PluginSkillRow = z.strictObject({ ...fromShape, ...skillShape }).openapi('PluginSkillRow');
const PluginMcpRow = z.strictObject({ ...fromShape, ...mcpShape }).openapi('PluginMcpRow');

const PluginComponents = z
  .strictObject({
    skills: z.array(PluginSkillRow),
    mcpServers: z.array(PluginMcpRow),
  })
  .openapi('PluginComponents', {
    description: 'The skills and MCP servers every installed plugin brought.',
  });

export const PluginsView = z
  .strictObject({
    canManage: z.boolean().openapi({
      description:
        'Whether the person may add plugins from GitHub, and install, update and remove them: an ' +
        'owner or admin.',
    }),
    gitHub: z.enum(['connected', 'not_connected', 'not_configured']).openapi({
      description:
        'Whether a private repository can be read: the workspace has GitHub connected, has not, ' +
        'or this server has no GitHub App.',
    }),
    sources: z.array(PluginSourceView).openapi({
      description:
        'The lists Consola keeps, then the workspace’s private sources, then the links a plugin ' +
        'is installed from.',
    }),
    plugins: z.array(PluginSummary),
    components: PluginComponents,
  })
  .openapi('PluginsView', { description: 'The workspace’s plugins and their sources.' });

const PluginParts = z.strictObject({
  skills: z.array(
    z
      .strictObject({
        ...skillShape,
        files: z.array(z.string()).openapi({ description: 'Its files’ paths in the plugin.' }),
        text: z.string().openapi({ description: 'Its SKILL.md, untrusted.' }),
      })
      .openapi('PluginSkillPart'),
  ),
  mcpServers: z.array(z.strictObject(mcpShape).openapi('PluginMcpPart')),
  agents: z.array(
    z
      .strictObject({
        ...partShape,
        model: z.string().optional(),
        text: z.string().openapi({ description: 'Its file, untrusted.' }),
      })
      .openapi('PluginAgentPart'),
  ),
  commands: z.array(
    z
      .strictObject({
        ...partShape,
        text: z.string().openapi({ description: 'Its file, untrusted.' }),
      })
      .openapi('PluginCommandPart'),
  ),
  hooks: z.array(z.strictObject(hookShape).openapi('PluginHookPart')),
  unused: z.array(z.string()).openapi({
    description: 'Other parts it holds that Consola does not use.',
  }),
});

const aboutShape = {
  author: z.string().optional(),
  homepage: z.string().optional().openapi({ description: 'Only ever an http(s) address.' }),
  license: z.string().optional(),
  keywords: z.array(z.string()),
};

const PluginDependencyView = z
  .strictObject({
    name: z.string(),
    marketplace: z.string().optional().openapi({
      description: 'The marketplace the plugin itself says it is in, when it says one.',
    }),
    status: z.enum(['installed', 'available', 'missing']).openapi({
      description:
        '`installed` for the workspace; `available` in the same source, so it is installed ' +
        'with the plugin; `missing`: neither.',
    }),
    installId: z.union([z.string(), z.null()]),
  })
  .openapi('PluginDependencyView', { description: 'A plugin this one needs.' });

const uncheckedCommit = () =>
  z.union([z.string(), z.null()]).openapi({
    description:
      'What to say where its files are from another repository than its source’s, or the source is ' +
      'one commit: Consola has not checked the commit. Null otherwise.',
  });

const listRepository = () =>
  z.string().openapi({
    description:
      'The GitHub repository that lists it, as `owner/name`: whoever writes it is who is trusted.',
  });

const PluginDetail = z
  .strictObject({
    ...PluginSummary.shape,
    ...aboutShape,
    canManage: z.boolean(),
    source: z.string().openapi({ description: 'Its source’s title.' }),
    path: z.string().openapi({ description: 'Its folder in the repository, empty for the root.' }),
    listRepository: listRepository(),
    uncheckedCommit: uncheckedCommit(),
    given: z.enum(GIVEN_STATES).openapi({
      description:
        'Whether agent runs are given it. `nothing`: it has no skill for agents. `refused`: it has, ' +
        'and none of it can be given, as an admin approved it. `not_approved`, `missing`: what is ' +
        'stored is not what was approved, or is not there, until an admin approves it again.',
    }),
    notGiven: z.union([z.string(), z.null()]).openapi({
      description:
        'Why agent runs are given none of it, in words, or null (`given`, `nothing`). An update ' +
        'approves it again, at the same commit too.',
    }),
    dependencies: z.array(PluginDependencyView),
    neededBy: z
      .array(z.strictObject({ installId: z.string(), title: z.string() }))
      .openapi({ description: 'The installed plugins that need it.' }),
    ...PluginParts.shape,
    problemList: z.array(PluginProblem),
  })
  .openapi('PluginDetail', { description: 'An installed plugin, and everything it brought.' });

const CarriedFileView = z
  .strictObject({
    path: z.string().openapi({ description: 'Its path in the plugin.' }),
    sha256: z.string().openapi({ description: 'Of its text as UTF-8, 64 hex digits.' }),
    characters: z.number().int(),
    text: z.string().openapi({
      description: 'As a run gets it, its placeholders filled in. Untrusted.',
    }),
  })
  .openapi('PluginCarriedFile', { description: 'A file agent runs are given of a plugin.' });

const PluginCarriedView = z
  .strictObject({
    digest: z.string().openapi({
      description:
        'Of everything a run is given of the plugin, 64 hex digits. Sent back in `plugins`.',
    }),
    refused: z.union([z.string(), z.null()]).openapi({
      description:
        'Why agents are given none of it, in words, when it has skills for them: none of its files ' +
        'is listed then.',
    }),
    characters: z.number().int().openapi({ description: 'What its files hold together.' }),
    skills: z
      .array(
        z
          .strictObject({
            name: z.string().openapi({ description: '`<plugin>:<skill>`, as agents see it.' }),
            description: z.string(),
            path: z.string().openapi({ description: 'Its SKILL.md, in the plugin.' }),
            binaries: z.number().int().openapi({
              description: 'How many files of its folder are not text, and are not given.',
            }),
            withheld: z.number().int().openapi({
              description:
                'How many files of servers or hooks its SKILL.md names, which are not given.',
            }),
            files: z.array(CarriedFileView),
          })
          .openapi('PluginCarriedSkill'),
      )
      .openapi({ description: 'The skills offered to agents, each with its folder’s files.' }),
    shared: z.array(CarriedFileView).openapi({
      description: 'The files of no skill’s folder, which every skill may read.',
    }),
  })
  .openapi('PluginCarried', {
    description:
      'Everything agent runs are given of a plugin, and nothing else: what an approval covers.',
  });

const PreviewedPlugin = z
  .strictObject({
    name: z.string(),
    title: z.string(),
    description: z.string(),
    version: z.string().optional(),
    ...aboutShape,
    neededBy: z.union([z.string(), z.null()]).openapi({
      description: 'The name of the plugin that needs it, or null for the plugin itself.',
    }),
    repository: z.string(),
    path: z.string().openapi({ description: 'Its folder in the repository, empty for the root.' }),
    visibility: z.enum(VISIBILITIES),
    commit: commit().openapi({
      description: 'The commit read, 40 hex digits. Sent back under its name in `plugins`.',
    }),
    uncheckedCommit: uncheckedCommit(),
    dependencies: z.array(PluginDependencyView),
    counts: PluginCounts,
    carried: PluginCarriedView,
    ...PluginParts.shape,
    problems: z.array(PluginProblem),
  })
  .openapi('PreviewedPlugin', {
    description:
      'A plugin as its repository holds it at one commit, before it is installed. Nothing of it is kept.',
  });

const MissingPlugin = z
  .strictObject({
    name: z.string(),
    neededBy: z.string().openapi({ description: 'The name of the plugin that needs it.' }),
    message: z.string().openapi({ description: 'Why it is not installed.' }),
  })
  .openapi('MissingPlugin', { description: 'A plugin another needs that cannot be installed.' });

/** What a preview and an approval both name: what was read, whole. */
const previewShape = {
  sourceId: z.string(),
  source: z.string().openapi({ description: 'The source’s title.' }),
  listRepository: listRepository(),
  listCommit: commit().openapi({
    description: 'The commit the source’s list is of, 40 hex digits. Sent back to approve.',
  }),
  canManage: z.boolean(),
  name: z.string(),
  title: z.string(),
  missing: z.array(MissingPlugin).openapi({
    description: 'The plugins it needs that would not be installed with it, and why.',
  }),
};

const PluginPreview = z
  .strictObject({
    ...previewShape,
    installId: z.union([z.string(), z.null()]).openapi({
      description: 'The install, when the workspace has it installed from this source.',
    }),
    installedCommit: z.union([z.string(), z.null()]),
    plugins: z.array(PreviewedPlugin).openapi({
      description:
        'Every plugin an install would bring, in order: the plugin, then the plugins it needs.',
    }),
  })
  .openapi('PluginPreview', { description: 'Everything installing a plugin would bring.' });

const PartName = z
  .strictObject({
    kind: z.enum(['skill', 'mcpServer', 'agent', 'command', 'hook']),
    name: z.string().openapi({
      description: 'Its name. A hook has none, so its event, with what it matches and runs.',
    }),
  })
  .openapi('PluginPartName');

const SkillWritten = z
  .strictObject({
    name: z.string(),
    description: z.string(),
    personOnly: z.boolean().openapi({ description: 'Only a person may run it.' }),
    given: z
      .union([
        z.strictObject({
          name: z.string(),
          description: z.string(),
          binaries: z.number().int().openapi({
            description: 'How many files of its folder are not text, and are not given.',
          }),
          withheld: z.number().int().openapi({
            description: 'How many files of servers or hooks it names, which are not given.',
          }),
        }),
        z.null(),
      ])
      .openapi({ description: 'What agents are told of it, or null when they are not given it.' }),
  })
  .openapi('PluginSkillWritten');

const CarriedChangesView = z
  .strictObject({
    unchanged: z.boolean().openapi({
      description:
        'What was approved is what is stored, and agents would be given the very same. While it is ' +
        'false, at least one of `facts`, `skills` and `files` says what is not.',
    }),
    beforeUnknown: z.union([z.string(), z.null()]).openapi({
      description:
        'Why what agents are given now cannot be compared, in words: what was approved is not what ' +
        'is stored. Every fact, skill and file reads as new then.',
    }),
    facts: z
      .array(z.strictObject({ what: z.enum(PLUGIN_FACTS), from: z.string(), to: z.string() }))
      .openapi({ description: 'What names, describes or places the plugin, changed.' }),
    skills: z
      .array(
        z.strictObject({
          path: z.string().openapi({ description: 'Its folder in the plugin.' }),
          from: z.union([SkillWritten, z.null()]),
          to: z.union([SkillWritten, z.null()]),
        }),
      )
      .openapi({
        description:
          'The skills that come (`from` null), go (`to` null), or are named, described or offered ' +
          'otherwise.',
      }),
    files: z.strictObject({
      added: z.array(z.string()).openapi({
        description: 'Paths of the first plugin’s `carried`, which holds their texts.',
      }),
      removed: z.array(CarriedFileView),
      changed: z
        .array(z.strictObject({ path: z.string(), was: CarriedFileView }))
        .openapi({ description: 'Each as it was. `carried` holds it as it would be.' }),
    }),
  })
  .openapi('PluginCarriedChanges', { description: 'What agent runs would be given otherwise.' });

const PluginUpdatePreview = z
  .strictObject({
    ...previewShape,
    installId: z.string(),
    from: commit().openapi({ description: 'The commit it is at, 40 hex digits.' }),
    to: commit().openapi({ description: 'The commit it would move to, 40 hex digits.' }),
    changes: z
      .strictObject({
        added: z.array(PartName),
        removed: z.array(PartName),
        changed: z.array(PartName),
        carried: CarriedChangesView,
      })
      .openapi({ description: 'What the plugin itself would gain, lose and have written again.' }),
    plugins: z.array(PreviewedPlugin).openapi({
      description: 'The plugin as it would be, then the plugins it newly needs.',
    }),
  })
  .openapi('PluginUpdatePreview', { description: 'What updating an installed plugin would do.' });

const PluginInstalled = z
  .strictObject({
    installed: z.array(PluginSummary).openapi({
      description: 'The plugin, then the plugins it needs that were installed with it.',
    }),
    missing: z.array(MissingPlugin),
  })
  .openapi('PluginInstalled');

const PluginUpdated = z
  .strictObject({
    updated: z.array(PluginSummary).openapi({ description: 'The plugin, updated.' }),
    added: z.array(PluginSummary).openapi({
      description: 'The plugins it newly needs, installed with the update.',
    }),
    missing: z.array(MissingPlugin),
  })
  .openapi('PluginUpdated');

// What the routes take.

const NewPluginLink = z
  .object({
    link: z
      .string()
      .max(LINK_MAX)
      .openapi({
        description:
          'A GitHub repository (`owner/name`, or its https://github.com address), or the address of a ' +
          'plugin’s folder in one.',
      }),
  })
  .openapi('NewPluginLink');

const PluginApproval = z
  .object({
    listCommit: z.string().max(SHA_MAX).openapi({ description: 'The preview’s `listCommit`.' }),
    plugins: z
      .record(
        z.string().max(NAME_MAX),
        z.object({ commit: z.string().max(SHA_MAX), digest: z.string().max(SHA_MAX) }),
      )
      .openapi({
        description:
          'Each plugin of the preview’s `plugins`, by name, with its `commit` and its `carried.digest`: ' +
          'exactly those, each installed at exactly that commit, giving agents exactly that.',
      }),
  })
  .openapi('PluginApproval', {
    description: 'Exactly what the person saw in a preview, and approves.',
  });

// The refusals the routes share.

const invalidSource = json(
  z.union([
    z
      .strictObject({
        error: z.literal('invalid_source'),
        problems: z.array(PluginProblem),
      })
      .openapi('InvalidSource'),
    failure('invalid_request'),
  ]),
  'The link is not one Consola can read, or it leads to no plugin and no list of plugins ' +
    '(`invalid_source`, saying why). Or (`invalid_request`): ' +
    callerFailures[400].description +
    ' Or the body is not what the route takes.',
);

const invalidPlugin = json(
  z
    .strictObject({ error: z.literal('invalid_plugin'), problems: z.array(PluginProblem) })
    .openapi('InvalidPlugin'),
  'The plugin cannot be installed, as it was last read: its files are somewhere Consola does not ' +
    'read from or in a private repository of its own, it is too large, or it is no plugin. ' +
    '`problems` says which.',
);

const pluginMoved = failure('plugin_moved');
const PLUGIN_MOVED =
  'What would be installed is not exactly what was approved: the source’s list moved since, or a ' +
  'plugin is missing, extra, at another commit or would give agents something else ' +
  '(`plugin_moved`). Nothing changed; a new preview ' +
  'shows it as it is now.';

/** A 403 of its own: what a private source holds is opened only by who manages it. */
const PRIVATE_NOT_ALLOWED =
  'The source is a private repository, whose plugins only an owner or admin may open ' +
  '(`not_allowed`). Or: ';
const managersOfPrivate = json(
  z.union([failure('not_allowed'), callerFailures[403].content['application/json'].schema]),
  PRIVATE_NOT_ALLOWED + callerFailures[403].description,
);
const changersOfPrivate = json(
  z.union([failure('not_allowed'), ...CHANGE_REFUSED]),
  PRIVATE_NOT_ALLOWED + changeFailures[403].description,
);

const entryNotFound = json(
  z.union([failure('source_not_found'), failure('plugin_not_found')]),
  `${SOURCE_NOT_FOUND}, or the source lists no plugin of that name ` + '(`plugin_not_found`).',
);

const installNotFound = json(
  failure('plugin_not_found'),
  'The workspace has no installed plugin with that id.',
);

const pluginNotRead = failure('plugin_not_read');
const PLUGIN_NOT_READ =
  'Its files, or those of a plugin it needs, are not stored yet (`plugin_not_read`): ask for it to ' +
  'be read (`POST …/plugins/{name}/read`).';

export const getPlugins = createRoute({
  method: 'get',
  path: '/api/plugins',
  summary: 'The workspace’s plugins',
  description:
    'Where the workspace’s plugins come from, the plugins installed for it, and what they brought. ' +
    'Any member may read it. Nothing is asked of GitHub.',
  request: {},
  responses: { ...callerFailures, 200: json(PluginsView, 'The plugins and their sources.') },
});

// Registered before `/api/plugins/{installId}`, which would take it for an install's id.
export const getAvailablePlugins = createRoute({
  method: 'get',
  path: '/api/plugins/available',
  summary: 'Every plugin the workspace could install',
  description:
    'Every plugin of the lists Consola keeps and of the workspace’s private sources, installed or ' +
    'not, with what is inside each one that is stored. Any member may read it; inside a private ' +
    'source’s plugins, only an owner or admin sees. Nothing is asked of GitHub.',
  responses: {
    200: json(AvailablePlugins, 'The plugins.'),
    ...callerFailures,
  },
});

export const postPluginLink = createRoute({
  method: 'post',
  path: '/api/plugin-links',
  summary: 'Find the plugins a GitHub link leads to',
  description:
    'Looks up a GitHub link. A public repository, or a plugin’s folder in one, is kept as a source ' +
    'of kind `link`: pick its plugins from the answer; it goes after two hours with nothing ' +
    'installed. One of a list Consola keeps answers that list. A private repository the ' +
    'workspace’s GitHub connection covers becomes a source of kind `private`, whose plugins join ' +
    'the workspace’s list. Only an owner or admin may.',
  request: body(NewPluginLink),
  responses: {
    ...changeFailures,
    200: json(PluginSourceDetail, 'The source, with the plugins the link leads to.'),
    400: invalidSource,
    403: managersOnly,
    404: json(
      failure('repository_not_found'),
      `${REPOSITORY_NOT_FOUND[0]?.toUpperCase()}${REPOSITORY_NOT_FOUND.slice(1)}.`,
    ),
    415: unsupportedMediaType,
    503: gitHubStopped,
  },
});

export const getPluginSource = createRoute({
  method: 'get',
  path: '/api/plugin-sources/{sourceId}',
  summary: 'A source of plugins',
  description:
    'A source with the plugins it lists, as they are stored. Any member may read it. Nothing is ' +
    'asked of GitHub.',
  request: { params: sourceParams },
  responses: {
    ...callerFailures,
    200: json(PluginSourceDetail, 'The source.'),
    404: json(failure('source_not_found'), `${SOURCE_NOT_FOUND}.`),
  },
});

export const postPluginRead = createRoute({
  method: 'post',
  path: '/api/plugin-sources/{sourceId}/plugins/{name}/read',
  summary: 'Read a plugin from GitHub, if it has to be',
  description:
    'Reads the plugin, and the plugins it needs that the same source lists, unless what is stored ' +
    'is right still. It waits a few seconds, then says how the reading stands. A private source’s ' +
    'plugins are read by its sync alone: the answer says how that stands. Any member may; of a ' +
    'private source only an owner or admin.',
  request: { params: entryParams },
  responses: {
    ...changeFailures,
    200: json(PluginReading, 'How the reading stands.'),
    403: changersOfPrivate,
    404: entryNotFound,
  },
});

export const postPluginSourceSync = createRoute({
  method: 'post',
  path: '/api/plugin-sources/{sourceId}/sync',
  summary: 'Sync a source of plugins now',
  description:
    'Reads the source again, as its daily sync would, and so says which installed plugins have an ' +
    'update. No installed plugin changes. At most once in ten minutes. A long sync answers with ' +
    '`syncState` `syncing`, and goes on. Only an owner or admin may.',
  request: { params: sourceParams },
  responses: {
    ...changeFailures,
    200: json(PluginSourceView, 'The source, as it stands now.'),
    400: invalidSource,
    403: managersOnly,
    404: json(
      z.union([failure('source_not_found'), failure('repository_not_found')]),
      `${SOURCE_NOT_FOUND}, or ${REPOSITORY_NOT_FOUND}.`,
    ),
    503: gitHubStopped,
  },
});

export const deletePluginSource = createRoute({
  method: 'delete',
  path: '/api/plugin-sources/{sourceId}',
  summary: 'Remove a private source',
  description:
    'Forgets a private source and its files, once no plugin of it is installed. A list or a link ' +
    'is not removed (`source_not_found`). Only an owner or admin may.',
  request: { params: sourceParams },
  responses: {
    ...changeFailures,
    204: { description: 'Removed.' },
    403: managersOnly,
    404: json(failure('source_not_found'), `The workspace has no private source with that id.`),
    409: conflict(
      'Plugins of it are installed (`source_in_use`, naming them).',
      z
        .strictObject({
          error: z.literal('source_in_use'),
          plugins: z.array(z.strictObject({ installId: z.string(), title: z.string() })),
        })
        .openapi('SourceInUse'),
    ),
  },
});

export const getPluginPreview = createRoute({
  method: 'get',
  path: '/api/plugin-sources/{sourceId}/plugins/{name}',
  summary: 'What a plugin would bring',
  description:
    'The plugin and the plugins it needs, from their stored files, each at the commit an install ' +
    'would pin. Nothing is asked of GitHub. Any member may read it, but of a private source only ' +
    'an owner or admin.',
  request: { params: entryParams },
  responses: {
    ...callerFailures,
    200: json(PluginPreview, 'Everything an install would bring.'),
    403: managersOfPrivate,
    404: entryNotFound,
    409: conflict(PLUGIN_NOT_READ, pluginNotRead),
    422: invalidPlugin,
  },
});

export const postPluginInstall = createRoute({
  method: 'post',
  path: '/api/plugin-sources/{sourceId}/plugins/{name}/install',
  summary: 'Install a plugin for the workspace',
  description:
    'Installs the plugin and the plugins it needs, each with exactly the stored files of the ' +
    'commit the preview showed, and its list’s entry as it was approved. Nothing is ' +
    'asked of GitHub, and nothing of them changes until an owner or admin updates them. Only an ' +
    'owner or admin may.',
  request: { params: entryParams, ...body(PluginApproval) },
  responses: {
    ...changeFailures,
    201: json(PluginInstalled, 'Installed.'),
    400: invalidRequest,
    403: managersOnly,
    404: entryNotFound,
    409: conflict(
      `${PLUGIN_MOVED} Or it is installed from this source already (\`already_installed\`). ` +
        `Or: ${PLUGIN_NOT_READ}`,
      pluginMoved,
      failure('already_installed'),
      pluginNotRead,
    ),
    415: unsupportedMediaType,
    422: invalidPlugin,
  },
});

export const getPlugin = createRoute({
  method: 'get',
  path: '/api/plugins/{installId}',
  summary: 'An installed plugin',
  description:
    'What it brought, with the texts of its skills, subagents and commands, from the files kept ' +
    'when it was installed. Any member may read it.',
  request: { params: installParams },
  responses: {
    ...callerFailures,
    200: json(PluginDetail, 'The plugin.'),
    404: json(failure('plugin_not_found'), 'The workspace has no installed plugin with that id.'),
  },
});

export const getPluginUpdate = createRoute({
  method: 'get',
  path: '/api/plugins/{installId}/update',
  summary: 'What updating an installed plugin would do',
  description:
    'The plugin as an update would leave it, from its stored files: what that adds, removes and ' +
    'changes, and the plugins it newly needs. Nothing is asked of GitHub. Any member may read it, ' +
    'but of a private source only an owner or admin.',
  request: { params: installParams },
  responses: {
    ...callerFailures,
    200: json(PluginUpdatePreview, 'What the update would do.'),
    403: managersOfPrivate,
    404: installNotFound,
    409: conflict(
      `Its source no longer lists it (\`plugin_unlisted\`). Or: ${PLUGIN_NOT_READ}`,
      failure('plugin_unlisted'),
      pluginNotRead,
    ),
    422: invalidPlugin,
  },
});

export const postPluginUpdate = createRoute({
  method: 'post',
  path: '/api/plugins/{installId}/update',
  summary: 'Update an installed plugin',
  description:
    'Moves the plugin to exactly the stored files of the commit the preview of the update ' +
    'showed, with its list’s entry then, and installs the plugins it newly needs, each at ' +
    'the commit shown. Nothing is asked of GitHub. Only an owner or admin may.',
  request: { params: installParams, ...body(PluginApproval) },
  responses: {
    ...changeFailures,
    200: json(PluginUpdated, 'Updated.'),
    400: invalidRequest,
    403: managersOnly,
    404: installNotFound,
    409: conflict(
      `${PLUGIN_MOVED} Or its source no longer lists it (\`plugin_unlisted\`). Or: ` +
        PLUGIN_NOT_READ,
      pluginMoved,
      failure('plugin_unlisted'),
      pluginNotRead,
    ),
    415: unsupportedMediaType,
    422: invalidPlugin,
  },
});

export const deletePlugin = createRoute({
  method: 'delete',
  path: '/api/plugins/{installId}',
  summary: 'Remove an installed plugin',
  description:
    'Forgets the plugin and its files. One that another installed plugin needs stays until that ' +
    'one is removed. Only an owner or admin may.',
  request: { params: installParams },
  responses: {
    ...changeFailures,
    204: { description: 'Removed.' },
    403: managersOnly,
    404: json(failure('plugin_not_found'), 'The workspace has no installed plugin with that id.'),
    409: conflict(
      'Installed plugins need it (`plugin_needed`, naming them).',
      z
        .strictObject({
          error: z.literal('plugin_needed'),
          plugins: z.array(z.strictObject({ installId: z.string(), title: z.string() })),
        })
        .openapi('PluginNeeded'),
    ),
  },
});
