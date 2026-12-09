import type { Harness } from '@consola/runner-protocol';
import type { Caller } from '../domain/caller.js';
import { webOrigin, webRequestStart } from '../domain/agentRun.js';
import { factoriesSeenBy } from '../domain/factory.js';
import type { Factory } from '../domain/factory.js';
import { checkRequestText } from '../domain/webRequests.js';
import type { RequestTextProblem } from '../domain/webRequests.js';
import { shownOne } from './cloudSessions.js';
import type { ShownSession } from './cloudSessions.js';
import { prepareOrchestratorStart, startOrchestratorSessionWithRun } from './orchestratorStart.js';
import type { AgentRunPorts, CloudSessionPorts, TeamStore } from './ports.js';

/*
 * Requests from the web: a person starts a session with a factory (from its New session page) by
 * writing its first message, and the factory's orchestrator takes it, as it takes a request from
 * Slack. The session is the person's (`personId`), and so is its run: nobody else sees either
 * (`isSeenBy`, `isPrivateRun`). The trust is a Slack request's: the orchestrator runs with full
 * access in its sandbox, with a git token when the factory names a repository (the session's own
 * token, narrowed to that repository, from its claim).
 */

/** What starting a person's session with a factory needs. */
export type WebSessionPorts = AgentRunPorts &
  Pick<CloudSessionPorts, 'gateway'> & {
    teams: TeamStore;
  };

/** What became of a start. */
export type WebSessionStart =
  /**
   * Started: the session, saved with its run and handed to the pool, with its way to the MCP
   * servers its agents use, and with why it still waits. When the pool could not take it, it ended
   * `failed` (`runner_unreachable`), and its run says so; and so when that way could not be made
   * (`connections_unresolved`, why in its `error`), and the pool heard nothing.
   */
  | { kind: 'ok'; session: ShownSession }
  /** The first message is refused, and why (`checkRequestText`). */
  | { kind: 'invalid_text'; problem: RequestTextProblem }
  /** No factory of the workspace by that id that the caller sees. */
  | { kind: 'factory_not_found' }
  /** The factory's latest files hold no agent team with no issues and an orchestrator. */
  | { kind: 'no_orchestrator' }
  /**
   * A server an agent of the team names does not resolve (the first problem, in words), or the
   * run cannot reach the servers its agents use (why, in words).
   */
  | { kind: 'connections_unresolved'; message: string }
  /** Consola could not compose a start the runner reads from the factory's files. */
  | { kind: 'agent_run_invalid' }
  /** No runner is online for the workspace. */
  | { kind: 'no_runner' }
  /** GitHub did not answer when the factory's repository had to be checked. */
  | { kind: 'github_unavailable' }
  /** The factory's repository is not one a session may start on, or no runner runs its harness. */
  | { kind: 'repository_not_offered' | 'harness_not_offered' }
  /**
   * The plugins installed for the workspace could not be read: a run never starts with fewer
   * skills than its workspace installed.
   */
  | { kind: 'plugins_unread' }
  /** The workspace has no model key for the orchestrator's harness. */
  | { kind: 'no_model_key'; harness: Harness }
  /** The session and its run could not be saved: neither is held, and no runner heard of it. */
  | { kind: 'not_saved' };

/** The factory, if the caller sees it (`factoriesSeenBy`), as factories' use cases judge it. */
async function seenFactory(
  ports: Pick<WebSessionPorts, 'factories' | 'teams'>,
  caller: Caller,
  factoryId: string,
): Promise<Factory | null> {
  const factory = await ports.factories.get(caller.workspaceId, factoryId);
  if (factory === null) return null;
  const teams = await ports.teams.list(caller.workspaceId);
  return factoriesSeenBy(caller, teams, [factory]).length > 0 ? factory : null;
}

