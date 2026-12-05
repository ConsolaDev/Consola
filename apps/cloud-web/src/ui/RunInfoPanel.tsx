import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Bot,
  ChevronRight,
  CircleDot,
  Clock,
  Cloud,
  Coins,
  Cpu,
  Factory,
  FolderGit2,
  Gauge,
  GitBranch,
  GitCommitVertical,
  GitPullRequest,
  Layers,
  Link2,
  Lock,
  Repeat,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Timer,
  Webhook,
  Workflow,
  Zap,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { agentRunPhase, dispatchedAgents, isAgentRun } from '../domain/cloudSession';
import type { AgentRun, CloudSession, DispatchedAgentStatus } from '../domain/cloudSession';
import {
  DISPATCHED_STATUS_WORDS,
  NO_AGENT_REPORT,
  noAgentsWords,
  READING_SESSION_WORDS,
} from '../domain/cloudSessionMessages';
import { hashOfFactoryPage } from '../domain/factoryNav';
import {
  agentNamed,
  askedModelWords,
  DISPATCHED_NOT_COUNTED_WORDS,
  firstAgentOf,
  harnessFacts,
  momentsOf,
  neverRan,
  placesOf,
  usageFacts,
} from '../domain/runFacts';
import type { FactId, Facts, Place, RunFactsInput } from '../domain/runFacts';
import { safeItemUrl, starterOf } from '../domain/runs';
import type { RunAgent, RunDetail, RunSummary, Starter } from '../domain/runs';
import {
  agoInWords,
  durationInWords,
  fullTime,
  isWebRequest,
  itemLabel,
  lookOf,
  runnerWords,
  slackSourceOf,
  statusWords,
  triggerWords,
  versionWords,
  WEB_SOURCE_PRIVATE_WORDS,
  WEB_SOURCE_TITLE,
  WEB_SOURCE_WORDS,
  workedFor,
} from '../domain/runWords';
import type { RunLook } from '../domain/runWords';
import type { WorkspaceMember } from '../domain/teams';
import { Avatar } from './Avatar';
import { InfoFact, InfoFacts, InfoPanel, InfoQuiet, InfoRow, InfoSection } from './InfoPanel';
import { StatusGlyph } from './RunStatusIcon';
import { ServiceMark } from './serviceMarks';
import type { HeldSession } from './useCloudSession';

const ICON = 14;

/** The info panel's sections, by id: what the page keeps folded. */
export type RunInfoSectionId = 'request' | 'harness' | 'usage' | 'sandbox' | 'agents';

/**
 * A run's facts beside it, as the desktop's info panel states a session's: what it is (its status,
 * who or what started it, the automation of its factory's team that fired, its factory and
 * version, the agent that takes the first turn, its item, and when it started and ended). An agent
 * run, whose conversation is a cloud session, also says how it ran (`domain/runFacts.ts`):
 * Harness and model, Usage, Sandbox, and the agents its orchestrator dispatched (each with its
 * status, opening on its last report; each report also reaches the conversation as Consola's
 * message once its agent ends). What its session and its chat say takes its row from the start
 * and fills as it is known (`held`). A run of an older shape, with no conversation, has only what
 * it is.
 */
