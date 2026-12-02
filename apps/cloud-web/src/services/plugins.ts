import { fileChanges } from '../domain/pluginGiven';
import type {
  AvailablePlugin,
  CarriedChanges,
  CarriedFile,
  CarriedSkill,
  MarketplaceDetail,
  MarketplaceView,
  MissingPlugin,
  NamedPlugin,
  PluginApproval,
  PluginCarried,
  PluginDetail,
  PluginFailure,
  PluginInstalled,
  PluginPartName,
  PluginPreview,
  PluginProblem,
  PluginSummary,
  PluginsView,
  PluginUpdated,
  PluginUpdatePreview,
  PreviewedPlugin,
} from '../domain/plugins';
import type { ApiOptions } from './api';
import { codeOf, UNAVAILABLE, workspaceCalls } from './workspaceCalls';

/*
 * Agent plugins (CON-268), from the API: the workspace's marketplaces and installed plugins, one
 * marketplace and one plugin, what a plugin or an update would bring, and adding, reading again,
 * installing, updating and removing. An install or an update sends back exactly what its preview
 * showed. Every call names the workspace the page shows, through `workspaceCalls`,
 * answers in domain types and never throws; anything it does not expect is `unavailable`. Nothing
 * of a plugin is logged.
 */

type Answer = { data?: unknown; error?: unknown; response: Response };
type Guard<Value> = (value: unknown) => value is Value;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);
const isTextOrNone = (value: unknown): value is string | undefined =>
  value === undefined || isText(value);

function listOf<Value>(value: unknown, guard: Guard<Value>): value is Value[] {
  return Array.isArray(value) && value.every(guard);
}

/** Whether every one of `keys` is a text in `value`. */
function hasTexts(value: Record<string, unknown>, ...keys: string[]): boolean {
  return keys.every((key) => isText(value[key]));
}

const PARTS = ['skills', 'mcpServers', 'agents', 'commands', 'hooks'];

const isProblem = (value: unknown): value is PluginProblem =>
  isObject(value) && hasTexts(value, 'path', 'message');

const isCounts = (value: unknown): boolean =>
  isObject(value) && PARTS.every((part) => Number.isInteger(value[part]));

function isSummary(value: unknown): value is PluginSummary {
  return (
    isObject(value) &&
    hasTexts(value, 'installId', 'name', 'title', 'description', 'marketplaceId') &&
    hasTexts(value, 'repository', 'commit', 'installedAt', 'installedBy') &&
    isTextOrNone(value.version) &&
    isTextOrNull(value.updateAvailable) &&
    isCounts(value.counts) &&
    Number.isInteger(value.problems)
  );
}

const SYNC_STATES: ReadonlySet<unknown> = new Set(['ok', 'syncing', 'failed']);

function isMarketplace(value: unknown): value is MarketplaceView {
  return (
    isObject(value) &&
    hasTexts(value, 'marketplaceId', 'repository', 'title', 'description', 'visibility') &&
    hasTexts(value, 'commit', 'readAt') &&
    isTextOrNone(value.ref) &&
    Number.isInteger(value.pluginCount) &&
    Number.isInteger(value.readCount) &&
    typeof value.syncWaiting === 'boolean' &&
    listOf(value.problems, isProblem) &&
    SYNC_STATES.has(value.syncState) &&
    [value.syncedAt, value.syncedCommit, value.syncProblem, value.nextSyncAt].every(isTextOrNull)
  );
}

const isSource = (value: unknown): boolean =>
  isObject(value) &&
  ((value.kind === 'path' && isText(value.path)) ||
    (value.kind === 'github' && isText(value.repository)) ||
    (value.kind === 'unsupported' && isText(value.message)));

const ENTRY_STATES: ReadonlySet<unknown> = new Set(['ready', 'refused', 'pending']);

