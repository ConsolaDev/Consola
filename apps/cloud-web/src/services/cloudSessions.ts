import { isHarness, isPassVia, isSessionStatus } from '../domain/cloudSession';
import type {
  AgentRunReport,
  AgentRunState,
  CloudSession,
  CloudSessionOptions,
  AgentRunOrigin,
  CloudSessionPass,
  DispatchedAgent,
  DispatchedAgentStatus,
  Harness,
  OptionsAnswer,
  PassAnswer,
  SessionAnswer,
  SessionsAnswer,
  StartAnswer,
  StartRefusalCode,
  StopAnswer,
} from '../domain/cloudSession';
import type {
  FactorySessionAnswer,
  FactorySessionRefusal,
  FactorySessionTextProblem,
} from '../domain/factorySession';
import type { ApiOptions } from './api';
import { codeOf, UNAVAILABLE, workspaceCalls } from './workspaceCalls';

/*
 * The person's cloud sessions, from the API, reached through `workspaceCalls.ts` as runs and
 * teams are: the workspace the page shows named with every call. A session is the person's own,
 * or an agent run, which every member sees; the API answers another person's session as not
 * found.
 *
 * Every call answers in domain types and never throws. Only a 401 means signed out;
 * anything the calls do not expect, a proxy's error page or an API that does not answer
 * included, is `unavailable`. An answer is read defensively, as the contract's types check
 * nothing that arrives.
 */

const NO_RUNNER = { kind: 'no-runner' } as const;
const NOT_FOUND = { kind: 'not-found' } as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isTextOrNull = (value: unknown): boolean => value === null || isText(value);
const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * What started an agent run, with the parts the pages read: the automation and its pull request,
 * the Slack message a person asked in, or a person's first message to a factory from the web app.
 */
function isOrigin(value: unknown): value is AgentRunOrigin {
  if (isObject(value) && value.kind === 'slack') return isSlackOrigin(value);
  if (isObject(value) && value.kind === 'web') {
    return (
      isText(value.factoryId) &&
      isText(value.factoryName) &&
      isText(value.agent) &&
      isText(value.title)
    );
  }
  if (!isObject(value) || value.kind !== 'automation') return false;
  const { item } = value;
  return (
    isText(value.factoryId) &&
    isText(value.factoryName) &&
    isText(value.automation) &&
    isText(value.agent) &&
    isObject(item) &&
    item.kind === 'pull_request' &&
    isText(item.repository) &&
    typeof item.number === 'number' &&
    Number.isInteger(item.number) &&
    isText(item.url) &&
    isText(item.title) &&
    isText(item.headSha)
  );
}

/**
 * A request from Slack's origin (CON-144): its factory, its orchestrator, how it came (`via`, as
 * any word: one a newer API names still reads as Slack's) and its message, whose permalink the
 * page links and whose first line it shows.
 */
function isSlackOrigin(value: Record<string, unknown>): boolean {
  const { message } = value;
  return (
    isText(value.factoryId) &&
    isText(value.factoryName) &&
    isText(value.agent) &&
    isText(value.via) &&
    isObject(message) &&
    isText(message.teamId) &&
    isText(message.channelId) &&
    isText(message.threadTs) &&
    isText(message.messageTs) &&
    isText(message.permalink) &&
    isText(message.title)
  );
}

const AGENT_RUN_STATES: ReadonlySet<unknown> = new Set<AgentRunState>([
  'working',
  'waiting',
  'done',
  'failed',
]);
const DISPATCHED_STATUSES: ReadonlySet<unknown> = new Set<DispatchedAgentStatus>([
  'working',
  'done',
  'failed',
]);

function dispatchedOf(value: unknown): DispatchedAgent | null {
  if (!isObject(value) || !isText(value.id) || !isText(value.agent)) return null;
  if (!DISPATCHED_STATUSES.has(value.status)) return null;
  const agent: DispatchedAgent = {
    id: value.id,
    agent: value.agent,
    status: value.status as DispatchedAgentStatus,
  };
  if (isText(value.summary)) agent.summary = value.summary;
  return agent;
}

/**
 * The runner's report of an agent run, as far as the page can read it: a report it cannot read
 * (a newer runner's state) is none, and an agent it cannot read is left out, so the session
 * itself still shows.
 */
function reportOf(value: unknown): AgentRunReport | null {
  if (!isObject(value) || !AGENT_RUN_STATES.has(value.state)) return null;
  const report: AgentRunReport = { state: value.state as AgentRunState };
  if (isText(value.summary)) report.summary = value.summary;
  if (Array.isArray(value.agents)) {
    report.agents = value.agents.map(dispatchedOf).filter((agent) => agent !== null);
  }
  return report;
}

/**
 * A body with the shape of a session, the parts the pages read, or null. An agent run's
 * `origin` must be whole, since the page links what it names; its report is read leniently.
 */
