import type {
  MarketplaceDetail,
  MarketplaceView,
  NamedPlugin,
  PluginDetail,
  PluginFailure,
  PluginInstalled,
  PluginPreview,
  PluginProblem,
  PluginSummary,
  PluginsView,
} from '../domain/plugins';
import type { ApiOptions } from './api';
import { codeOf, UNAVAILABLE, workspaceCalls } from './workspaceCalls';

/*
 * Agent plugins (CON-268), from the API: the workspace's marketplaces and installed plugins, one
 * marketplace and one plugin, what a plugin would bring, and adding, reading again, installing,
 * updating and removing. Every call names the workspace the page shows, through `workspaceCalls`,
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

function isMarketplace(value: unknown): value is MarketplaceView {
  return (
    isObject(value) &&
    hasTexts(value, 'marketplaceId', 'repository', 'title', 'description', 'visibility') &&
    hasTexts(value, 'commit', 'readAt') &&
    isTextOrNone(value.ref) &&
    Number.isInteger(value.pluginCount) &&
    listOf(value.problems, isProblem)
  );
}

const isSource = (value: unknown): boolean =>
  isObject(value) &&
  ((value.kind === 'path' && isText(value.path)) ||
    (value.kind === 'github' && isText(value.repository)) ||
    (value.kind === 'unsupported' && isText(value.message)));

const isEntry = (value: unknown): value is MarketplaceDetail['entries'][number] =>
  isObject(value) &&
  hasTexts(value, 'name', 'title', 'description') &&
  listOf(value.keywords, isText) &&
  isSource(value.source) &&
  isTextOrNull(value.installId) &&
  [value.version, value.category, value.author, value.homepage].every(isTextOrNone);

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

function isPreview(value: unknown): value is PluginPreview {
  return (
    isObject(value) &&
    hasTexts(value, 'marketplaceId', 'marketplace', 'name', 'title', 'description') &&
    hasTexts(value, 'repository', 'path', 'commit') &&
    isTextOrNull(value.installId) &&
    isTextOrNull(value.installedCommit) &&
    [value.version, value.author, value.homepage, value.license].every(isTextOrNone) &&
    listOf(value.dependencies, isDependency) &&
    isCounts(value.counts) &&
    holdsParts(value) &&
    listOf(value.problems, isProblem)
  );
}

const isDetail = (value: unknown): value is PluginDetail =>
  isObject(value) &&
  typeof value.canManage === 'boolean' &&
  hasTexts(value, 'marketplace', 'path') &&
  [value.author, value.homepage, value.license].every(isTextOrNone) &&
  listOf(value.dependencies, isDependency) &&
  listOf(value.neededBy, isNamedPlugin) &&
  holdsParts(value) &&
  listOf(value.problemList, isProblem) &&
  isSummary(value);

const isMissing = (value: unknown): value is PluginInstalled['missing'][number] =>
  isObject(value) && hasTexts(value, 'name', 'neededBy', 'message');

const isInstalled = (value: unknown): value is PluginInstalled =>
  isObject(value) && listOf(value.installed, isSummary) && listOf(value.missing, isMissing);

// What went wrong.

/** The problems an answer carries, or none when it carries none this page can read. */
function problemsOf(error: unknown): PluginProblem[] {
  return isObject(error) && listOf(error.problems, isProblem) ? error.problems : [];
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
  load(
    workspace: Workspace,
  ): Promise<{ kind: 'loaded'; plugins: PluginsView } | PluginFailure>;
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
  /** `sha` is the commit the person saw in the preview. */
  install(
    workspace: Workspace,
    marketplaceId: string,
    name: string,
    sha: string,
  ): Promise<{ kind: 'installed'; answer: PluginInstalled } | PluginFailure>;
  loadPlugin(
    workspace: Workspace,
    installId: string,
  ): Promise<{ kind: 'loaded'; plugin: PluginDetail } | PluginFailure>;
  update(
    workspace: Workspace,
    installId: string,
    sha: string,
  ): Promise<{ kind: 'updated'; plugin: PluginDetail } | PluginFailure>;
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

    install: (workspace, marketplaceId, name, sha) =>
      reading(
        workspace,
        201,
        (api) =>
          api.POST('/api/plugin-marketplaces/{marketplaceId}/plugins/{name}/install', {
            params: { path: { marketplaceId, name } },
            body: { sha },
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

    update: (workspace, installId, sha) =>
      reading(
        workspace,
        200,
        (api) =>
          api.POST('/api/plugins/{installId}/update', {
            params: { path: { installId } },
            body: { sha },
          }),
        (data) => (isDetail(data) ? { kind: 'updated', plugin: data } : null),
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