const isEntry = (value: unknown): value is MarketplaceDetail['entries'][number] =>
  isObject(value) &&
  hasTexts(value, 'name', 'title', 'description') &&
  listOf(value.keywords, isText) &&
  isSource(value.source) &&
  isTextOrNull(value.installId) &&
  ENTRY_STATES.has(value.state) &&
  isTextOrNull(value.commit) &&
  isTextOrNull(value.problem) &&
  [value.version, value.category, value.author, value.homepage].every(isTextOrNone);

const isAvailable = (value: unknown): value is AvailablePlugin =>
  isObject(value) &&
  hasTexts(value, 'marketplaceId', 'name', 'title', 'description') &&
  listOf(value.keywords, isText) &&
  isSource(value.source) &&
  isTextOrNull(value.installId) &&
  ENTRY_STATES.has(value.state) &&
  isTextOrNull(value.commit) &&
  isTextOrNull(value.problem) &&
  [value.version, value.category, value.author].every(isTextOrNone) &&
  (value.counts === null || isCounts(value.counts)) &&
  listOf(value.serverHosts, isText);

const isMarketplaceDetail = (value: unknown): value is MarketplaceDetail =>
  isObject(value) &&
  typeof value.canManage === 'boolean' &&
  isTextOrNone(value.owner) &&
  listOf(value.entries, isEntry) &&
  isMarketplace(value);

// What a plugin brings: a part on its own, and a row of it that names its plugin.

type Row = Record<string, unknown>;
const named = (value: unknown): value is Row =>
  isObject(value) && hasTexts(value, 'name', 'description', 'path');
const isSkill = (value: unknown): value is Row =>
  named(value) && typeof value.personOnly === 'boolean';
const isAgent = (value: unknown): value is Row => named(value) && isTextOrNone(value.model);

function isServer(value: unknown): value is Row {
  return (
    isObject(value) &&
    hasTexts(value, 'name', 'transport') &&
    isTextOrNone(value.url) &&
    isTextOrNone(value.command) &&
    isObject(value.headers) &&
    Object.values(value.headers).every(isText) &&
    listOf(value.args, isText) &&
    listOf(value.needs, isText) &&
    typeof value.connectable === 'boolean'
  );
}

const isHook = (value: unknown): value is Row =>
  isObject(value) &&
  hasTexts(value, 'event', 'type') &&
  isTextOrNone(value.matcher) &&
  isTextOrNone(value.command);

/** A row of every plugin's list: the part, and the plugin it came from. */
const from =
  (guard: Guard<Row>) =>
  (value: unknown): value is Row =>
    guard(value) && hasTexts(value, 'installId', 'plugin', 'marketplace');

/** A part whose text came with it. */
const withText =
  (guard: Guard<Row>) =>
  (value: unknown): value is Row =>
    guard(value) && isText(value.text);

const isComponents = (value: unknown): boolean =>
  isObject(value) &&
  listOf(value.skills, from(isSkill)) &&
  listOf(value.mcpServers, from(isServer)) &&
  listOf(value.agents, from(isAgent)) &&
  listOf(value.commands, from(named)) &&
  listOf(value.hooks, from(isHook));

const holdsParts = (value: Row): boolean =>
  listOf(value.skills, withText(isSkill)) &&
  listOf(value.mcpServers, isServer) &&
  listOf(value.agents, withText(isAgent)) &&
  listOf(value.commands, withText(named)) &&
  listOf(value.hooks, isHook) &&
  listOf(value.unused, isText);

const isDependency = (value: unknown): value is Row =>
  isObject(value) &&
  hasTexts(value, 'name', 'status') &&
  isTextOrNone(value.marketplace) &&
  isTextOrNull(value.installId);

const isNamedPlugin = (value: unknown): value is NamedPlugin =>
  isObject(value) && hasTexts(value, 'installId', 'title');

const isSuggested = (value: unknown): value is Row =>
  isObject(value) && hasTexts(value, 'repository', 'title', 'description');

const GITHUB: ReadonlySet<unknown> = new Set(['connected', 'not_connected', 'not_configured']);

