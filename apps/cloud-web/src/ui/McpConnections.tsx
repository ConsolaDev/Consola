import { LoaderCircle, RotateCw, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { messageParts } from '../domain/factoryProblems';
import type { McpHealthPlace } from '../domain/mcpConnectionMessages';
import {
  connectionMeta,
  grantsWords,
  healthWords,
  MCP_ADD_HINT,
  MCP_ASK_HINT,
  MCP_HEALTH_LABELS,
  MCP_LIST_STALE,
  MCP_PURPOSE,
  messagesForMcpAnswer,
  NO_RELAY_FOR_CHECK,
  removeQuestion,
  TOOLS_CHANGED,
  toolsReadWords,
} from '../domain/mcpConnectionMessages';
import {
  MCP_LIST_START,
  mcpConnectionChecked,
  mcpReadAnswered,
  mcpReadAsked,
} from '../domain/mcpConnections';
import type {
  McpConnection,
  McpConnections,
  McpList,
  McpRead,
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
 * What Settings › Connections shows of MCP connections (CON-228): the API's answer, the factories
 * the person sees (which name a factory's own connection and a grant, and are offered as owners
 * and grants; null when they could not be read), and whether a quiet read since could not
 * refresh it (`stale`).
 */
export type McpLoad = NonNullable<McpList['shown']>;

/**
 * Reads the workspace's MCP connections and the factories beside them, for the Connections page.
 * `reload` reads both again: loud for the person's Try again, quiet (`true`) for the page's own
 * read after a change, which keeps the list when Consola Cloud does not answer. `show` puts a
 * connection a Check answered in its place and reads again, since a read in flight may predate
 * the check. Only the latest read asked is shown (`mcpReadAnswered`).
 */
export function useMcpConnections(workspaceId: string) {
  const list = useRef<McpList>(MCP_LIST_START);
  const [state, setState] = useState<McpLoad | null>(null);

  const apply = useCallback((next: McpList) => {
    list.current = next;
    setState(next.shown);
  }, []);

  const answer = useCallback(
    async (asked: number, quiet: boolean) => {
      const [connections, factories] = await Promise.all([
        mcpConnectionsService.load({ id: workspaceId }),
        factoriesService.loadFactories({ id: workspaceId }),
      ]);
      const read: McpRead = {
        answer: connections,
        factories:
          factories.kind === 'listed'
            ? factories.factories.map(({ id, name }) => ({ id, name }))
            : null,
      };
      apply(mcpReadAnswered(list.current, asked, read, quiet));
    },
    [workspaceId, apply],
  );

  const reload = useCallback(
    async (quiet = false) => {
      const next = mcpReadAsked(list.current);
      list.current = next.list;
      await answer(next.asked, quiet);
    },
    [answer],
  );

  useEffect(() => {
    void reload();
    // A read asked after this one, never run, drops whatever is still in flight.
    return () => {
      list.current = mcpReadAsked(list.current).list;
    };
  }, [reload]);

  const show = useCallback(
    (connection: McpConnection) => {
      const next = mcpConnectionChecked(list.current, connection);
      apply(next.list);
      void answer(next.asked, true);
    },
    [answer, apply],
  );

  return { state, reload, show };
}

/** Beside a list a quiet read could not refresh: it may be out of date, with Try again. */
function StaleNotice({ onRetry }: { onRetry: () => Promise<void> }) {
  const [pending, setPending] = useState(false);
  return (
    <p className="connections-hint mcp-note">
      <span role="status">{MCP_LIST_STALE}</span>{' '}
      <button
        type="button"
        className="mcp-link"
        disabled={pending}
        onClick={() => {
          setPending(true);
          void onRetry().then(() => setPending(false));
        }}
      >
        {pending ? 'Trying again…' : 'Try again'}
      </button>
    </p>
  );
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
  onQuietRetry,
}: {
  load: McpLoad;
  onAdd: () => void;
  /** The person's Try again, when the connections could not be read. */
  onRetry: () => Promise<void>;
  /** Try again beside a list a quiet read could not refresh, which keeps it shown. */
  onQuietRetry: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const { answer } = load;
  const canManage = answer.kind === 'loaded' && answer.connections.canManage;
  // With rows in Connected, they say what is connected, and the notice of a stale list sits there.
  const none = answer.kind === 'loaded' && answer.connections.connections.length === 0;
  const hint =
    answer.kind !== 'loaded'
      ? messagesForMcpAnswer(answer)
      : canManage
        ? MCP_ADD_HINT
        : MCP_ASK_HINT;
  return (
    <>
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
                none && <span className="settings-chip">Not connected</span>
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
      {none && load.stale && <StaleNotice onRetry={onQuietRetry} />}
    </>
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
  stale,
  nameOf,
  onEdit,
  onShow,
  onChanged,
}: {
  workspaceId: string;
  connections: McpConnections;
  /** A quiet read since could not refresh the list: it says so beside it, with Try again. */
  stale: boolean;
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
      {stale && <StaleNotice onRetry={onChanged} />}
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
  const place: McpHealthPlace = !canManage
    ? 'member'
    : noRelayId === null
      ? 'settings'
      : 'settings-no-relay';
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
          : healthWords(now.health, place),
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
            {healthWords(health, place)}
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
