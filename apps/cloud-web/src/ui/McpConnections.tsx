import { LoaderCircle, RotateCw, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { messageParts } from '../domain/factoryProblems';
import {
  connectionMeta,
  grantsWords,
  healthWords,
  MCP_ADD_HINT,
  MCP_ASK_HINT,
  MCP_HEALTH_LABELS,
  MCP_PURPOSE,
  messagesForMcpAnswer,
  NO_RELAY_FOR_CHECK,
  removeQuestion,
  TOOLS_CHANGED,
  toolsReadWords,
} from '../domain/mcpConnectionMessages';
import type {
  FactoryName,
  McpConnection,
  McpConnections,
  McpFailure,
  McpTools,
} from '../domain/mcpConnections';
import { factoriesService } from '../services/factories';
import { mcpConnectionsService } from '../services/mcpConnections';
import './McpConnections.css';
import { ServiceMark } from './serviceMarks';

/** A row's place in its list, which staggers how the rows come in (`.connections-rise`). */
function rise(index: number): CSSProperties {
  const style: CSSProperties & { '--rise': number } = { '--rise': Math.min(index, 12) };
  return style;
}

/**
 * What Settings › Connections holds of MCP connections (CON-228): the API's answer, and the
 * factories the person sees, which name a factory's own connection, a grant, and the owners and
 * grants the dialog offers. `factories` is null when they could not be read; the rows still show.
 */
export type McpLoad = {
  answer:
    | { kind: 'loaded'; connections: McpConnections }
    | Exclude<McpFailure, { kind: 'name-taken' }>;
  factories: FactoryName[] | null;
};

/**
 * Reads the workspace's MCP connections and the factories beside them, for the Connections page.
 * `reload` reads both again; `show` puts a connection the API just answered (a Check) in its place,
 * with no read in between. Only the latest read's answer is shown.
 */
export function useMcpConnections(workspaceId: string) {
  const [state, setState] = useState<McpLoad | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const asked = ++latest.current;
    const [answer, factories] = await Promise.all([
      mcpConnectionsService.load({ id: workspaceId }),
      factoriesService.loadFactories({ id: workspaceId }),
    ]);
    if (asked !== latest.current) return;
    setState({
      answer,
      factories:
        factories.kind === 'listed'
          ? factories.factories.map(({ id, name }) => ({ id, name }))
          : null,
    });
  }, [workspaceId]);

  useEffect(() => {
    void reload();
    return () => {
      latest.current++;
    };
  }, [reload]);

  const show = useCallback((connection: McpConnection) => {
    latest.current++;
    setState((shown) => {
      if (shown?.answer.kind !== 'loaded') return shown;
      const { connections } = shown.answer;
      return {
        ...shown,
        answer: {
          kind: 'loaded',
          connections: {
            ...connections,
            connections: connections.connections.map((c) =>
              c.connectionId === connection.connectionId ? connection : c,
            ),
          },
        },
      };
    });
  }, []);

  return { state, reload, show };
}

/** Text with what sits between backticks set as code, as every page sets a name. */
export function Words({ text }: { text: string }) {
  return (
    <>
      {messageParts(text).map((part, at) =>
        part.code ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a sentence's parts never move.
          <code key={at} className="mcp-code">
            {part.text}
          </code>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a sentence's parts never move.
          <span key={at}>{part.text}</span>
        ),
      )}
    </>
  );
}