function sessionOf(body: unknown): CloudSession | null {
  if (
    !isObject(body) ||
    !isText(body.id) ||
    body.id === '' ||
    // Null for an agent run of a factory that names no repository.
    !isTextOrNull(body.repository) ||
    !isHarness(body.harness) ||
    !isSessionStatus(body.status) ||
    !isTextOrNull(body.title) ||
    !isTextOrNull(body.hostUrl) ||
    !isTextOrNull(body.error) ||
    !isTextOrNull(body.errorCode) ||
    !isTime(body.createdAt) ||
    !(body.endedAt === null || isTime(body.endedAt)) ||
    !(body.origin === undefined || body.origin === null || isOrigin(body.origin))
  ) {
    return null;
  }
  return {
    ...(body as CloudSession),
    personId: isText(body.personId) ? body.personId : null,
    runnerId: isText(body.runnerId) ? body.runnerId : null,
    origin: isOrigin(body.origin) ? body.origin : null,
    agentRun: reportOf(body.agentRun),
  };
}

/** Every session of a list, or null when any is not one. */
function sessionsOf(body: unknown): CloudSession[] | null {
  if (!Array.isArray(body)) return null;
  const sessions = body.map(sessionOf);
  return sessions.every((session) => session !== null) ? sessions : null;
}

/** What a runner offers, keeping only the harnesses this page can name. */
function optionsOf(body: unknown): CloudSessionOptions | null {
  if (!isObject(body) || !Array.isArray(body.repositories) || !Array.isArray(body.harnesses)) {
    return null;
  }
  if (!body.repositories.every(isText)) return null;
  return { repositories: body.repositories, harnesses: body.harnesses.filter(isHarness) };
}

