import { isFactoryFieldProblem } from '../domain/factories';
import type {
  FactoriesState,
  Factory,
  FactoryChange,
  FactoryRead,
  FactorySave,
  FactoryTemplate,
  FactoryVersion,
  TemplatesAnswer,
} from '../domain/factories';
import type { FactoryIssue } from '../domain/factoryProblems';
import type { StarAnswer } from '../domain/factoryStars';
import type { Api, ApiOptions } from './api';
import { codeOf, UNAVAILABLE, workspaceCalls } from './workspaceCalls';
import type { Refusal } from './workspaceCalls';

/*
 * A workspace's factories, from the API, for the workspace the page shows (`workspaceCalls.ts`:
 * the header, and the caller's refusals every route shares). The API decides who sees which
 * factory, so the list is shown exactly as it comes, and the teams beside it are the API's list
 * for the person too: they name each factory's team, and they are the teams a factory may be
 * made for or moved to.
 *
 * Every call answers in domain types. Anything a call does not expect, an API that does not
 * answer included, is `unavailable`.
 */

/** A factory as an API may list one: with its alias, or, deployed before aliases, none. */
type ListedFactory = Omit<Factory, 'alias'> & { alias?: string | null };

/** Whether `value` has a factory's shape, as far as the page reads one, its alias or not. */
function isListedFactory(value: unknown): value is ListedFactory {
  if (typeof value !== 'object' || value === null) return false;
  const { id, name, alias, teamId, source } = value as Record<string, unknown>;
  return (
    typeof id === 'string' &&
    typeof name === 'string' &&
    (alias === undefined || alias === null || typeof alias === 'string') &&
    typeof teamId === 'string' &&
    typeof source === 'object' &&
    source !== null
  );
}

/**
 * `value` as a factory, as far as the page reads one, or null. Its alias is read leniently: an API
 * deployed before aliases gives none, and a rolling deploy may serve the page from one for a
 * moment, so a missing alias reads as unknown (`''`) and the list still shows. Nothing sends that
 * back: a rename sends only the field the person typed, checked first (`checkFactoryAlias` refuses
 * an empty one), and a `factory.yml` the page writes takes the alias the name suggests
 * (`identityOf`).
 */
function factoryOf(value: unknown): Factory | null {
  return isListedFactory(value) ? { ...value, alias: value.alias ?? '' } : null;
}

/** `values` as factories, when every one reads as one (`factoryOf`); else null. */
function factoriesOf(values: unknown): Factory[] | null {
  if (!Array.isArray(values)) return null;
  const read = values.map(factoryOf);
  return read.every((factory) => factory !== null) ? read : null;
}

/** Whether `value` has an issue's shape, as far as the page reads one. */
function isIssue(value: unknown): value is FactoryIssue {
  if (typeof value !== 'object' || value === null) return false;
  const { message, file, line, cause } = value as Record<string, unknown>;
  return (
    typeof message === 'string' &&
    (file === undefined || typeof file === 'string') &&
    (line === undefined || typeof line === 'number') &&
    (cause === undefined || typeof cause === 'string')
  );
}

/** Whether `value` has a version's shape, its files included, as far as the page reads one. */
function isVersion(value: unknown): value is FactoryVersion {
  if (typeof value !== 'object' || value === null) return false;
  const { version, savedAt, files } = value as Record<string, unknown>;
  return (
    typeof version === 'number' &&
    typeof savedAt === 'string' &&
    Array.isArray(files) &&
    files.every(
      (file) =>
        typeof file === 'object' &&
        file !== null &&
        typeof (file as Record<string, unknown>).path === 'string' &&
        typeof (file as Record<string, unknown>).content === 'string',
    )
  );
}

/** Whether `value` is an object whose `keys` all hold text. */
function hasText(value: unknown, keys: readonly string[]): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return keys.every((key) => typeof record[key] === 'string');
}

const CONNECTION_USES: readonly unknown[] = ['required', 'optional', 'unused'] satisfies Array<
  FactoryTemplate['connections']['github']
>;

const AGENT_TYPES: readonly unknown[] = [
  'CUSTOM',
  'ORCHESTRATOR',
  'TRIAGE',
  'SPEC',
  'IMPLEMENT',
  'REVIEW',
  'VERIFY',
] satisfies Array<FactoryTemplate['agents'][number]['agentType']>;

/** Whether `value` says how a template uses each connection, in words the page knows. */
function isConnections(value: unknown): value is FactoryTemplate['connections'] {
  if (typeof value !== 'object' || value === null) return false;
  const { github, slack } = value as Record<string, unknown>;
  return CONNECTION_USES.includes(github) && CONNECTION_USES.includes(slack);
}

