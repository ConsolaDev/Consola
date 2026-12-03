import { Plus } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import {
  ADD_MCP,
  ADDED_TITLE,
  AVAILABLE_TITLE,
  factoryNamer,
  MCP_ASK_HINT,
  MCP_GONE,
  MCP_GONE_TITLE,
  MCP_LIST_STALE,
  MCPS_TITLE,
  MCPS_UNREAD_TITLE,
  mcpsFoundWords,
  mcpsIntro,
  messagesForMcpAnswer,
  noMcpMatches,
  NOTHING_ADDED,
  NOTHING_ADDED_ASK,
  SEARCH_MCPS,
  signInResultTitle,
  signInResultWords,
  needOf,
} from '../domain/mcpConnectionMessages';
import { mcpDialogKey, signInResultFor, startOn } from '../domain/mcpConnections';
import type { ActsAsStart, McpConnection, McpSignInResult } from '../domain/mcpConnections';
import {
  addedMcps,
  availableMcps,
  keyOfMcp,
  mcpAt,
  searchAdded,
  searchAvailable,
} from '../domain/mcpList';
import type { AvailableMcp, ShownMcp } from '../domain/mcpList';
import { hashOfMcps, MCPS_HASH_LIST, mcpsRouteOfHash } from '../domain/mcpsRoute';
import type { McpsRoute } from '../domain/mcpsRoute';
import {
  CLEAR_SEARCH,
  FROM_PLUGINS,
  mcpStartOf,
  PLUGIN_SERVERS_UNREAD,
  PLUGINS_STALE,
  TRY_AGAIN,
  TRYING_AGAIN,
} from '../domain/pluginMessages';
import { currentHash, onHashChange, openHash, replaceHash } from '../services/address';
import { takeMcpSignInResult } from '../services/mcpSignInAddress';
import { CustomizeHeader, SearchBox } from './CustomizeHeader';
import { ItemGrid, ItemGroup, ItemsLoading, NothingFound } from './ItemRow';
import { McpConnectionDialog } from './McpConnectionDialog';
import type { McpDialogMode } from './McpConnectionDialog';
import { RetryNote, useMcpConnections, Words } from './McpConnections';
import { AvailableDrawer, ConnectionDrawer } from './McpDrawer';
import { AddedRow, AvailableRow } from './McpRows';
import { NoticeCard } from './NoticeCard';
import type { SectionProps } from './sections';
import { usePlugins } from './usePlugins';
import './Mcps.css';

/** Where the page is, which stays where it was while Settings is open over it. */
function useMcpsRoute(): McpsRoute {
  const hash = useSyncExternalStore(onHashChange, currentHash);
  const [last, setLast] = useState<{ hash: string; route: McpsRoute }>(() => ({
    hash,
    route: mcpsRouteOfHash(hash) ?? { kind: 'list' },
  }));
  if (last.hash === hash) return last.route;
  const route = mcpsRouteOfHash(hash) ?? last.route;
  setLast({ hash, route });
  return route;
}

/** The dialog open, and the MCP whose drawer stays under it as it was until it closes. */
type OpenDialog = { mode: McpDialogMode; over: ShownMcp | null };

/** What the dialog is opened with for a server that is not added. */
function connectMode(mcp: AvailableMcp): McpDialogMode {
  return mcp.kind === 'service'
    ? { kind: 'add', service: mcp.service.id }
    : { kind: 'add', start: mcpStartOf(mcp.row) };
}

/**
 * Customize › MCPs (`#/mcps`, CON-228, CON-266): the remote MCP servers the workspace connected by
 * address, with an API key or a sign-in, for itself or for one factory (Added, how each stands
 * under its name), then those it could connect (Available): the servers its installed plugins name
 * (CON-268) and the well-known services, each server in one list, once (`mcpList.ts`). One opens in
 * a drawer, whose address links to it (`mcpsRoute.ts`). Every member sees the page; only owners and
 * admins add, check, edit, grant and remove, as the server says (`canManage`). The dialog
 * (`McpConnectionDialog`) sits at the page's root, so it stays open while the lists behind it are
 * read again.
 */