/** Whether an address is one the chat may connect to: an `http(s)` origin. */
function isHostAddress(value: unknown): value is string {
  if (!isText(value)) return false;
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

function isPass(body: unknown): body is CloudSessionPass {
  return (
    isObject(body) &&
    isText(body.pass) &&
    body.pass !== '' &&
    isHostAddress(body.hostUrl) &&
    // Where the address leads: a pass that does not say is none the chat can use.
    isPassVia(body.via) &&
    isTime(body.expiresAt)
  );
}

const START_REFUSALS: Readonly<Record<StartRefusalCode, 400 | 503>> = {
  no_runner: 503,
  repository_not_offered: 400,
  harness_not_offered: 400,
  invalid_request: 400,
};

/** The API's refusal of a start, by its code and the status it comes with, if it is one. */
function startRefusalOf(status: number, error: unknown): StartRefusalCode | null {
  const code = codeOf(error);
  return typeof code === 'string' &&
    Object.hasOwn(START_REFUSALS, code) &&
    START_REFUSALS[code as StartRefusalCode] === status
    ? (code as StartRefusalCode)
    : null;
}

/** The API's `no_runner`, which only comes as a 503. */
const isNoRunner = (status: number, error: unknown): boolean =>
  status === 503 && codeOf(error) === 'no_runner';

/** The API's own `not_found`: a 404 without it is a proxy's, with no API behind it. */
const isNotFound = (status: number, error: unknown): boolean =>
  status === 404 && codeOf(error) === 'not_found';

const TEXT_PROBLEMS: Readonly<Record<FactorySessionTextProblem, true>> = {
  empty: true,
  too_long: true,
  invalid: true,
};

const isTextProblem = (value: unknown): value is FactorySessionTextProblem =>
  typeof value === 'string' && Object.hasOwn(TEXT_PROBLEMS, value);

/**
 * The API's refusal of a start with a factory, by its status and body, if it is one: each code
 * only with the status the contract gives it, and a refusal whose words the page shows only with
 * those words. Anything else is no refusal the page can name.
 */
function factorySessionRefusalOf(status: number, error: unknown): FactorySessionRefusal | null {
  const code = codeOf(error);
  const body = isObject(error) ? error : {};
  switch (code) {
    case 'invalid_text':
      return status === 400 && isTextProblem(body.problem) ? { code, problem: body.problem } : null;
    case 'repository_not_offered':
    case 'harness_not_offered':
      return status === 400 ? { code } : null;
    case 'factory_not_found':
      return status === 404 ? { code } : null;
    case 'no_orchestrator':
    case 'agent_run_invalid':
      return status === 409 ? { code } : null;
    case 'connections_unresolved':
      return status === 409 && isText(body.message) && body.message.trim() !== ''
        ? { code, message: body.message }
        : null;
    case 'no_runner':
      return status === 503 ? { code } : null;
    default:
      return null;
  }
}

type Workspace = { id: string };

export type CloudSessionsService = {
  /** The person's own sessions in `workspace` and every agent run of it, newest first. */
  loadSessions(workspace: Workspace): Promise<SessionsAnswer>;
  loadSession(workspace: Workspace, sessionId: string): Promise<SessionAnswer>;
  /** The repositories and harnesses the workspace's runner offers a new session. */
  loadOptions(workspace: Workspace): Promise<OptionsAnswer>;
  /** Starts a session: the API records it and hands it to the runner, or refuses with a code. */
  startSession(
    workspace: Workspace,
    asked: { repository: string; harness: Harness },
  ): Promise<StartAnswer>;
  /**
   * Starts a session with a factory, for its orchestrator, with the person's first message: the
   * person's alone, and a request of theirs in Runs. The API records it and hands it to the
   * runner (answered `started`, even when it ended `failed` at once because the runner could not
   * be told), or refuses with a reason, recording nothing.
   */
  startFactorySession(
    workspace: Workspace,
    factoryId: string,
    text: string,
  ): Promise<FactorySessionAnswer>;
  /** Ends a session at once, whether or not its runner is connected. */
  stopSession(workspace: Workspace, sessionId: string): Promise<StopAnswer>;
  /**
   * A pass to a running session's host, and the host's address: the page's first, and every one
   * its chat asks for after (`sessionChat.ts`).
   */
  issuePass(workspace: Workspace, sessionId: string): Promise<PassAnswer>;
  /**
   * Where a frame may load an MCP app document an ended session's record keeps (42.45, CON-213):
   * the session gateway's app origin for the session, with a grant of a minute for this person
   * and this document, asked anew each time a frame opens. Undefined for anything else (no such
   * document kept, a session the person does not see, a deployment that serves none, the API
   * out), and the tool is drawn as a plain row.
   */
  appDocumentAddress(
    workspace: Workspace,
    sessionId: string,
    attachmentId: string,
  ): Promise<string | undefined>;
};

/** An answer's document address: an http or https URL, or nothing a frame may load. */
function documentAddressOf(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null || !('url' in data)) return undefined;
  const { url } = data;
  if (typeof url !== 'string') return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The cloud sessions service. The page uses `cloudSessionsService`; a test builds its own with
 * the API's `fetch` stood in for.
 */
export function createCloudSessionsService(options: ApiOptions = {}): CloudSessionsService {
  const onWorkspace = workspaceCalls(options);

  async function issuePass(workspace: Workspace, sessionId: string): Promise<PassAnswer> {
    try {
      const answer = await onWorkspace(workspace.id, (api) =>
        api.POST('/api/cloud-sessions/{sessionId}/pass', { params: { path: { sessionId } } }),
      );
      if ('kind' in answer) return answer;
      const { data, error, response } = answer;
      if (response.status === 200 && isPass(data)) return { kind: 'issued', pass: data };
      if (isNotFound(response.status, error)) return NOT_FOUND;
      if (isNoRunner(response.status, error)) return NO_RUNNER;
      return UNAVAILABLE;
    } catch {
      return UNAVAILABLE;
    }
  }

  return {
    async appDocumentAddress(workspace, sessionId, attachmentId) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/cloud-sessions/{sessionId}/app-documents/{attachmentId}/address', {
            params: { path: { sessionId, attachmentId } },
          }),
        );
        if ('kind' in answer || answer.response.status !== 200) return undefined;
        return documentAddressOf(answer.data);
      } catch {
        return undefined;
      }
    },

    async loadSessions(workspace) {
      try {
        const answer = await onWorkspace(workspace.id, (api) => api.GET('/api/cloud-sessions'));
        if ('kind' in answer) return answer;
        const { data, response } = answer;
        const sessions = response.status === 200 ? sessionsOf(data) : null;
        if (sessions) return { kind: 'listed', sessions };
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async loadSession(workspace, sessionId) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.GET('/api/cloud-sessions/{sessionId}', { params: { path: { sessionId } } }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        const session = response.status === 200 ? sessionOf(data) : null;
        if (session) return { kind: 'found', session };
        if (isNotFound(response.status, error)) return NOT_FOUND;
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async loadOptions(workspace) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.GET('/api/cloud-sessions/options'),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        const options = response.status === 200 ? optionsOf(data) : null;
        if (options) return { kind: 'offered', options };
        if (isNoRunner(response.status, error)) return NO_RUNNER;
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async startSession(workspace, { repository, harness }) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/cloud-sessions', { body: { repository, harness } }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        const session = response.status === 201 ? sessionOf(data) : null;
        if (session) return { kind: 'started', session };
        const code = startRefusalOf(response.status, error);
        return code ? { kind: 'refused', code } : UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async startFactorySession(workspace, factoryId, text) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/factories/{factoryId}/sessions', {
            params: { path: { factoryId } },
            body: { text },
          }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        const session = response.status === 201 ? sessionOf(data) : null;
        if (session) return { kind: 'started', session };
        const refusal = factorySessionRefusalOf(response.status, error);
        return refusal ? { kind: 'refused', refusal } : UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    async stopSession(workspace, sessionId) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/cloud-sessions/{sessionId}/stop', { params: { path: { sessionId } } }),
        );
        if ('kind' in answer) return answer;
        const { data, error, response } = answer;
        const session = response.status === 202 ? sessionOf(data) : null;
        if (session) return { kind: 'stopped', session };
        if (isNotFound(response.status, error)) return NOT_FOUND;
        return UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },

    issuePass,
  };
}

/** The page's cloud sessions service. */
export const cloudSessionsService = createCloudSessionsService();
