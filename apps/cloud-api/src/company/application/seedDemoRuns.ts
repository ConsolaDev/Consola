import { agentRunRecord } from '../domain/agentRun.js';
import { CELL_FAILURE_CODES } from '../domain/cloudSession.js';
import type { AutomationOrigin, CloudSession } from '../domain/cloudSession.js';
import { CODE_REVIEW_TEAM_TEMPLATE } from '../domain/factoryTemplates.js';
import type {
  CloudSessionStore,
  FactoryStore,
  MembershipReader,
  RunStore,
  TeamStore,
} from './ports.js';
import { recordRun } from './runs.js';
import { seedCodeReviewTeam, seedDemoAgentRun } from './seedTemplates.js';
import type { TemplateSeed } from './seedTemplates.js';

/*
 * Demo agent runs for every workspace, so the web's Runs pages have something to show before any
 * runner has run one (`src/seed.ts`, which refuses any database but a local PGlite folder). Never
 * reachable over HTTP. Which workspaces there are, and who is in each, is accounts' to say
 * (`MembershipReader`); company keeps no copy of either.
 *
 * Each workspace gets the code review team on its first team (`seedCodeReviewTeam`), and runs of
 * it, each a cloud session and its run as the app records them (`agentRunRecord`): a finished one
 * (`seedDemoAgentRun`), and two that never ran, so nothing claims a conversation that is not
 * there: one that failed because no runner was connected, and one a person stopped while it was
 * starting. Ids are fixed per workspace (`demo-agent-run-<workspace>…`), so seeding again records
 * nothing new; a session already there is left as it is.
 */

/** A pull request of the demo repository, as an automation's run is about it. */
function pullRequest(number: number, title: string): AutomationOrigin['item'] {
  return {
    kind: 'pull_request',
    repository: 'sprocket/catalog-portal',
    number,
    url: `https://github.com/sprocket/catalog-portal/pull/${number}`,
    title,
    headSha: String(number).repeat(40).slice(0, 40),
  };
}

/** One demo agent run that never ran: how its session ended, and what it was about. */
type Unstarted = {
  /** After `demo-agent-run-<workspace>-`. */
  key: string;
  /** How long before now it was started, in minutes. */
  ago: number;
  item: AutomationOrigin['item'];
  /** How it ended: no runner online (`failed`), or stopped by a person while starting. */
  ended: 'no-runner' | 'stopped';
};

const UNSTARTED: readonly Unstarted[] = [
  {
    key: 'no-runner',
    ago: 3 * 60,
    item: pullRequest(9, 'Show prices with tax in the basket'),
    ended: 'no-runner',
  },
  {
    key: 'stopped',
    ago: 5 * 60,
    item: pullRequest(8, 'Remember the shopper’s currency'),
    ended: 'stopped',
  },
];

/**
 * Records one demo agent run of the code review team that never ran: its session, ended as `ended`
 * says before any host came up, and its run. `unchanged` when its session is there already.
 */
async function seedUnstartedRun(
  ports: { sessions: CloudSessionStore; runs: RunStore },
  workspaceId: string,
  factory: { id: string; name: string; version: number },
  plan: Unstarted,
  nowMs: number,
): Promise<'created' | 'unchanged'> {
  const id = `demo-agent-run-${workspaceId}-${plan.key}`;
  if (await ports.sessions.find(id)) return 'unchanged';
  const createdAt = Math.floor(nowMs / 1000) - plan.ago * 60;
  const automation = 'review-pull-requests';
  const noneOnline = plan.ended === 'no-runner';
  const session: CloudSession = {
    id,
    workspaceId,
    personId: null,
    repository: plan.item.repository,
    harness: 'claude',
    status: noneOnline ? 'failed' : 'stopped',
    title: `${automation} · ${plan.item.repository}#${plan.item.number} ${plan.item.title}`,
    hostUrl: null,
    error: null,
    errorCode: noneOnline ? CELL_FAILURE_CODES.runnerUnavailable : null,
    runnerId: noneOnline ? null : 'demo-runner',
    createdAt,
    endedAt: noneOnline ? createdAt : createdAt + 40,
    origin: {
      kind: 'automation',
      factoryId: factory.id,
      factoryName: factory.name,
      automation,
      agent: 'orchestrator',
      item: plan.item,
    },
    agentRun: null,
  };
  await ports.sessions.insert(session);
  const record = agentRunRecord(
    session,
    {
      factoryVersion: factory.version,
      text: `A pull request needs a review: ${plan.item.repository}#${plan.item.number}, "${plan.item.title}", opened by octocat.`,
      createdAt: new Date(createdAt * 1000).toISOString(),
    },
    new Date(nowMs).toISOString(),
  );
  if (record === null) throw new Error(`The demo agent run ${id} has no origin.`);
  const answer = await recordRun(ports.runs, workspaceId, record);
  if (answer.kind !== 'recorded') {
    throw new Error(`The demo agent run ${id} was not recorded: ${JSON.stringify(answer)}`);
  }
  return 'created';
}

/** What the demo seed did in one workspace. */
export type WorkspaceSeed = {
  workspaceId: string;
  /** The code review team on its first team (`seedCodeReviewTeam`). */
  template: TemplateSeed;
  /**
   * Its demo agent runs of the code review team, by how many were recorded now and how many were
   * there already; null when the template was left alone.
   */
  agentRuns: { created: number; unchanged: number } | null;
};

/**
 * Seeds every workspace there is, as `membership` lists them, one after the other: the code review
 * team on its first team, and its demo agent runs: a finished one (`seedDemoAgentRun`) and two
 * that never ran. Seeding again saves the template again only when its files differ, and records
 * each agent run once.
 */
export async function seedEveryWorkspace(
  ports: {
    teams: TeamStore;
    factories: FactoryStore;
    runs: RunStore;
    sessions: CloudSessionStore;
    membership: MembershipReader;
  },
  nowMs: number,
): Promise<WorkspaceSeed[]> {
  const seeded: WorkspaceSeed[] = [];
  for (const workspaceId of await ports.membership.workspaceIds()) {
    const template = await seedCodeReviewTeam(ports, workspaceId);
    if (template.kind === 'taken') {
      seeded.push({ workspaceId, template, agentRuns: null });
      continue;
    }
    const factory = {
      id: template.factoryId,
      name: CODE_REVIEW_TEAM_TEMPLATE.name,
      version: template.version,
    };
    const answers = [await seedDemoAgentRun(ports, workspaceId, factory, nowMs)];
    for (const plan of UNSTARTED) {
      answers.push(await seedUnstartedRun(ports, workspaceId, factory, plan, nowMs));
    }
    seeded.push({
      workspaceId,
      template,
      agentRuns: {
        created: answers.filter((answer) => answer === 'created').length,
        unchanged: answers.filter((answer) => answer === 'unchanged').length,
      },
    });
  }
  return seeded;
}