/** The tools a check read, each marked read-only or not, as the relay took the server's word. */
export function ToolList({ names }: { names: McpTools['names'] }) {
  return (
    <ul className="mcp-tool-list">
      {names.map((tool) => (
        <li key={tool.name}>
          <code className="mcp-code">{tool.name}</code>
          <span className="mcp-tool-kind" data-kind={tool.readOnly ? 'read' : 'write'}>
            {tool.readOnly ? 'read-only' : 'changes things'}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The MCP server row in Available, as the design sketches it, whatever is connected already: what
 * MCP is for, Add for owners and admins (`canManage`), else who to ask; or why the connections
 * could not be read.
 */
export function McpAvailable({
  load,
  onAdd,
  onRetry,
}: {
  load: McpLoad;
  onAdd: () => void;
  onRetry: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const { answer } = load;
  const canManage = answer.kind === 'loaded' && answer.connections.canManage;
  const hint =
    answer.kind !== 'loaded'
      ? messagesForMcpAnswer(answer)
      : canManage
        ? MCP_ADD_HINT
        : MCP_ASK_HINT;
  return (
    <ul className="connections-list">
      <li className="connections-service connections-rise">
        <span className="connections-tile">
          <ServiceMark service="mcp" />
        </span>
        <div className="connections-text">
          <span className="connections-name">MCP server</span>
          <span className="connections-description">{MCP_PURPOSE}</span>
          <span className="connections-hint">
            <Words text={hint} />
          </span>
        </div>
        <div className="connections-aside">
          {answer.kind === 'loaded' ? (
            canManage ? (
              <button
                type="button"
                className="settings-button accent connections-connect"
                onClick={onAdd}
              >
                Add
              </button>
            ) : (
              <span className="settings-chip">Not connected</span>
            )
          ) : (
            answer.kind === 'unavailable' && (
              <button
                type="button"
                className="settings-button"
                disabled={pending}
                onClick={() => {
                  setPending(true);
                  void onRetry().then(() => setPending(false));
                }}
              >
                <RotateCw
                  className={pending ? 'connections-spin' : undefined}
                  size={16}
                  aria-hidden="true"
                />
                Try again
              </button>
            )
          )}
        </div>
      </li>
    </ul>
  );
}

/**
 * The MCP connections the person sees, in the Connected group, one row each; another is added
 * from the MCP server row in Available. Check is off, saying why once under the list, on a server
 * with no relay to read tools with (`relayConfigured`).
 */
export function McpConnected({
  workspaceId,
  connections,
  nameOf,
  onEdit,
  onShow,
  onChanged,
}: {
  workspaceId: string;
  connections: McpConnections;
  nameOf: (factoryId: string) => string;
  onEdit: (connection: McpConnection) => void;
  onShow: (connection: McpConnection) => void;
  onChanged: () => Promise<void>;
}) {
  const noRelayId = useId();
  const { canManage, relayConfigured } = connections;
  const noRelay = canManage && !relayConfigured;
  return (
    <>
      <ul className="connections-list">
        {connections.connections.map((connection, index) => (
          <McpRow
            key={connection.connectionId}
            workspaceId={workspaceId}
            connection={connection}
            index={index}
            canManage={canManage}
            noRelayId={noRelay ? noRelayId : null}
            nameOf={nameOf}
            onEdit={onEdit}
            onShow={onShow}
            onChanged={onChanged}
          />
        ))}
      </ul>
      {noRelay && (
        <p id={noRelayId} className="connections-hint mcp-note">
          {NO_RELAY_FOR_CHECK}
        </p>
      )}
    </>
  );
}

/**
 * One connection: its name and the name files use, whose it is and its tools, its address, who
 * it is granted to, its health in words and whether its tools changed; for owners and admins,
 * Check, Edit and Remove, which asks first, in place.
 */
function McpRow({
  workspaceId,
  connection,
  index,
  canManage,
  noRelayId,
  nameOf,
  onEdit,
  onShow,
  onChanged,
}: {
  workspaceId: string;
  connection: McpConnection;
  index: number;
  canManage: boolean;
  /** The note that says why Check is off, or null when it can be pressed. */
  noRelayId: string | null;
  nameOf: (factoryId: string) => string;
  onEdit: (connection: McpConnection) => void;
  onShow: (connection: McpConnection) => void;
  onChanged: () => Promise<void>;
}) {
  const { displayName, name, url, health, tools } = connection;
  const [pending, setPending] = useState<'check' | 'remove' | null>(null);
  const [asking, setAsking] = useState(false);
  const [checked, setChecked] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const ask = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);

  // Asking puts the keyboard on Keep; answering Keep puts it back on Remove.
  useEffect(() => {
    if (asking) keep.current?.focus();
    else if (wasAsking.current) ask.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  async function check() {
    setPending('check');
    setFailure(null);
    setChecked(null);
    const answer = await mcpConnectionsService.check({ id: workspaceId }, connection.connectionId);
    setPending(null);
    if (answer.kind === 'checked') {
      const { connection: now } = answer;
      setChecked(
        now.health === 'ok' && now.tools !== null
          ? toolsReadWords(now.tools.names)
          : healthWords(now.health),
      );
      onShow(now);
      return;
    }
    setFailure(messagesForMcpAnswer(answer));
    if (answer.kind === 'not-found') await onChanged();
  }

  async function remove() {
    setPending('remove');
    setFailure(null);
    const answer = await mcpConnectionsService.remove({ id: workspaceId }, connection.connectionId);
    if (answer.kind === 'removed' || answer.kind === 'not-found') {
      // Gone on the server, by this press or another: the list loads without it.
      await onChanged();
      return;
    }
    setFailure(messagesForMcpAnswer(answer));
    setPending(null);
  }

  const busy = pending !== null;
  return (
    <li
      className="connections-service mcp-row connections-rise"
      style={rise(index)}
      data-asking={asking || undefined}
    >
      <span className="connections-tile">
        <ServiceMark service="mcp" />
      </span>
      <div className="connections-text">
        <span className="connections-account-name">
          <span className="connections-name">{displayName}</span>
          <code className="mcp-code">{name}</code>
        </span>
        <span className="connections-meta">{connectionMeta(connection, nameOf)}</span>
        <span className="connections-meta mcp-url" title={url}>
          {url}
        </span>
        <span className="connections-meta">{grantsWords(connection, nameOf)}</span>
        {health !== 'ok' && (
          <p className="mcp-health" data-health={health}>
            {healthWords(health)}
          </p>
        )}
        {tools?.changed && (
          <p className="connections-warning">
            <TriangleAlert size={14} aria-hidden="true" />
            {TOOLS_CHANGED}
          </p>
        )}
        {tools !== null && tools.names.length > 0 && (
          <details className="mcp-tools">
            <summary>Tools</summary>
            <ToolList names={tools.names} />
          </details>
        )}
      </div>
      <div className="mcp-aside">
        <span className="mcp-status" data-health={health}>
          {MCP_HEALTH_LABELS[health]}
        </span>
        {canManage && !asking && (
          <div className="connections-actions mcp-actions">
            <button
              type="button"
              className="connections-ghost"
              disabled={busy || noRelayId !== null}
              aria-describedby={noRelayId ?? undefined}
              aria-label={`Check ${displayName}`}
              onClick={() => void check()}
            >
              {pending === 'check' && (
                <LoaderCircle className="connections-spin" size={14} aria-hidden="true" />
              )}
              {pending === 'check' ? 'Checking…' : 'Check'}
            </button>
            <button
              type="button"
              className="connections-ghost"
              disabled={busy}
              aria-label={`Edit ${displayName}`}
              onClick={() => onEdit(connection)}
            >
              Edit
            </button>
            <button
              ref={ask}
              type="button"
              className="connections-ghost danger"
              disabled={busy}
              aria-label={`Remove ${displayName}`}
              onClick={() => {
                setChecked(null);
                setAsking(true);
              }}
            >
              Remove
            </button>
          </div>
        )}
      </div>

      {(asking || failure !== null || checked !== null) && (
        <div className="mcp-row-body">
          {checked !== null && (
            <p className="connections-meta" role="status">
              {checked}
            </p>
          )}
          {asking && (
            // Escape here answers Keep, rather than closing Settings.
            <fieldset
              className="connections-confirm"
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                if (!busy) setAsking(false);
              }}
            >
              <legend className="connections-sr">Remove {displayName}?</legend>
              <p>
                <Words text={removeQuestion(connection)} />
              </p>
              <div className="connections-confirm-actions">
                <button
                  ref={keep}
                  type="button"
                  className="settings-button"
                  disabled={busy}
                  onClick={() => setAsking(false)}
                >
                  Keep
                </button>
                <button
                  type="button"
                  className="settings-button danger"
                  disabled={busy}
                  onClick={() => void remove()}
                >
                  {pending === 'remove' && (
                    <LoaderCircle className="connections-spin" size={16} aria-hidden="true" />
                  )}
                  {pending === 'remove' ? 'Removing…' : `Remove ${displayName}`}
                </button>
              </div>
            </fieldset>
          )}
          {failure !== null && (
            <p className="connections-error" role="alert">
              <Words text={failure} />
            </p>
          )}
        </div>
      )}
    </li>
  );
}