function isPlugins(value: unknown): value is PluginsView {
  return (
    isObject(value) &&
    typeof value.canManage === 'boolean' &&
    GITHUB.has(value.gitHub) &&
    listOf(value.marketplaces, isMarketplace) &&
    listOf(value.suggested, isSuggested) &&
    listOf(value.plugins, isSummary) &&
    isComponents(value.components)
  );
}

const isCarriedFile = (value: unknown): value is CarriedFile =>
  isObject(value) &&
  hasTexts(value, 'path', 'sha256', 'text') &&
  Number.isInteger(value.characters);

const isCarriedSkill = (value: unknown): value is CarriedSkill =>
  isObject(value) &&
  hasTexts(value, 'name', 'description', 'path') &&
  Number.isInteger(value.binaries) &&
  Number.isInteger(value.withheld) &&
  listOf(value.files, isCarriedFile);

const isCarried = (value: unknown): value is PluginCarried =>
  isObject(value) &&
  isText(value.digest) &&
  value.digest !== '' &&
  isTextOrNull(value.refused) &&
  Number.isInteger(value.characters) &&
  listOf(value.skills, isCarriedSkill) &&
  listOf(value.shared, isCarriedFile);

const isPreviewed = (value: unknown): value is PreviewedPlugin =>
  isObject(value) &&
  isCarried(value.carried) &&
  isTextOrNull(value.uncheckedCommit) &&
  hasTexts(value, 'name', 'title', 'description', 'repository', 'path', 'commit', 'visibility') &&
  isTextOrNull(value.neededBy) &&
  [value.version, value.author, value.homepage, value.license].every(isTextOrNone) &&
  listOf(value.dependencies, isDependency) &&
  isCounts(value.counts) &&
  holdsParts(value) &&
  listOf(value.problems, isProblem);

const isMissing = (value: unknown): value is MissingPlugin =>
  isObject(value) && hasTexts(value, 'name', 'neededBy', 'message');

/** What every preview holds: what was read, and the plugins it would bring, the plugin first. */
const isWhole = (value: Row): boolean =>
  hasTexts(value, 'marketplaceId', 'marketplace', 'marketplaceRepository', 'name', 'title') &&
  isText(value.marketplaceCommit) &&
  typeof value.canManage === 'boolean' &&
  listOf(value.missing, isMissing) &&
  listOf(value.plugins, isPreviewed) &&
  value.plugins.length > 0;

const isPreview = (value: unknown): value is PluginPreview =>
  isObject(value) &&
  isWhole(value) &&
  isTextOrNull(value.installId) &&
  isTextOrNull(value.installedCommit);

const KINDS: ReadonlySet<unknown> = new Set(['skill', 'mcpServer', 'agent', 'command', 'hook']);

const isPartName = (value: unknown): value is PluginPartName =>
  isObject(value) && KINDS.has(value.kind) && isText(value.name);

const FACTS: ReadonlySet<unknown> = new Set([
  'name',
  'title',
  'description',
  'version',
  'repository',
  'folder',
  'marketplace',
]);

const isFactChange = (value: unknown): value is Row =>
  isObject(value) && FACTS.has(value.what) && hasTexts(value, 'from', 'to');

const isGivenOf = (value: unknown): boolean =>
  value === null ||
  (isObject(value) &&
    hasTexts(value, 'name', 'description') &&
    Number.isInteger(value.binaries) &&
    Number.isInteger(value.withheld));

const isSkillWritten = (value: unknown): boolean =>
  isObject(value) &&
  hasTexts(value, 'name', 'description') &&
  typeof value.personOnly === 'boolean' &&
  isGivenOf(value.given);

const isSkillChange = (value: unknown): value is Row =>
  isObject(value) &&
  isText(value.path) &&
  (value.from !== null || value.to !== null) &&
  [value.from, value.to].every((skill) => skill === null || isSkillWritten(skill));

const isFileChange = (value: unknown): value is Row =>
  isObject(value) && isText(value.path) && isCarriedFile(value.was);

