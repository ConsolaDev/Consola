import { ChevronRight } from 'lucide-react';
import { agentRunPhase, agentRunSummary, dispatchedAgents } from '../domain/cloudSession';
import type { AgentRun } from '../domain/cloudSession';
import {
  DISPATCHED_STATUS_WORDS,
  dispatchedCount,
  NO_AGENT_REPORT,
  noAgentsWords,
  noSummaryWords,
} from '../domain/cloudSessionMessages';

/**
 * What the runner last reported of an agent run: the first agent's (the foreman's) result, its
 * last message, kept as written with its line breaks (as text: a pull request's author can put
 * anything in it); then each agent it dispatched, a row of its name and status that opens on its
 * last report. The page reads the run again while it lives, so this follows it; once it has
 * ended, it stays, since it is on the run's row.
 */
export function AgentRunReport({ run }: { run: AgentRun }) {
  const phase = agentRunPhase(run);
  const summary = agentRunSummary(run);
  const agents = dispatchedAgents(run);
  const foreman = run.origin.agent;
  return (
    <section className="agent-run-report" aria-label="What the run reported">
      <h2 className="agent-run-heading">
        Result <span className="agent-run-heading-note">from {foreman}</span>
      </h2>
      {summary !== null ? (
        <div className="agent-run-summary">{summary}</div>
      ) : (
        <p className="agent-run-quiet">{noSummaryWords(phase, foreman)}</p>
      )}

      <h2 className="agent-run-heading">
        Agents it dispatched
        {agents.length > 0 && (
          <span className="agent-run-heading-note">{dispatchedCount(agents.length)}</span>
        )}
      </h2>
      {agents.length === 0 ? (
        <p className="agent-run-quiet">{noAgentsWords(phase, foreman)}</p>
      ) : (
        <ul className="agent-run-agents">
          {agents.map((agent) => (
            <li key={agent.id}>
              {/* Uncontrolled, so a fold the person opened stays open through the page's reads. */}
              <details className="agent-run-agent">
                <summary>
                  <ChevronRight className="agent-run-chevron" size={14} aria-hidden="true" />
                  <span
                    className="agent-run-dot"
                    data-status={agent.status === 'working' ? 'running' : agent.status}
                    aria-hidden="true"
                  />
                  <span className="agent-run-agent-name">{agent.agent}</span>
                  <span className="agent-run-agent-status" data-status={agent.status}>
                    {DISPATCHED_STATUS_WORDS[agent.status]}
                  </span>
                </summary>
                <div className="agent-run-summary agent-run-agent-report">
                  {agent.summary?.trim() ? agent.summary : NO_AGENT_REPORT}
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
