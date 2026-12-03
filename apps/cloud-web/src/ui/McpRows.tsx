import {
  availableLine,
  availableName,
  cannotConnectLabel,
  connectionLine,
  connectionState,
  MANAGE,
  needLabel,
  needOf,
} from '../domain/mcpConnectionMessages';
import type { McpNeed } from '../domain/mcpConnections';
import { addressOfService, brandOfMcp, isConnectable, routeOfAvailable } from '../domain/mcpList';
import type { AddedMcp, AvailableMcp } from '../domain/mcpList';
import { hashOfMcps } from '../domain/mcpsRoute';
import { CONNECT } from '../domain/pluginMessages';
import { oneLine } from '../domain/plugins';
import { BrandTile } from './BrandTile';
import { ItemRow } from './ItemRow';
import { StateDot } from './StateDot';

/** Whose logo a server that is not added wears, and the letter it wears without one. */
export function AvailableTile({ mcp, size }: { mcp: AvailableMcp; size?: number }) {
  const url = mcp.kind === 'service' ? addressOfService(mcp.service) : mcp.row.url;
  return <BrandTile brand={brandOfMcp(url)} name={availableName(mcp)} size={size} />;
}

/**
 * A connection, in Added: its server's logo, its name, its host and how it stands. The row opens it;
 * the one thing it waits for (who it acts as, its key, its credentials) is at its right, else Manage,
 * which opens it too.
 */
export function AddedRow({
  mcp: { connection },
  query,
  canManage,
  nameOf,
  onNeed,
}: {
  mcp: AddedMcp;
  query: string;
  canManage: boolean;
  nameOf: (factoryId: string) => string;
  /** Opens it on what it waits for. */
  onNeed: (need: McpNeed) => void;
}) {
  const { url, connectionId } = connection;
  const displayName = oneLine(connection.displayName, 100);
  const state = connectionState(connection, canManage);
  const need = needOf(connection);
  const href = hashOfMcps({ kind: 'connection', connectionId });
  return (
    <ItemRow
      tile={<BrandTile brand={brandOfMcp(url)} name={displayName} />}
      name={displayName}
      line={connectionLine(connection, nameOf)}
      query={query}
      href={href}
      state={<StateDot tone={state.tone}>{state.words}</StateDot>}
      asideStays={need !== null}
      aside={
        !canManage ? undefined : need !== null ? (
          <button
            type="button"
            className="item-button"
            aria-label={`${needLabel(need, connection)}: ${displayName}`}
            onClick={() => onNeed(need)}
          >
            {needLabel(need, connection)}
          </button>
        ) : (
          <a className="item-button" href={href} aria-label={`${MANAGE} ${displayName}`}>
            {MANAGE}
          </a>
        )
      }
    />
  );
}

/** A server that is not added: its logo, its name, who names it, and Connect where it can be. */
export function AvailableRow({
  mcp,
  query,
  canManage,
  opens,
  onConnect,
}: {
  mcp: AvailableMcp;
  query: string;
  canManage: boolean;
  /** It opens its drawer: not while the connections could not be read, so how it stands is not known. */
  opens: boolean;
  onConnect: () => void;
}) {
  const name = availableName(mcp);
  const line = availableLine(mcp);
  const open = isConnectable(mcp);
  return (
    <ItemRow
      tile={<AvailableTile mcp={mcp} />}
      name={name}
      line={line}
      query={query}
      href={opens ? hashOfMcps(routeOfAvailable(mcp)) : undefined}
      quiet={!open}
      state={
        mcp.kind === 'plugin' && mcp.state.kind !== 'connectable' ? (
          <StateDot tone="quiet">{cannotConnectLabel(mcp.state)}</StateDot>
        ) : undefined
      }
      asideStays
      aside={
        open && canManage ? (
          <button
            type="button"
            className="item-button"
            aria-label={`${CONNECT} ${name}${mcp.kind === 'plugin' ? `, ${line}` : ''}`}
            onClick={onConnect}
          >
            {CONNECT}
          </button>
        ) : undefined
      }
    />
  );
}
