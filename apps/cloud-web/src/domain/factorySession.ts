import type { CloudSession, Harness } from './cloudSession';
import type { Refusal } from './refusal';

/*
 * A session a person starts with a factory from its New session page
 * (`#/factories/<id>/session`): their first message goes to the factory's orchestrator, which
 * takes it as it takes a request from Slack, and the session and its run are theirs alone
 * (`apps/cloud-api/AGENTS.md`, "Requests from the web"). These are the API's answers to a start,
 * in the page's own words for each.
 */

/** The longest first message the API takes, in characters once trimmed: its rule, not the page's. */
export const FACTORY_SESSION_TEXT_MAX = 20_000;

/** Why the API says a first message is refused. */
export type FactorySessionTextProblem = 'empty' | 'too_long' | 'invalid';

/** Why the API did not start a session with a factory: nothing was recorded for any of these. */
export type FactorySessionRefusal =
  /** The message is empty, too long, or holds what no text can. */
  | { code: 'invalid_text'; problem: FactorySessionTextProblem }
  /** The factory is gone, or now another team's. */
  | { code: 'factory_not_found' }
  /** Its files hold no agent team with an orchestrator, or one with problems. */
  | { code: 'no_orchestrator' }
  /**
   * A server one of its agents names does not resolve, or the run cannot reach it: the API's
   * sentence for the first.
   */
  | { code: 'connections_unresolved'; message: string }
  /** Consola could not compose a start the runner reads from its files. */
  | { code: 'agent_run_invalid' }
  /**
   * Neither the workspace's runner nor its GitHub connection offers the repository its
   * `factory.yml` names.
   */
  | { code: 'repository_not_offered' }
  /** No runner runs the agent CLI its orchestrator runs on. */
  | { code: 'harness_not_offered' }
  /** The workspace has no model key for the harness its orchestrator runs on, which it names. */
  | { code: 'no_model_key'; harness: Harness }
  /** No runner is connected for the workspace. */
  | { code: 'no_runner' }
  /** The plugins installed for the workspace could not be read: nothing starts without them. */
  | { code: 'plugins_unread' }
  /** GitHub did not answer when the factory's repository had to be checked. */
  | { code: 'github_unavailable' }
  /** The session and its run could not be saved, so neither started. */
  | { code: 'not_saved' };

/**
 * What starting a session with a factory came to: started (the session as the API recorded it,
 * which may already have `failed` when its runner could not be told, or its way to its servers
 * could not be made), refused with a reason, or
 * one of the refusals every page shares.
 */
export type FactorySessionAnswer =
  | { kind: 'started'; session: CloudSession }
  | { kind: 'refused'; refusal: FactorySessionRefusal }
  | Refusal;

/** Whether the box holds nothing to send: only blanks, which the API refuses as `empty`. */
export function isBlankMessage(text: string): boolean {
  return text.trim() === '';
}

/**
 * Whether a session the API answered 201 for is one the page opens: any but one that ended
 * `failed` at once (its runner could not be told, or its way to its servers could not be made),
 * which the page says under the box instead (`startEndedWords`), keeping the text, so the person
 * may send it again.
 */
export function opensStartedSession(session: Pick<CloudSession, 'status'>): boolean {
  return session.status !== 'failed';
}