export function RunInfoPanel({
  detail,
  held,
  members,
  latestVersion,
  now,
  isOpen,
  onToggle,
}: {
  detail: RunDetail;
  /** The cloud session the run's conversation is held in; null for a run with none. */
  held: HeldSession | null;
  members: WorkspaceMember[] | null;
  latestVersion: number | null;
  now: number;
  isOpen: (id: RunInfoSectionId) => boolean;
  onToggle: (id: RunInfoSectionId) => void;
}) {
  const { run } = detail;
  const fold = (id: RunInfoSectionId) => ({ open: isOpen(id), onToggle: () => onToggle(id) });
  const session = held?.view.kind === 'shown' ? held.view.session : null;
  // A session that could not be read says nothing: its conversation says why.
  const inSession = held !== null && held.view.kind !== 'refused';
  const input: RunFactsInput | null = inSession ? { detail, session, chat: held.facts, now } : null;
  const usage = input ? usageFacts(input) : null;
  const request = detail.request !== null;
  return (
    <InfoPanel label={request ? 'Request info' : 'Run info'}>
      <InfoSection title={request ? 'Request' : 'Run'} {...fold('request')}>
        <StatusRow run={run} session={session} now={now} />
        <StarterRow run={run} starter={starterOf(run, members)} now={now} />
        <AutomationRow run={run} session={session} reading={inSession && session === null} />
        <FactoryRow run={run} latestVersion={latestVersion} />
        <AgentRow name={firstAgentOf(detail.steps, session)} agents={detail.agents} />
        <ItemRow run={run} />
        <MomentRows run={run} session={session} />
        {!inSession && <RunnerRow runner={run.runner} />}
      </InfoSection>

      {input && (
        <InfoSection title="Harness and model" {...fold('harness')}>
          <FactRows facts={harnessFacts(input)} />
        </InfoSection>
      )}

      {usage && (usage.facts.length > 0 || usage.notes.length > 0) && (
        <InfoSection title="Usage" {...fold('usage')}>
          <FactRows facts={usage} />
        </InfoSection>
      )}

      {input && (
        <InfoSection title="Sandbox" {...fold('sandbox')}>
          {placesOf(session, run).map((place) => (
            <PlaceRow key={place.id} place={place} />
          ))}
          <RunnerRow runner={run.runner} />
        </InfoSection>
      )}

      {input && <AgentsSection session={session} agents={detail.agents} fold={fold('agents')} />}
    </InfoPanel>
  );
}

/** Each fact's icon, by its id. */
const FACT_ICONS: Readonly<Record<FactId, ReactNode>> = {
  harness: <SquareTerminal size={ICON} />,
  model: <Cpu size={ICON} />,
  effort: <Gauge size={ICON} />,
  speed: <Zap size={ICON} />,
  ultracode: <Sparkles size={ICON} />,
  access: <ShieldCheck size={ICON} />,
  turns: <Repeat size={ICON} />,
  worked: <Timer size={ICON} />,
  input: <ArrowDownToLine size={ICON} />,
  output: <ArrowUpFromLine size={ICON} />,
  context: <Layers size={ICON} />,
  subagents: <Bot size={ICON} />,
  cost: <Coins size={ICON} />,
};

/** A section's facts by their names, then what must be said of them. */
function FactRows({ facts: { facts, notes } }: { facts: Facts }) {
  return (
    <>
      {facts.length > 0 && (
        <InfoFacts>
          {facts.map((fact) => (
            <InfoFact
              key={fact.id}
              icon={FACT_ICONS[fact.id]}
              label={fact.label}
              value={fact.value}
              title={fact.title}
            />
          ))}
        </InfoFacts>
      )}
      {notes.map((note) => (
        <InfoQuiet key={note}>{note}</InfoQuiet>
      ))}
    </>
  );
}

const PLACE_ICONS: Readonly<Record<Place['id'], ReactNode>> = {
  repository: <FolderGit2 size={ICON} />,
  commit: <GitCommitVertical size={ICON} />,
  checkout: <GitBranch size={ICON} />,
};

/** One of the places a run works in; a link to GitHub when it names one there. */
function PlaceRow({ place }: { place: Place }) {
  if (place.name === null) return <PendingRow icon={PLACE_ICONS[place.id]} />;
  return (
    <InfoRow
      icon={PLACE_ICONS[place.id]}
      label={
        place.code ? <code className="run-info-code run-info-path">{place.name}</code> : place.name
      }
      value={place.note}
      title={place.title}
      href={place.url ?? undefined}
      external
    />
  );
}

/** A row still to come, which keeps its place. */
function PendingRow({ icon }: { icon: ReactNode }) {
  return (
    <InfoRow
      icon={icon}
      tone="muted"
      label={
        <>
          <span aria-hidden="true">–</span>
          <span className="sr-only">Not known yet</span>
        </>
      }
    />
  );
}

function RunnerRow({ runner }: { runner: string }) {
  return <InfoRow icon={<Cloud size={ICON} />} label={`Runs on ${runnerWords(runner)}`} />;
}

/** When a run started (or was asked for) and ended. */
function MomentRows({ run, session }: { run: RunSummary; session: CloudSession | null }) {
  return momentsOf(run, session).map(({ id, label, at }) => (
    <InfoRow key={id} icon={<Clock size={ICON} />} label={label} value={fullTime(at)} />
  ));
}

