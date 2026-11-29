import { ArrowUpRight, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Factory } from '../domain/factories';
import {
  agentServerWords,
  FACTORY_ADD_HINT,
  FACTORY_MCP_PURPOSE,
  factoryConnectionMeta,
  healthWords,
  MCP_ASK_HINT,
  MCP_HEALTH_LABELS,
  messagesForMcpAnswer,
  NO_AGENT_SERVERS,
  NO_FACTORY_CONNECTIONS,
  SHARED_SANDBOX_NOTE,
  shadowedWords,
  TOOLS_CHANGED,
} from '../domain/mcpConnectionMessages';
import type { FactoryMcpConnections, McpFailure } from '../domain/mcpConnections';
import { mcpDialogKey } from '../domain/mcpConnections';
import { sectionIdOfHash } from '../domain/sections';
import { hashOfSettingsPage, SETTINGS_SECTION_ID } from '../domain/settings';
import type { MyWorkspace } from '../domain/workspace';
import { currentHash, onHashChange } from '../services/address';
import { mcpConnectionsService } from '../services/mcpConnections';
import { McpConnectionDialog } from './McpConnectionDialog';
import { Words } from './McpConnections';
import './McpConnections.css';
import { ServiceMark } from './serviceMarks';

type FactoryAnswer =
  | { kind: 'found'; view: FactoryMcpConnections }
  | Exclude<McpFailure, { kind: 'name-taken' }>;
type FactoryConnection = FactoryMcpConnections['connections'][number];
type AgentServers = FactoryMcpConnections['agents'][number];

/**
 * A factory's MCP servers, in its Settings (CON-228): the connections its agents may use (its
 * own, and the workspace's granted to it, each with the access its grant gives; a workspace one
 * its own of the same name overrides is listed as not used), then each agent of its latest files
 * that names a server, with what each server gives it and what keeps it from them, in the API's
 * words.
 *
 * Every member who sees the factory sees this; owners and admins (`canManage`, the API's) add a
 * server of the factory's own here, and check, edit, grant and remove connections in Settings ›
 * Connections, after which the section reads them again. A member reads who to ask, and no
 * control.
 */
export function FactoryMcpSection({
  factory,
  workspace,
}: {
  factory: Factory;
  workspace: MyWorkspace;
}) {
  const headingId = useId();
  const [answer, setAnswer] = useState<FactoryAnswer | null>(null);
  const [adding, setAdding] = useState(false);
  const latest = useRef(0);

  const workspaceId = workspace.id;
  const factoryId = factory.id;
  const load = useCallback(async () => {
    const asked = ++latest.current;
    const read = await mcpConnectionsService.loadForFactory({ id: workspaceId }, factoryId);
    if (asked === latest.current) setAnswer(read);
  }, [workspaceId, factoryId]);

  useEffect(() => {
    void load();
    return () => {
      latest.current++;
    };
  }, [load]);

  // Settings opens over this page, and a server is checked, edited or granted there: the section
  // reads the factory's servers again, quietly, as Settings closes.
  useEffect(
    () =>
      onHashChange(() => {
        if (sectionIdOfHash(currentHash()) !== SETTINGS_SECTION_ID) void load();
      }),
    [load],
  );

  return (
    <section className="group" aria-labelledby={headingId}>
      <h2 id={headingId} className="group-label">
        MCP servers
      </h2>
      <div className="group-box mcp-factory">
        {answer === null ? (
          <p className="mcp-factory-body mcp-quiet" role="status">
            Loading the MCP servers…
          </p>
        ) : answer.kind === 'found' ? (
          <FactoryView view={answer.view} onAdd={() => setAdding(true)} />
        ) : (
          <Unread answer={answer} onRetry={load} />
        )}
      </div>
      {adding && (
        <McpConnectionDialog
          key={mcpDialogKey({ kind: 'add', owner: { kind: 'factory', factoryId } })}
          place="factory"
          workspace={{ id: workspaceId }}
          mode={{ kind: 'add', owner: { kind: 'factory', factoryId } }}
          factories={[{ id: factoryId, name: factory.name }]}
          onSaved={load}
          onClose={() => setAdding(false)}
        />
      )}
    </section>
  );
}