/** Whether `value` is one of a template's agents, of a kind the page knows. */
function isTemplateAgent(value: unknown): boolean {
  return (
    hasText(value, ['name', 'description']) &&
    AGENT_TYPES.includes((value as Record<string, unknown>).agentType)
  );
}

/** Whether `value` has a template's shape, its files included, as far as the page reads one. */
function isTemplate(value: unknown): value is FactoryTemplate {
  if (!hasText(value, ['id', 'name', 'summary', 'description'])) return false;
  const { connections, agents, starts, files } = value as Record<string, unknown>;
  return (
    isConnections(connections) &&
    Array.isArray(agents) &&
    agents.every(isTemplateAgent) &&
    Array.isArray(starts) &&
    starts.every((start) => hasText(start, ['provider', 'event'])) &&
    Array.isArray(files) &&
    files.every((file) => hasText(file, ['path', 'content']))
  );
}

export type FactoriesService = {
  /** The factories the person sees in `workspace`, and the teams the API lists for them. */
  loadFactories(workspace: { id: string }): Promise<FactoriesState>;
  /** One factory the person sees, with its latest version's files. */
  loadFactory(workspace: { id: string }, factoryId: string): Promise<FactoryRead>;
  /**
   * Makes a factory owned by `teamId`, its files stored by Consola: its first version holds a
   * `factory.yml` naming it, alone.
   */
  createFactory(
    workspace: { id: string },
    factory: { name: string; alias: string; teamId: string },
  ): Promise<FactoryChange>;
  /**
   * Gives the factory a new name or alias: the API saves it as the factory's next version, its
   * latest files with `factory.yml` renamed, by the person.
   */
  renameFactory(
    workspace: { id: string },
    factoryId: string,
    change: { name: string } | { alias: string },
  ): Promise<FactoryChange>;
  /** Gives the factory to another team, which owns it from then on. */
  moveFactory(workspace: { id: string }, factoryId: string, teamId: string): Promise<FactoryChange>;
  /**
   * Saves `files`, every file of the factory, as its next version, made from `baseVersion`: the
   * API stores it only while that is still the latest, and only if the files keep the schema.
   */
  saveFactory(
    workspace: { id: string },
    factoryId: string,
    save: { baseVersion: number; files: ReadonlyArray<{ path: string; content: string }> },
  ): Promise<FactorySave>;
  /** The ready-made files a person can add to a factory (the same for every workspace). */
  loadTemplates(workspace: { id: string }): Promise<TemplatesAnswer>;
  /**
   * Stars the factory for the person, or takes their star off it. Either is safe to send again:
   * a second star keeps when it was first starred.
   */
  setStar(workspace: { id: string }, factoryId: string, starred: boolean): Promise<StarAnswer>;
};

/** An answer's `issues`, when it holds issues every one of which reads as one; else null. */
function issuesOf(body: unknown): FactoryIssue[] | null {
  const issues = typeof body === 'object' && body !== null && 'issues' in body ? body.issues : null;
  return Array.isArray(issues) && issues.every(isIssue) ? issues : null;
}

/** An answer's `latestVersion`, when it is a number; else null. */
function latestVersionOf(body: unknown): number | null {
  const latest =
    typeof body === 'object' && body !== null && 'latestVersion' in body
      ? body.latestVersion
      : null;
  return typeof latest === 'number' ? latest : null;
}

/** What a change's answer comes to, for the statuses every change shares. */
function changeOf(
  answer: { data?: unknown; error?: unknown; response: Response } | Refusal,
): FactoryChange {
  if ('kind' in answer) return answer;
  const { status } = answer.response;
  const code = codeOf(answer.error);
  const factory = factoryOf(answer.data);
  if ((status === 200 || status === 201) && factory) return { kind: 'changed', factory };
  if (status === 400 && code === 'invalid_factory') {
    const problems = (answer.error as { problems?: unknown }).problems;
    return {
      kind: 'invalid',
      problems: Array.isArray(problems) ? problems.filter(isFactoryFieldProblem) : [],
    };
  }
  if (status === 400 && code === 'invalid_files') {
    const issues = issuesOf(answer.error);
    if (issues) return { kind: 'invalid-files', issues };
  }
  if (status === 404 && code === 'team_not_found') return { kind: 'team-not-found' };
  if (status === 404 && code === 'factory_not_found') return { kind: 'factory-not-found' };
  if (status === 409 && code === 'name_taken') return { kind: 'name-taken' };
  if (status === 409 && code === 'alias_taken') return { kind: 'alias-taken' };
  if (status === 409 && code === 'version_moved') {
    const latestVersion = latestVersionOf(answer.error);
    if (latestVersion !== null) return { kind: 'version-moved', latestVersion };
  }
  return UNAVAILABLE;
}