/** The agent that takes the run's first turn, and the file that defines it. */
function AgentRow({ name, agents }: { name: string | null; agents: readonly RunAgent[] }) {
  if (name === null) return null;
  const file = agentNamed(agents, name)?.file;
  return (
    <InfoRow
      icon={<Bot size={ICON} />}
      label={<code className="run-info-code run-info-path">{name}</code>}
      value="Agent"
      title={file ? `It takes the first turn. Defined in ${file}.` : 'It takes the first turn.'}
    />
  );
}

/**
 * The automation that started an agent run on a pull request, a link to its factory's definition.
 * Which automation it was is the session's to say, so its row waits for that.
 */
function AutomationRow({
  run,
  session,
  reading,
}: {
  run: RunSummary;
  session: CloudSession | null;
  reading: boolean;
}) {
  const icon = <Workflow size={ICON} />;
  if (reading && run.item?.kind === 'pr') return <PendingRow icon={icon} />;
  if (session?.origin?.kind !== 'automation') return null;
  return (
    <InfoRow
      icon={icon}
      label={session.origin.automation}
      value="Automation"
      title={`Open ${run.factory.name}’s definition`}
      href={hashOfFactoryPage(run.factory.id, 'definition')}
    />
  );
}

/** A dispatched agent's status, drawn as a run's would be. */
const AGENT_LOOKS: Record<DispatchedAgentStatus, RunLook> = {
  working: 'running',
  done: 'completed',
  failed: 'failed',
};

/**
 * The agents an agent run's orchestrator dispatched, as the runner last reported them, live with
 * the page's reads of the session: each a row of its status and name that opens on its last
 * report, kept as written with its line breaks (as text: anyone who can reach an agent can put
 * anything in it), under the model its file asks for (what it ran on is in its own conversation,
 * which this page does not follow). Uncontrolled, so a row the person opened stays open through the reads.
 */
function AgentsSection({
  session,
  agents: team,
  fold,
}: {
  session: CloudSession | null;
  /** The team's agents, as their files say. */
  agents: readonly RunAgent[];
  fold: { open: boolean; onToggle: () => void };
}) {
  const run: AgentRun | null = session && isAgentRun(session) ? session : null;
  const agents = run ? dispatchedAgents(run) : [];
  const ended = agents.filter((agent) => agent.status !== 'working').length;
  return (
    <InfoSection
      title="Agents"
      {...fold}
      actions={
        agents.length > 0 ? (
          <span title={`${ended} of ${agents.length} ended`}>
            {ended}/{agents.length}
          </span>
        ) : undefined
      }
    >
      {run === null ? (
        <InfoQuiet>{READING_SESSION_WORDS}</InfoQuiet>
      ) : agents.length === 0 ? (
        <InfoQuiet>{noAgentsWords(agentRunPhase(run), run.origin.agent)}</InfoQuiet>
      ) : (
        agents.map((agent) => {
          const look = AGENT_LOOKS[agent.status];
          const asked = agentNamed(team, agent.agent);
          return (
            <details key={agent.id} className="info-agent">
              <summary
                className="info-row"
                data-tone={agent.status === 'failed' ? 'error' : undefined}
              >
                <span className="info-row-icon" aria-hidden="true">
                  <span className="run-status run-status-small" data-look={look}>
                    <StatusGlyph look={look} size={ICON} />
                  </span>
                </span>
                <span className="info-row-label info-agent-name">{agent.agent}</span>
                <span className="info-row-value">{DISPATCHED_STATUS_WORDS[agent.status]}</span>
                <ChevronRight className="info-agent-chevron" size={12} aria-hidden="true" />
              </summary>
              {asked && <p className="info-agent-asked">{askedModelWords(asked)}</p>}
              <p className="info-agent-report">
                {agent.summary?.trim() ? agent.summary : NO_AGENT_REPORT}
              </p>
            </details>
          );
        })
      )}
      {agents.length > 0 && <InfoQuiet>{DISPATCHED_NOT_COUNTED_WORDS}</InfoQuiet>}
    </InfoSection>
  );
}

/** A status glyph in its colour, in a row's icon column. */
function LookIcon({ run }: { run: Pick<RunSummary, 'status' | 'phase' | 'waitingOn'> }) {
  const look = lookOf(run);
  return (
    <span className="run-status run-status-small" data-look={look}>
      <StatusGlyph look={look} size={ICON} />
    </span>
  );
}