/** What stands in for the section when it could not be read, with Try again where it helps. */
function Unread({
  answer,
  onRetry,
}: {
  answer: Exclude<FactoryAnswer, { kind: 'found' }>;
  onRetry: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <div className="mcp-factory-body">
      <p role="alert">
        <Words text={messagesForMcpAnswer(answer)} />
      </p>
      {answer.kind === 'unavailable' && (
        <div className="mcp-factory-row">
          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={() => {
              setPending(true);
              void onRetry().then(() => setPending(false));
            }}
          >
            Try again
          </button>
        </div>
      )}
    </div>
  );
}

function FactoryView({ view, onAdd }: { view: FactoryMcpConnections; onAdd: () => void }) {
  const { canManage, connections, agents } = view;
  const naming = agents.filter((agent) => agent.servers.length > 0 || agent.problems.length > 0);
  return (
    <>
      <div className="mcp-factory-head">
        <span className="mcp-factory-tile">
          <ServiceMark service="mcp" size={18} />
        </span>
        <p className="mcp-factory-description">{FACTORY_MCP_PURPOSE}</p>
        {canManage && (
          <button type="button" className="button" onClick={onAdd}>
            Add a server
          </button>
        )}
      </div>

      {connections.length === 0 ? (
        <div className="mcp-factory-body">
          <p className="mcp-quiet">
            {NO_FACTORY_CONNECTIONS} {canManage ? FACTORY_ADD_HINT : MCP_ASK_HINT}
          </p>
        </div>
      ) : (
        <ul className="mcp-factory-list">
          {connections.map((connection) => (
            <FactoryConnectionRow key={connection.connectionId} connection={connection} />
          ))}
        </ul>
      )}
      {connections.length > 0 && (
        <div className="mcp-factory-body mcp-factory-foot">
          {canManage ? (
            <a className="mcp-ghost" href={hashOfSettingsPage('connections')}>
              Check, edit and grant in Settings › Connections
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          ) : (
            <p className="mcp-quiet">{MCP_ASK_HINT}</p>
          )}
        </div>
      )}

      <div className="mcp-factory-body">
        <h3 className="mcp-factory-subhead">Agents</h3>
        {naming.length === 0 ? (
          <p className="mcp-quiet">{NO_AGENT_SERVERS}</p>
        ) : (
          <>
            <ul className="mcp-agents">
              {naming.map((agent) => (
                <AgentRow key={agent.agent} agent={agent} />
              ))}
            </ul>
            {agents.length > 1 && <p className="mcp-quiet">{SHARED_SANDBOX_NOTE}</p>}
          </>
        )}
      </div>
    </>
  );
}

/** A connection the factory may use: whose it is, what the factory may do, its health. */
function FactoryConnectionRow({ connection }: { connection: FactoryConnection }) {
  const { displayName, name, health, tools, shadowed } = connection;
  return (
    <li className="mcp-factory-connection" data-shadowed={shadowed || undefined}>
      <div className="mcp-factory-text">
        <span className="mcp-factory-title">
          <span className="mcp-factory-name">{displayName}</span>
          <code className="mcp-code">{name}</code>
        </span>
        <span className="mcp-quiet">{factoryConnectionMeta(connection)}</span>
        {shadowed && (
          <p className="mcp-quiet">
            <Words text={shadowedWords(name)} />
          </p>
        )}
        {!shadowed && health !== 'ok' && (
          <p className="mcp-health" data-health={health}>
            {healthWords(health, 'factory')}
          </p>
        )}
        {!shadowed && tools?.changed && (
          <p className="mcp-warning">
            <TriangleAlert size={14} aria-hidden="true" />
            {TOOLS_CHANGED}
          </p>
        )}
      </div>
      <span className="mcp-status" data-health={shadowed ? 'unused' : health}>
        {shadowed ? 'Not used' : MCP_HEALTH_LABELS[health]}
      </span>
    </li>
  );
}

/** An agent that names servers: each server and what it gives it, then its problems, word for word. */
function AgentRow({ agent }: { agent: AgentServers }) {
  return (
    <li className="mcp-agent">
      <code className="mcp-code mcp-agent-name">{agent.agent}</code>
      <ul className="mcp-agent-servers">
        {agent.servers.map((server) => (
          <li key={server.name} data-connected={server.connectionId !== null || undefined}>
            <code className="mcp-code">{server.name}</code>
            <span className="mcp-quiet">{agentServerWords(server)}</span>
          </li>
        ))}
      </ul>
      {agent.problems.length > 0 && (
        <ul className="mcp-problems">
          {agent.problems.map((problem) => (
            <li key={`${problem.code}:${problem.server ?? ''}:${problem.message}`}>
              <TriangleAlert size={14} aria-hidden="true" />
              <span>
                <Words text={problem.message} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