/**
 * Starts a session for the caller with a factory they see, with their first message, for the
 * factory's orchestrator. Every check comes before anything is recorded or sent, in this order,
 * so a refused start leaves no row behind:
 *
 * 1. the message (`checkRequestText`: trimmed, not empty, at most `WEB_REQUEST_TEXT_MAX`
 *    characters, no NUL or lone surrogate);
 * 2. the factory exists and the caller sees it (`factory_not_found` otherwise, as if it did not
 *    exist);
 * 3. every request for an orchestrator's checks (`prepareOrchestratorStart`: its team, its
 *    servers, and the pool's facts: a runner online, the repository covered, a model key for the
 *    orchestrator's harness and a runner that runs it; and the plugins installed for the
 *    workspace, `plugins_unread` when they cannot be read);
 * 4. the plan reads (`webRequestStart`), with the skills of the installed plugins that fit (the
 *    others named in one log line);
 * 5. the run reaches the MCP servers its agents use, as every start checks
 *    (`connections_unresolved`, in words).
 *
 * Then it starts (`startOrchestratorSessionWithRun`, which makes the fifth check): the session (the person's, `personId`, its
 * origin `web`, titled by the first line of the message) and its run (a private request the person
 * started, `agentRunRecord`) are saved together, both or neither, since its run is the only way to
 * the session; when they cannot be saved, nothing starts (`not_saved`). Once saved, the start is
 * handed to the pool, with its way to those servers: a failure there ends the session `failed`
 * with `runner_unreachable` (`queueOnPool`, `failStart`), and the start still answers with it,
 * saying why it still waits when it does. The log hears ids and the outcome, never the message or
 * the title.
 */
export async function startWebSession(
  ports: WebSessionPorts,
  caller: Caller,
  factoryId: string,
  text: string,
): Promise<WebSessionStart> {
  const checked = checkRequestText(text);
  if (!checked.ok) return { kind: 'invalid_text', problem: checked.problem };
  const message = checked.value;
  const { workspaceId, personId } = caller;

  const factory = await seenFactory(ports, caller, factoryId);
  if (factory === null) return { kind: 'factory_not_found' };
  const about = `the session of person ${personId} with factory ${factory.id}`;

  const prepared = await prepareOrchestratorStart(ports, workspaceId, factory, about);
  if (!prepared.ok) {
    const { refusal } = prepared;
    ports.log.warn(`Did not start ${about}: ${refusal.kind}.`, {
      workspaceId,
      factoryId: factory.id,
    });
    switch (refusal.kind) {
      case 'no-orchestrator':
        return { kind: 'no_orchestrator' };
      case 'connections':
        return { kind: 'connections_unresolved', message: refusal.message };
      case 'runner_unavailable':
        return { kind: 'no_runner' };
      case 'plugins-unread':
        return { kind: 'plugins_unread' };
      case 'no_model_key':
        return { kind: 'no_model_key', harness: refusal.harness };
      default:
        return { kind: refusal.kind };
    }
  }
  const { team, orchestrator, repository, installed } = prepared.value;

  const id = ports.ids.newId();
  const start = webRequestStart(team, { text: message, repository }, id, installed.skills);
  if (!start.ok) {
    ports.log.warn(`Did not start ${about}: ${start.reason}`, {
      workspaceId,
      sessionId: id,
      factoryId: factory.id,
    });
    return { kind: 'agent_run_invalid' };
  }

  const origin = webOrigin(factory, orchestrator.name, message);
  const started = await startOrchestratorSessionWithRun(ports, {
    id,
    now: ports.clock.nowSeconds(),
    about,
    workspaceId,
    factory,
    prepared: prepared.value,
    personId,
    origin,
    title: origin.title,
    startedBy: personId,
    agentRun: start.value,
    plugins: start.plugins,
  });
  if (started.kind === 'connections') {
    ports.log.warn(`Did not start ${about}: ${started.kind}.`, { factoryId: factory.id });
    return { kind: 'connections_unresolved', message: started.message };
  }
  if (started.kind === 'not-saved') return { kind: 'not_saved' };
  return { kind: 'ok', session: await shownOne(ports, started.session) };
}