/** Where a run stands, and how long it has gone on: not for one whose session never ran. */
function StatusRow({
  run,
  session,
  now,
}: {
  run: RunSummary;
  session: CloudSession | null;
  now: number;
}) {
  const worked = session !== null && neverRan(session) ? null : workedFor(run, now);
  return (
    <InfoRow
      icon={<LookIcon run={run} />}
      label={statusWords(run)}
      value={worked !== null ? durationInWords(worked) : undefined}
      title={run.finishedAt ? `Ended ${fullTime(run.finishedAt)}` : undefined}
      tone={run.error ? 'error' : undefined}
    />
  );
}

/**
 * Who or what started the run: a person; for a run no person started, Slack's way, the web app,
 * or its event (a pull request's, named), any other way said as automatic.
 */
function StarterRow({ run, starter, now }: { run: RunSummary; starter: Starter; now: number }) {
  const when = agoInWords(run.createdAt, now);
  const at = `Started ${fullTime(run.createdAt)}`;
  if (starter.kind !== 'none') {
    const name =
      starter.kind === 'member'
        ? starter.member.name
        : starter.kind === 'left'
          ? 'Someone who left'
          : 'A person';
    const image = starter.kind === 'member' ? starter.member.image : null;
    return (
      <InfoRow
        icon={<Avatar user={{ name: starter.kind === 'member' ? name : '', image }} size={16} />}
        label={name}
        value={when}
        title={at}
        tone={starter.kind === 'member' ? undefined : 'muted'}
      />
    );
  }
  const slack = slackSourceOf(run);
  if (isWebRequest(run)) {
    return <InfoRow icon={<Lock size={ICON} />} label={WEB_SOURCE_WORDS} value={when} title={at} />;
  }
  const event = run.trigger === 'event';
  return (
    <InfoRow
      icon={event ? <Webhook size={ICON} /> : <Timer size={ICON} />}
      label={
        slack ? (
          slack.words
        ) : event && run.triggerDetail ? (
          <>
            {triggerWords(run.trigger)} <code className="run-info-code">{run.triggerDetail}</code>
          </>
        ) : (
          triggerWords(run.trigger)
        )
      }
      value={when}
      title={at}
    />
  );
}

function FactoryRow({ run, latestVersion }: { run: RunSummary; latestVersion: number | null }) {
  const older = latestVersion !== null && latestVersion > run.factory.version;
  return (
    <InfoRow
      icon={<Factory size={ICON} />}
      label={run.factory.name}
      value={
        older ? `v${run.factory.version} · latest v${latestVersion}` : `v${run.factory.version}`
      }
      title={`Factory ${run.factory.name}, ${versionWords(run.factory.version, latestVersion)}`}
      href={hashOfFactoryPage(run.factory.id, 'definition')}
    />
  );
}

/**
 * The run's pull request or issue, a link to it on its own site; for a request from Slack, how it
 * came (a mention, a direct message), a link to its message in Slack; for a request from the web
 * app, which is about no item, that it was started in Consola and is private to its person.
 */
function ItemRow({ run }: { run: RunSummary }) {
  const { item } = run;
  if (isWebRequest(run)) {
    return (
      <InfoRow
        icon={<Lock size={ICON} />}
        label={WEB_SOURCE_WORDS}
        value={WEB_SOURCE_PRIVATE_WORDS}
        title={WEB_SOURCE_TITLE}
      />
    );
  }
  const slack = slackSourceOf(run);
  if (slack) {
    return (
      <InfoRow
        icon={<ServiceMark service="slack" size={ICON} />}
        label={slack.words}
        value={slack.url ? 'Open in Slack' : undefined}
        title={item ? `${slack.words}: ${item.title}` : slack.words}
        href={slack.url ?? undefined}
        external
      />
    );
  }
  if (!item) return null;
  const icon =
    item.kind === 'pr' ? (
      <GitPullRequest size={ICON} />
    ) : item.kind === 'issue' ? (
      <CircleDot size={ICON} />
    ) : (
      <Link2 size={ICON} />
    );
  const url = safeItemUrl(item.url);
  return (
    <InfoRow
      icon={icon}
      label={item.title}
      value={itemLabel(item) !== item.title ? itemLabel(item) : undefined}
      title={item.title}
      href={url ?? undefined}
      external
    />
  );
}