const isCarriedChanges = (value: unknown): value is CarriedChanges =>
  isObject(value) &&
  typeof value.unchanged === 'boolean' &&
  isTextOrNull(value.beforeUnknown) &&
  listOf(value.facts, isFactChange) &&
  listOf(value.skills, isSkillChange) &&
  isObject(value.files) &&
  listOf(value.files.added, isText) &&
  listOf(value.files.removed, isCarriedFile) &&
  listOf(value.files.changed, isFileChange);

const isChanges = (value: unknown): value is PluginUpdatePreview['changes'] =>
  isObject(value) &&
  listOf(value.added, isPartName) &&
  listOf(value.removed, isPartName) &&
  listOf(value.changed, isPartName) &&
  isCarriedChanges(value.carried);

/** Whether every file an update lists is there to be read: one that is not is no preview. */
function changesAreShown(preview: PluginUpdatePreview): boolean {
  const [plugin] = preview.plugins;
  return (
    plugin !== undefined && fileChanges(preview.changes.carried.files, plugin.carried) !== null
  );
}

const isUpdatePreview = (value: unknown): value is PluginUpdatePreview =>
  isObject(value) &&
  isWhole(value) &&
  hasTexts(value, 'installId', 'from', 'to') &&
  isChanges(value.changes);

/** An update's preview whose every changed file can be read. */
const updatePreviewOf = (value: unknown): PluginUpdatePreview | null =>
  isUpdatePreview(value) && changesAreShown(value) ? value : null;

const GIVEN_STATES: ReadonlySet<unknown> = new Set([
  'given',
  'nothing',
  'refused',
  'not_approved',
  'missing',
]);

const isDetail = (value: unknown): value is PluginDetail =>
  isObject(value) &&
  typeof value.canManage === 'boolean' &&
  hasTexts(value, 'marketplace', 'path', 'marketplaceRepository') &&
  [value.uncheckedCommit, value.notGiven].every(isTextOrNull) &&
  GIVEN_STATES.has(value.given) &&
  [value.author, value.homepage, value.license].every(isTextOrNone) &&
  listOf(value.dependencies, isDependency) &&
  listOf(value.neededBy, isNamedPlugin) &&
  holdsParts(value) &&
  listOf(value.problemList, isProblem) &&
  isSummary(value);

const isInstalled = (value: unknown): value is PluginInstalled =>
  isObject(value) && listOf(value.installed, isSummary) && listOf(value.missing, isMissing);

const isUpdated = (value: unknown): value is PluginUpdated =>
  isObject(value) &&
  listOf(value.updated, isSummary) &&
  listOf(value.added, isSummary) &&
  listOf(value.missing, isMissing);

// What went wrong.

/** The problems an answer carries, or none when it carries none this page can read. */
function problemsOf(error: unknown): PluginProblem[] {
  return isObject(error) && listOf(error.problems, isProblem) ? error.problems : [];
}

/**
 * A limit's answer: the API's words, kept as text, and when it resets. Words that are not text are
 * none, and a reset that is not text is none: the page then says its own and offers Try again.
 */
function rateLimitOf(error: unknown): PluginFailure {
  const message = isObject(error) && isText(error.message) ? error.message : null;
  const resetsAt = isObject(error) && isText(error.resetsAt) ? error.resetsAt : null;
  return { kind: 'github-rate-limited', message, resetsAt };
}

/** The plugins an answer names, or none. */
function pluginsOf(error: unknown): NamedPlugin[] {
  return isObject(error) && listOf(error.plugins, isNamedPlugin) ? error.plugins : [];
}