export function McpsPage({ me, workspace }: SectionProps) {
  const route = useMcpsRoute();
  const mcp = useMcpConnections(workspace.id);
  const plugins = usePlugins(workspace.id);
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  // The connection whose drawer asks who agents act as, from its own button, its row's or the
  // dialog's, and what the question opens on.
  const [changing, setChanging] = useState<{ connectionId: string; start: ActsAsStart } | null>(
    null,
  );
  // How a sign-in the API sent the person back from ended, said once (`?mcp=`, cleared as read).
  const [signedIn, setSignedIn] = useState<McpSignInResult | 'unknown' | null>(null);
  // The connection it was for, which the API's address names: its drawer says it.
  const [signedInTo, setSignedInTo] = useState<string | null>(null);
  useEffect(() => {
    const result = takeMcpSignInResult();
    if (result === null) return;
    setSignedIn(result);
    const at = mcpsRouteOfHash(currentHash());
    setSignedInTo(at?.kind === 'connection' ? at.connectionId : null);
  }, []);
  // Over no connection, a sign-in is never said to have worked.
  const endedHere = signInResultFor(signedIn, null, me.user.id);
  const addedHeading = useRef<HTMLHeadingElement>(null);
  const availableHeading = useRef<HTMLHeadingElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  const listed = mcp.state?.answer.kind === 'loaded' ? mcp.state.answer.connections : null;
  const unread = mcp.state !== null && mcp.state.answer.kind !== 'loaded' ? mcp.state.answer : null;
  const view = plugins.state?.answer.kind === 'loaded' ? plugins.state.answer.plugins : null;
  const canManage = listed?.canManage === true;
  const factories = mcp.state?.factories ?? null;
  const nameOf = factoryNamer(factories);
  const personOf = (personId: string) =>
    mcp.people === null ? undefined : (mcp.people.get(personId) ?? null);

  const rows = view?.components.mcpServers ?? [];
  const added = addedMcps(listed?.connections ?? [], rows);
  // Until both are read, what is available is not known: a plugin may name a well-known service.
  const ready = mcp.state !== null && plugins.state !== null;
  // With the connections unread, only what the plugins name is known, and not how it stands.
  const available = !ready
    ? []
    : listed !== null
      ? availableMcps(listed.connections, rows)
      : availableMcps([], rows).filter((each) => each.kind === 'plugin');
  const addedShown = searchAdded(added, query, nameOf);
  const availableShown = searchAvailable(available, query);
  const searching = query.trim() !== '';
  const found = addedShown.length + availableShown.length;

  // What the drawer shows. Under a dialog it stays what it was: a server just connected becomes its
  // connection's drawer once the dialog closes, never over it.
  const named = route.kind === 'list' || listed === null ? null : mcpAt(route, added, available);
  const shown = dialog === null ? named : dialog.over;
  const gone = route.kind !== 'list' && listed !== null && ready && named === null;

  // A removed connection leaves with the row that had the keyboard, and a dialog or a drawer may
  // close on something that went meanwhile: the keyboard goes to the heading of the group that
  // holds the rows now, rather than to the page's body.
  const count = listed?.connections.length ?? null;
  const lastCount = useRef(count);
  const giveFocus = useEffectEvent(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (!lost) return;
    const heading = [addedHeading, availableHeading, title].find((each) => each.current !== null);
    heading?.current?.focus();
  });
  useEffect(() => {
    const before = lastCount.current;
    lastCount.current = count;
    if (count !== null && before !== null && count < before) giveFocus();
  }, [count]);
  const over = dialog !== null || shown !== null;
  const wasOver = useRef(false);
  useEffect(() => {
    if (wasOver.current && !over) giveFocus();
    wasOver.current = over;
  }, [over]);

  const open = (mode: McpDialogMode) => setDialog({ mode, over: shown });
  /** Opens a connection on what it waits for. */
  const askFor = (connection: McpConnection) => {
    const need = needOf(connection);
    const { connectionId } = connection;
    if (need !== null) setChanging({ connectionId, start: startOn(need, connection) });
    openHash(hashOfMcps({ kind: 'connection', connectionId }));
  };
  const close = () => {
    setChanging(null);
    // A sign-in's end is said once: in its drawer, until it closes.
    if (signedInTo !== null) setSignedIn(null);
    openHash(MCPS_HASH_LIST);
  };

  return (
    <div className="mcps-page">
      <CustomizeHeader
        title={MCPS_TITLE}
        titleRef={title}
        line={mcpsIntro(workspace.name)}
        actions={
          canManage ? (
            <button
              type="button"
              className="item-button primary"
              onClick={() => open({ kind: 'add' })}
            >
              <Plus size={14} aria-hidden="true" />
              {ADD_MCP}
            </button>
          ) : undefined
        }
      >
        <SearchBox
          label={SEARCH_MCPS}
          value={query}
          onChange={setQuery}
          found={searching && ready ? mcpsFoundWords(found) : null}
        />
      </CustomizeHeader>

      {endedHere !== null && (signedInTo === null || gone) && (
        <NoticeCard tone="caution" title={signInResultTitle(endedHere)} role="alert">
          <p>
            {signInResultWords(endedHere)}{' '}
            <button type="button" className="mcp-link" onClick={() => setSignedIn(null)}>
              Dismiss
            </button>
          </p>
        </NoticeCard>
      )}
      {gone && dialog === null && (
        <NoticeCard tone="plain" title={MCP_GONE_TITLE} role="status">
          <p>
            {MCP_GONE}{' '}
            <button type="button" className="mcp-link" onClick={() => replaceHash(MCPS_HASH_LIST)}>
              Dismiss
            </button>
          </p>
        </NoticeCard>
      )}

      {mcp.state === null ? (
        <ItemsLoading label="Loading the MCPs…" />
      ) : searching && ready && found === 0 ? (
        <NothingFound
          words={noMcpMatches(query)}
          clear={CLEAR_SEARCH}
          onClear={() => setQuery('')}
        />
      ) : (
        <>
          {unread !== null && (
            <NoticeCard tone="bad" title={MCPS_UNREAD_TITLE} role="alert">
              <p>
                <Words text={messagesForMcpAnswer(unread)} />
              </p>
              {unread.kind === 'unavailable' && <TryAgain onRetry={() => mcp.reload()} />}
            </NoticeCard>
          )}
          {listed !== null && added.length === 0 && !searching && (
            <p className="mcps-none">{canManage ? NOTHING_ADDED : NOTHING_ADDED_ASK}</p>
          )}
          {addedShown.length > 0 && (
            <ItemGroup
              title={ADDED_TITLE}
              count={searching ? addedShown.length : added.length}
              titleRef={addedHeading}
            >
              <ItemGrid>
                {addedShown.map((each) => (
                  <AddedRow
                    key={each.connection.connectionId}
                    mcp={each}
                    query={query}
                    canManage={canManage}
                    nameOf={nameOf}
                    onNeed={() => askFor(each.connection)}
                  />
                ))}
              </ItemGrid>
            </ItemGroup>
          )}
          {mcp.state.stale && <RetryNote words={MCP_LIST_STALE} onRetry={() => mcp.reload(true)} />}
          {plugins.state === null ? (
            <ItemsLoading label="Loading the plugins’ servers…" rows={2} />
          ) : (
            availableShown.length > 0 && (
              <ItemGroup
                title={listed === null ? FROM_PLUGINS : AVAILABLE_TITLE}
                count={availableShown.length}
                titleRef={availableHeading}
                aside={
                  listed !== null && !canManage && added.length > 0 ? (
                    <span className="mcps-note">{MCP_ASK_HINT}</span>
                  ) : undefined
                }
              >
                <ItemGrid>
                  {availableShown.map((each) => (
                    <AvailableRow
                      key={keyOfMcp({ kind: 'available', mcp: each })}
                      mcp={each}
                      query={query}
                      canManage={canManage}
                      opens={listed !== null}
                      onConnect={() => open(connectMode(each))}
                    />
                  ))}
                </ItemGrid>
              </ItemGroup>
            )
          )}
          {plugins.state !== null && view === null && (
            <RetryNote words={PLUGIN_SERVERS_UNREAD} onRetry={() => plugins.reload()} />
          )}
          {view !== null && plugins.state?.stale && (
            <RetryNote words={PLUGINS_STALE} onRetry={() => plugins.reload(true)} />
          )}
        </>
      )}

      {shown?.kind === 'added' && (
        <ConnectionDrawer
          key={keyOfMcp(shown)}
          me={me}
          workspaceId={workspace.id}
          mcp={shown.mcp}
          plugins={view?.plugins ?? []}
          canManage={canManage}
          relayConfigured={listed?.relayConfigured === true}
          changing={
            changing?.connectionId === shown.mcp.connection.connectionId ? changing.start : null
          }
          onChangeActsAs={(start) =>
            setChanging(
              start === null ? null : { connectionId: shown.mcp.connection.connectionId, start },
            )
          }
          signedIn={
            signedInTo === shown.mcp.connection.connectionId
              ? signInResultFor(signedIn, shown.mcp.connection, me.user.id)
              : null
          }
          onDismissSignedIn={() => setSignedIn(null)}
          nameOf={nameOf}
          personOf={personOf}
          onEdit={() => open({ kind: 'edit', connection: shown.mcp.connection })}
          onShow={mcp.show}
          onChanged={() => mcp.reload(true)}
          onRemoved={() => {
            replaceHash(MCPS_HASH_LIST);
            return mcp.reload(true);
          }}
          onClose={close}
        />
      )}
      {shown?.kind === 'available' && (
        <AvailableDrawer
          key={keyOfMcp(shown)}
          mcp={shown.mcp}
          plugins={view?.plugins ?? []}
          canManage={canManage}
          onConnect={() => open(connectMode(shown.mcp))}
          onClose={close}
        />
      )}
      {dialog !== null && (
        <McpConnectionDialog
          key={mcpDialogKey(dialog.mode)}
          me={me.user}
          workspace={{ id: workspace.id }}
          mode={dialog.mode}
          factories={factories}
          relayConfigured={listed?.relayConfigured}
          place={listed?.relayConfigured === false ? 'servers-no-relay' : 'servers'}
          onSaved={() => mcp.reload(true)}
          onEnterAgain={(connection) => {
            setDialog(null);
            askFor(connection);
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

/** Reads again, saying so while it does. */
function TryAgain({ onRetry }: { onRetry: () => Promise<void> }) {
  const [pending, setPending] = useState(false);
  return (
    <div>
      <button
        type="button"
        className="item-button"
        disabled={pending}
        onClick={() => {
          setPending(true);
          void onRetry().then(() => setPending(false));
        }}
      >
        {pending ? TRYING_AGAIN : TRY_AGAIN}
      </button>
    </div>
  );
}
