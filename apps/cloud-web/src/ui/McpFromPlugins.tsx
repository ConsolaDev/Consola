import { useId, useState } from 'react';
import { connectionHealthLabel, isConnected } from '../domain/mcpConnectionMessages';
import type { McpConnection } from '../domain/mcpConnections';
import {
  addressPartsWords,
  CONNECT,
  connectionAboveWords,
  FROM_PLUGINS,
  FROM_PLUGINS_INTRO,
  HOW_AGENTS_USE_SERVERS,
  needsWords,
  PLUGIN_SERVERS_UNREAD,
  sameAddressWords,
  serverNotes,
  serverReach,
  serverWords,
  TRY_AGAIN,
  TRYING_AGAIN,
} from '../domain/pluginMessages';
import { oneLine, sortRows } from '../domain/plugins';
import type { McpRow } from '../domain/plugins';
import { pluginServerState, sharedWith } from '../domain/pluginServers';
import { hashOfPlugin } from '../domain/pluginsRoute';
import { rise } from './ConnectionParts';
import { Words } from './McpConnections';
import { FromPlugin, StaleNote } from './PluginParts';
import { ServiceMark } from './serviceMarks';
import type { usePlugins } from './usePlugins';

/**
 * Customize › MCPs' "From plugins" (CON-268): each MCP server an installed plugin names, whose
 * plugin it is, and Connect, which opens the MCP dialog with what the plugin says filled in. One
 * whose address has a connection says how that connection stands, in its row's own words (Connected,
 * Not signed in, Needs signing in again…), whichever plugin named it; one that cannot be connected
 * says why. Nothing is shown while no plugin names any.
 */
export function McpFromPlugins({
  plugins,
  connections,
  canManage,
  onConnect,
}: {
  plugins: ReturnType<typeof usePlugins>;
  /** The connections the person sees; null when they could not be read. */
  connections: readonly McpConnection[] | null;
  canManage: boolean;
  onConnect: (row: McpRow) => void;
}) {
  const id = useId();
  const { state } = plugins;
  const [pending, setPending] = useState(false);
  if (state === null) return null;
  if (state.answer.kind !== 'loaded') {
    return (
      <p className="connections-hint mcp-note">
        {PLUGIN_SERVERS_UNREAD}{' '}
        <button
          type="button"
          className="mcp-link"
          aria-disabled={pending}
          onClick={() => {
            if (pending) return;
            setPending(true);
            void plugins.reload().then(() => setPending(false));
          }}
        >
          {pending ? TRYING_AGAIN : TRY_AGAIN}
        </button>
      </p>
    );
  }
  const { mcpServers } = state.answer.plugins.components;
  if (mcpServers.length === 0) return null;
  const rows = sortRows(mcpServers);
  return (
    <section className="connections-group" aria-labelledby={id}>
      <div className="connections-group-head stacked">
        <h2 id={id} className="connections-group-label">
          {FROM_PLUGINS}
        </h2>
        <p className="connections-group-purpose">
          {FROM_PLUGINS_INTRO} {HOW_AGENTS_USE_SERVERS}
        </p>
      </div>
      <ul className="connections-list">
        {rows.map((row, index) => (
          <PluginServerRow
            // biome-ignore lint/suspicious/noArrayIndexKey: one plugin may name two servers alike.
            key={`${row.installId} ${row.name} ${index}`}
            row={row}
            rows={rows}
            index={index}
            connections={connections}
            canManage={canManage}
            onConnect={onConnect}
          />
        ))}
      </ul>
      {state.stale && <StaleNote onRetry={() => plugins.reload(true)} />}
    </section>
  );
}

function PluginServerRow({
  row,
  rows,
  index,
  connections,
  canManage,
  onConnect,
}: {
  row: McpRow;
  rows: readonly McpRow[];
  index: number;
  connections: readonly McpConnection[] | null;
  canManage: boolean;
  onConnect: (row: McpRow) => void;
}) {
  const state = pluginServerState(row, connections);
  const reach = serverReach(row);
  const why = serverWords(state);
  const shared = sameAddressWords(sharedWith(row, rows));
  const open = state.kind === 'connectable';
  const name = oneLine(row.name);
  const held = state.kind === 'connected' ? state.connection : null;
  // What to know before connecting it; one with a connection needs none of it any more.
  const facts = open
    ? [addressPartsWords(row.url), shared, ...serverNotes(row)]
    : held !== null
      ? [isConnected(held) ? null : connectionAboveWords(held.displayName), shared]
      : [needsWords(row.needs), shared];
  return (
    <li className="connections-service mcp-row connections-rise" style={rise(index)}>
      <span className="connections-tile">
        <ServiceMark service="mcp" />
      </span>
      <div className="connections-text">
        <span className="connections-name">{name}</span>
        <span className="connections-meta">
          From <FromPlugin inline href={hashOfPlugin(row.installId)} plugin={row.plugin} />
        </span>
        {reach !== null && (
          <span className="connections-meta mcp-url" title={reach}>
            {reach}
          </span>
        )}
        {why !== null && <span className="connections-meta">{why}</span>}
        {facts.map(
          (fact) =>
            fact !== null && (
              <span key={fact} className="connections-meta">
                <Words text={fact} />
              </span>
            ),
        )}
      </div>
      <div className="mcp-aside">
        {held !== null && (
          <span className="mcp-status" data-health={held.health}>
            {connectionHealthLabel(held)}
          </span>
        )}
        {open && canManage && (
          <button
            type="button"
            className="settings-button connections-connect"
            aria-label={`${CONNECT} ${name}, from ${oneLine(row.plugin, 60)}`}
            onClick={() => onConnect(row)}
          >
            {CONNECT}
          </button>
        )}
      </div>
    </li>
  );
}
