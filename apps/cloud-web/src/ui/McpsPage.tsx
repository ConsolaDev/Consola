import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  ADDED_TITLE,
  factoryNamer,
  mcpsIntro,
  signInResultWords,
} from '../domain/mcpConnectionMessages';
import type { McpSignInResult } from '../domain/mcpConnections';
import { takeMcpSignInResult } from '../services/mcpSignInAddress';
import { mcpDialogKey } from '../domain/mcpConnections';
import { mcpStartOf } from '../domain/pluginMessages';
import { ConnectionsLoading } from './ConnectionParts';
// The page is drawn with the connection pages' lists, and Settings' buttons and chips.
import './ConnectionsPage.css';
import './SettingsDialog.css';
import { McpConnectionDialog } from './McpConnectionDialog';
import type { McpDialogMode } from './McpConnectionDialog';
import { McpAvailable, McpConnected, useMcpConnections } from './McpConnections';
import { McpFromPlugins } from './McpFromPlugins';
import type { SectionProps } from './sections';
import { usePlugins } from './usePlugins';

/**
 * Customize › MCPs (`#/mcps`, CON-228, CON-266): the remote MCP servers the
 * workspace connects by address, with an API key or a sign-in, for itself or for one factory, and
 * grants to the factories that may use them. Each connection is a row in Added, with how it stands
 * (`McpConnected`), and the MCP
 * server row with Add sits in Available whatever is connected (`McpAvailable`). The servers the
 * installed plugins name follow (`McpFromPlugins`, CON-268), whose Connect opens the same dialog
 * with what the plugin says filled in. Every member sees the page; only owners and admins add, check, edit, grant and remove, as the server says
 * (`canManage`). The dialog (`McpConnectionDialog`) sits at the page's root, so it stays open
 * while the list behind it is read again.
 */
export function McpsPage({ workspace }: SectionProps) {
  const mcp = useMcpConnections(workspace.id);
  const plugins = usePlugins(workspace.id);
  const [dialog, setDialog] = useState<McpDialogMode | null>(null);
  // How a sign-in the API sent the person back from ended, said once (`?mcp=`, cleared as read).
  const [signedIn, setSignedIn] = useState<McpSignInResult | 'unknown' | null>(null);
  useEffect(() => setSignedIn(takeMcpSignInResult()), []);
  const connectedHeading = useRef<HTMLHeadingElement>(null);
  const availableHeading = useRef<HTMLHeadingElement>(null);

  const listed = mcp.state?.answer.kind === 'loaded' ? mcp.state.answer.connections : null;
  const connected = listed !== null && listed.connections.length > 0;
  const factories = mcp.state?.factories ?? null;

  // A removed connection leaves with the button that had the keyboard, and the dialog closing on
  // an Edit whose row went meanwhile (removed in another tab) has nothing to hand it back to: the
  // keyboard goes to the heading of the group that holds the rows now, rather than to the page's
  // body. Otherwise the dialog, closing, has handed it back to what opened it already.
  const count = listed?.connections.length ?? null;
  const lastCount = useRef(count);
  const giveFocus = useEffectEvent(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (lost) (connected ? connectedHeading : availableHeading).current?.focus();
  });
  useEffect(() => {
    const before = lastCount.current;
    lastCount.current = count;
    if (count !== null && before !== null && count < before) giveFocus();
  }, [count]);
  const dialogOpen = dialog !== null;
  const wasDialogOpen = useRef(false);
  useEffect(() => {
    if (wasDialogOpen.current && !dialogOpen) giveFocus();
    wasDialogOpen.current = dialogOpen;
  }, [dialogOpen]);

  return (
    <div className="connections mcp-page">
      <header className="mcp-page-head">
        <h1 className="mcp-page-title">MCPs</h1>
        <p className="mcp-page-intro">{mcpsIntro(workspace.name)}</p>
      </header>

      {signedIn !== null && (
        <p
          className={signedIn === 'connected' ? 'connections-hint mcp-note' : 'connections-error'}
          role={signedIn === 'connected' ? 'status' : 'alert'}
        >
          {signInResultWords(signedIn)}{' '}
          <button type="button" className="mcp-link" onClick={() => setSignedIn(null)}>
            Dismiss
          </button>
        </p>
      )}

      {mcp.state === null ? (
        <ConnectionsLoading label="Loading the MCPs…" rows={1} />
      ) : (
        <>
          {listed !== null && connected && (
            <div className="connections-group">
              <h2 ref={connectedHeading} tabIndex={-1} className="connections-group-label">
                {ADDED_TITLE}
              </h2>
              <McpConnected
                workspaceId={workspace.id}
                connections={listed}
                stale={mcp.state.stale}
                nameOf={factoryNamer(factories)}
                personOf={(personId) =>
                  mcp.people === null ? undefined : (mcp.people.get(personId) ?? null)
                }
                onEdit={(connection) => setDialog({ kind: 'edit', connection })}
                onShow={mcp.show}
                onChanged={() => mcp.reload(true)}
              />
            </div>
          )}
          <div className="connections-group">
            <h2 ref={availableHeading} tabIndex={-1} className="connections-group-label">
              Available
            </h2>
            <McpAvailable
              load={mcp.state}
              onAdd={() => setDialog({ kind: 'add' })}
              onRetry={() => mcp.reload()}
              onQuietRetry={() => mcp.reload(true)}
            />
          </div>
          <McpFromPlugins
            plugins={plugins}
            connections={listed?.connections ?? null}
            canManage={listed?.canManage === true}
            onConnect={(row) => setDialog({ kind: 'add', start: mcpStartOf(row) })}
          />
        </>
      )}

      {dialog !== null && (
        <McpConnectionDialog
          key={mcpDialogKey(dialog)}
          workspace={{ id: workspace.id }}
          mode={dialog}
          factories={factories}
          relayConfigured={listed?.relayConfigured}
          place={listed?.relayConfigured === false ? 'servers-no-relay' : 'servers'}
          onSaved={() => mcp.reload(true)}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