/** The failure an answer is, by its code; anything this build does not know is `unavailable`. */
function failureOf(answer: Answer): PluginFailure {
  const { error } = answer;
  switch (codeOf(error)) {
    case 'not_allowed':
      return { kind: 'not-allowed' };
    case 'marketplace_not_found':
      return { kind: 'marketplace-not-found' };
    case 'plugin_not_found':
      return { kind: 'plugin-not-found' };
    case 'repository_not_found':
      return { kind: 'repository-not-found' };
    case 'repository_unavailable':
      return { kind: 'repository-unavailable' };
    case 'github_rate_limited':
      return rateLimitOf(error);
    case 'marketplace_exists':
      return { kind: 'marketplace-exists' };
    case 'invalid_marketplace':
      return { kind: 'invalid-marketplace', problems: problemsOf(error) };
    case 'invalid_plugin':
      return { kind: 'invalid-plugin', problems: problemsOf(error) };
    case 'plugin_moved':
      return { kind: 'plugin-moved' };
    case 'already_installed':
      return { kind: 'already-installed' };
    case 'plugin_unlisted':
      return { kind: 'plugin-unlisted' };
    case 'plugin_not_synced':
      return { kind: 'plugin-not-synced' };
    case 'marketplace_in_use':
      return { kind: 'marketplace-in-use', plugins: pluginsOf(error) };
    case 'plugin_needed':
      return { kind: 'plugin-needed', plugins: pluginsOf(error) };
    default:
      return UNAVAILABLE;
  }
}

type Workspace = { id: string };

export type PluginsService = {
  load(workspace: Workspace): Promise<{ kind: 'loaded'; plugins: PluginsView } | PluginFailure>;
  /** Every plugin the workspace's marketplaces list, installed or not. */
  available(
    workspace: Workspace,
  ): Promise<{ kind: 'loaded'; plugins: AvailablePlugin[] } | PluginFailure>;
  /** Sends no `ref` for one left empty, which is the repository's default branch. */
  addMarketplace(
    workspace: Workspace,
    marketplace: { repository: string; ref: string },
  ): Promise<{ kind: 'added'; marketplace: MarketplaceView } | PluginFailure>;
  loadMarketplace(
    workspace: Workspace,
    marketplaceId: string,
  ): Promise<{ kind: 'loaded'; marketplace: MarketplaceDetail } | PluginFailure>;
  refreshMarketplace(
    workspace: Workspace,
    marketplaceId: string,
  ): Promise<{ kind: 'refreshed'; marketplace: MarketplaceDetail } | PluginFailure>;
  removeMarketplace(
    workspace: Workspace,
    marketplaceId: string,
  ): Promise<{ kind: 'removed' } | PluginFailure>;
  preview(
    workspace: Workspace,
    marketplaceId: string,
    name: string,
  ): Promise<{ kind: 'loaded'; preview: PluginPreview } | PluginFailure>;
  /** `approval` is exactly what the preview showed. */
  install(
    workspace: Workspace,
    marketplaceId: string,
    name: string,
    approval: PluginApproval,
  ): Promise<{ kind: 'installed'; answer: PluginInstalled } | PluginFailure>;
  loadPlugin(
    workspace: Workspace,
    installId: string,
  ): Promise<{ kind: 'loaded'; plugin: PluginDetail } | PluginFailure>;
  previewUpdate(
    workspace: Workspace,
    installId: string,
  ): Promise<{ kind: 'loaded'; preview: PluginUpdatePreview } | PluginFailure>;
  update(
    workspace: Workspace,
    installId: string,
    approval: PluginApproval,
  ): Promise<{ kind: 'updated'; answer: PluginUpdated } | PluginFailure>;
  remove(workspace: Workspace, installId: string): Promise<{ kind: 'removed' } | PluginFailure>;
};