/**
 * The factories service. The page uses `factoriesService`; a test builds its own with the API's
 * `fetch` stood in for, and an origin to resolve its address against.
 */
export function createFactoriesService(options: ApiOptions = {}): FactoriesService {
  const onWorkspace = workspaceCalls(options);

  /** Runs a change for the workspace, answering how it went, and never throwing. */
  async function change(
    workspaceId: string,
    call: (api: Api) => Promise<{ data?: unknown; error?: unknown; response: Response }>,
  ): Promise<FactoryChange> {
    try {
      return changeOf(await onWorkspace(workspaceId, call));
    } catch {
      return UNAVAILABLE;
    }
  }

  return {
    async loadFactories(workspace) {
      try {
        const [factories, teams] = await Promise.all([
          onWorkspace(workspace.id, (api) => api.GET('/api/factories')),
          onWorkspace(workspace.id, (api) => api.GET('/api/teams')),
        ]);
        if ('kind' in factories) return factories;
        if ('kind' in teams) return teams;
        const listed = factoriesOf(factories.data?.factories);
        const seenTeams = teams.data?.teams;
        if (
          factories.response.status === 200 &&
          teams.response.status === 200 &&
          listed &&
          Array.isArray(seenTeams)
        ) {
          return { kind: 'listed', factories: listed, teams: seenTeams };
        }
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async loadFactory(workspace, factoryId) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.GET('/api/factories/{factoryId}', { params: { path: { factoryId } } }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        const factory = factoryOf(data?.factory);
        if (response.status === 200 && factory && isVersion(data?.version)) {
          return { kind: 'found', factory, version: data.version };
        }
        const code = codeOf(error);
        if (response.status === 404 && code === 'factory_not_found') return { kind: 'not-found' };
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    createFactory(workspace, factory) {
      return change(workspace.id, (api) => api.POST('/api/factories', { body: factory }));
    },

    renameFactory(workspace, factoryId, renamed) {
      return change(workspace.id, (api) =>
        api.PATCH('/api/factories/{factoryId}', {
          params: { path: { factoryId } },
          body: 'name' in renamed ? { name: renamed.name } : { alias: renamed.alias },
        }),
      );
    },

    moveFactory(workspace, factoryId, teamId) {
      return change(workspace.id, (api) =>
        api.PATCH('/api/factories/{factoryId}', {
          params: { path: { factoryId } },
          body: { teamId },
        }),
      );
    },

    async saveFactory(workspace, factoryId, { baseVersion, files }) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/factories/{factoryId}/versions', {
            params: { path: { factoryId } },
            body: { baseVersion, files: files.map(({ path, content }) => ({ path, content })) },
          }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        const { status } = response;
        const code = codeOf(error);
        if (status === 201 && isVersion(data?.version)) {
          return { kind: 'saved', version: data.version };
        }
        if (status === 400 && code === 'invalid_files') {
          const issues = issuesOf(error);
          if (issues) return { kind: 'invalid', issues };
        }
        if (status === 409 && code === 'version_moved') {
          const latestVersion = latestVersionOf(error);
          if (latestVersion !== null) return { kind: 'version-moved', latestVersion };
        }
        if (status === 409 && code === 'name_taken') return { kind: 'name-taken' };
        if (status === 409 && code === 'alias_taken') return { kind: 'alias-taken' };
        if (status === 404 && code === 'factory_not_found') return { kind: 'not-found' };
        if (status === 413) return { kind: 'too-large' };
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async setStar(workspace, factoryId, starred) {
      try {
        const where = { params: { path: { factoryId } } };
        const answer = await onWorkspace(workspace.id, (api) =>
          starred
            ? api.PUT('/api/factories/{factoryId}/star', where)
            : api.DELETE('/api/factories/{factoryId}/star', where),
        );
        if ('kind' in answer) return answer;
        const { error, response } = answer;
        if (response.status === 204) return { kind: 'done' };
        if (response.status === 404 && codeOf(error) === 'factory_not_found') {
          return { kind: 'not-found' };
        }
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async loadTemplates(workspace) {
      try {
        const answer = await onWorkspace(workspace.id, (api) => api.GET('/api/factory-templates'));
        if ('kind' in answer) return answer;
        const { data, response } = answer;
        if (response.status === 200 && Array.isArray(data) && data.every(isTemplate)) {
          return { kind: 'listed', templates: data };
        }
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },
  };
}

/** The page's factories service. */
export const factoriesService = createFactoriesService();