/** The plugins service. The page uses `pluginsService`; a test builds its own. */
export function createPluginsService(options: ApiOptions = {}): PluginsService {
  const onWorkspace = workspaceCalls(options);

  /** Runs a call and reads its answer: `read` on `status`, else the failure it is. */
  async function reading<Read>(
    workspace: Workspace,
    status: number,
    call: Parameters<typeof onWorkspace<Answer>>[1],
    read: (data: unknown) => Read | null,
  ): Promise<Read | PluginFailure> {
    try {
      const answer = await onWorkspace(workspace.id, call);
      if ('kind' in answer) return answer;
      if (answer.response.status !== status) return failureOf(answer);
      return read(answer.data) ?? UNAVAILABLE;
    } catch {
      return UNAVAILABLE;
    }
  }

  return {
    load: (workspace) =>
      reading(
        workspace,
        200,
        (api) => api.GET('/api/plugins'),
        (data) => (isPlugins(data) ? { kind: 'loaded', plugins: data } : null),
      ),

    available: (workspace) =>
      reading(
        workspace,
        200,
        (api) => api.GET('/api/plugins/available'),
        (data) =>
          isObject(data) && listOf(data.plugins, isAvailable)
            ? { kind: 'loaded', plugins: data.plugins }
            : null,
      ),

    addMarketplace: (workspace, { repository, ref }) =>
      reading(
        workspace,
        201,
        (api) =>
          api.POST('/api/plugin-marketplaces', {
            body: { repository, ...(ref.trim() === '' ? {} : { ref: ref.trim() }) },
          }),
        (data) => (isMarketplace(data) ? { kind: 'added', marketplace: data } : null),
      ),

    loadMarketplace: (workspace, marketplaceId) =>
      reading(
        workspace,
        200,
        (api) =>
          api.GET('/api/plugin-marketplaces/{marketplaceId}', {
            params: { path: { marketplaceId } },
          }),
        (data) => (isMarketplaceDetail(data) ? { kind: 'loaded', marketplace: data } : null),
      ),

    refreshMarketplace: (workspace, marketplaceId) =>
      reading(
        workspace,
        200,
        (api) =>
          api.POST('/api/plugin-marketplaces/{marketplaceId}/refresh', {
            params: { path: { marketplaceId } },
          }),
        (data) => (isMarketplaceDetail(data) ? { kind: 'refreshed', marketplace: data } : null),
      ),

    removeMarketplace: (workspace, marketplaceId) =>
      reading(
        workspace,
        204,
        (api) =>
          api.DELETE('/api/plugin-marketplaces/{marketplaceId}', {
            params: { path: { marketplaceId } },
          }),
        () => ({ kind: 'removed' }),
      ),

    preview: (workspace, marketplaceId, name) =>
      reading(
        workspace,
        200,
        (api) =>
          api.GET('/api/plugin-marketplaces/{marketplaceId}/plugins/{name}', {
            params: { path: { marketplaceId, name } },
          }),
        (data) => (isPreview(data) ? { kind: 'loaded', preview: data } : null),
      ),

    install: (workspace, marketplaceId, name, approval) =>
      reading(
        workspace,
        201,
        (api) =>
          api.POST('/api/plugin-marketplaces/{marketplaceId}/plugins/{name}/install', {
            params: { path: { marketplaceId, name } },
            body: approval,
          }),
        (data) => (isInstalled(data) ? { kind: 'installed', answer: data } : null),
      ),

    loadPlugin: (workspace, installId) =>
      reading(
        workspace,
        200,
        (api) => api.GET('/api/plugins/{installId}', { params: { path: { installId } } }),
        (data) => (isDetail(data) ? { kind: 'loaded', plugin: data } : null),
      ),

    previewUpdate: (workspace, installId) =>
      reading(
        workspace,
        200,
        (api) => api.GET('/api/plugins/{installId}/update', { params: { path: { installId } } }),
        (data) => {
          const preview = updatePreviewOf(data);
          return preview === null ? null : { kind: 'loaded', preview };
        },
      ),

    update: (workspace, installId, approval) =>
      reading(
        workspace,
        200,
        (api) =>
          api.POST('/api/plugins/{installId}/update', {
            params: { path: { installId } },
            body: approval,
          }),
        (data) => (isUpdated(data) ? { kind: 'updated', answer: data } : null),
      ),

    remove: (workspace, installId) =>
      reading(
        workspace,
        204,
        (api) => api.DELETE('/api/plugins/{installId}', { params: { path: { installId } } }),
        () => ({ kind: 'removed' }),
      ),
  };
}

export const pluginsService = createPluginsService();
