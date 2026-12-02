import { Check, Copy, LoaderCircle, TriangleAlert } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { McpHealthPlace } from '../domain/mcpConnectionMessages';
import {
  ABOUT_TITLE,
  accountUseWords,
  ASKING_SIGN_IN,
  availableName,
  availableSignInFact,
  availableLine,
  CANNOT_TITLE,
  CHECK_FAILED,
  connectionHealthTitle,
  connectionHealthWords,
  connectionLine,
  connectionState,
  ENTER_KEY,
  grantedTo,
  HOW_ONCE_CONNECTED,
  howAgentsUse,
  isRefusedSignIn,
  mayTryAgain,
  MCP_ASK_HINT,
  messagesForMcpAnswer,
  needOf,
  NO_RELAY_FOR_CHECK,
  NO_TOOLS,
  noFactoryWords,
  NOT_CONNECTED_TITLE,
  otherSiteWarning,
  pluginSaysWords,
  REFUSED_JUST_NOW,
  REMOVE_FAILED,
  removeQuestion,
  SHARED_TITLE,
  sharedWords,
  SIGN_IN_FAILED,
  signInActionLabel,
  signInFact,
  signInResultTitle,
  signInResultWords,
  signInStartWords,
  TOOLS_AFTER_CONNECT,
  TOOLS_AFTER_SIGN_IN,
  TOOLS_CHANGED,
  TOOLS_NOT_READ,
  TOOLS_TITLE,
  toolsReadAt,
  toolsReadWords,
  TRANSPORT_WORDS,
  TRUST_TITLE,
  trustServerWords,
  WHO_TITLE,
} from '../domain/mcpConnectionMessages';
import { mayCheck } from '../domain/mcpConnections';
import type { McpConnection, McpSignInResult, SignInTo } from '../domain/mcpConnections';
import {
  aboutMcp,
  addressOfService,
  brandOfMcp,
  hostOfMcp,
  isConnectable,
} from '../domain/mcpList';
import type { AddedMcp, AvailableMcp, McpAbout } from '../domain/mcpList';
import {
  addressPartsWords,
  agoWords,
  CONNECT,
  needsWords,
  serverNotes,
  serverReach,
  serverWords,
  SIGN_IN_OR_KEY,
  TRY_AGAIN,
} from '../domain/pluginMessages';
import { oneLine } from '../domain/plugins';
import type { McpRow, PluginSummary } from '../domain/plugins';
import { hashOfPlugin } from '../domain/pluginsRoute';
import { copyText } from '../services/clipboard';
import { mcpConnectionsService } from '../services/mcpConnections';
import { goToSignIn } from '../services/mcpSignInAddress';
import { BrandTile } from './BrandTile';
import { DetailDrawer, DrawerSection } from './DetailDrawer';
import type { Fact } from './FactsList';
import { FactsList } from './FactsList';
import { Words } from './McpConnections';
import { AvailableTile } from './McpRows';
import { ToolChips } from './McpTools';
import { NoticeCard } from './NoticeCard';
import { StateDot } from './StateDot';
import { useNow } from './usePoll';
import { useStillOpen } from './useStillOpen';
import './McpDrawer.css';

/** The plugins that name a server, each a link to its page, once. */
function PluginLinks({ rows }: { rows: readonly McpRow[] }) {
  const plugins = new Map(rows.map((row) => [row.installId, row.plugin]));
  return (
    <span className="mcps-links">
      {[...plugins].map(([installId, plugin]) => (
        <a key={installId} className="mcps-link" href={hashOfPlugin(installId)}>
          {oneLine(plugin, 60)}
        </a>
      ))}
    </span>
  );
}

/** How long the check stays after a copy. */
const COPIED_MS = 1600;

/** An address as it is, in mono, which copies itself when its button is pressed. */
function Address({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <span className="mcps-address">
      <code>{text}</code>
      <button
        type="button"
        className="mcps-copy"
        aria-label="Copy the address"
        onClick={() => {
          void copyText(text).then((done) => {
            setCopied(done);
            clearTimeout(timer.current);
            if (done) timer.current = setTimeout(() => setCopied(false), COPIED_MS);
          });
        }}
      >
        {copied ? (
          <Check key="check" className="mcps-copied" size={13} aria-hidden="true" />
        ) : (
          <Copy key="copy" size={13} aria-hidden="true" />
        )}
      </button>
      <span className="sr-only" role="status">
        {copied ? 'Copied' : ''}
      </span>
    </span>
  );
}

/** Why something pressed came to nothing. */
type Failure = { title: string; words: string };

function FailureCard({ failure: { title, words } }: { failure: Failure }) {
  return (
    <NoticeCard tone="bad" title={title} role="alert">
      <p>
        <Words text={words} />
      </p>
    </NoticeCard>
  );
}

/** What stands where the tools will be, until they are known. */
function NoTools({ children }: { children: ReactNode }) {
  return <p className="mcps-empty">{children}</p>;
}

/** What a server is: in Consola's words, or in a plugin's, said to be its and quoted. */
function About({ about, children }: { about: McpAbout; children?: ReactNode }) {
  return (
    <DrawerSection title={ABOUT_TITLE}>
      <p className="mcps-about">
        {about.by === 'consola' ? (
          <>
            {about.text}
            {children}
          </>
        ) : (
          <>
            <span className="mcps-says">{pluginSaysWords(about.plugin)}</span> “{about.text}”
          </>
        )}
      </p>
    </DrawerSection>
  );
}

/**
 * A server that is not added, in the drawer: what it is, what to weigh before connecting it, and
 * the facts its plugin or the list of services says. Owners and admins connect it from here.
 */
export function AvailableDrawer({
  mcp,
  plugins,
  canManage,
  onConnect,
  onClose,
}: {
  mcp: AvailableMcp;
  plugins: readonly PluginSummary[];
  canManage: boolean;
  onConnect: () => void;
  onClose: () => void;
}) {
  const open = isConnectable(mcp);
  const row = mcp.kind === 'plugin' ? mcp.row : null;
  const { service } = mcp;
  const why = mcp.kind === 'plugin' ? serverWords(mcp.state) : null;
  const url = mcp.kind === 'service' ? addressOfService(mcp.service) : mcp.row.url;
  const about = aboutMcp(service, mcp.kind === 'plugin' ? mcp.rows : [], plugins);
  const notes =
    row === null || !open
      ? []
      : [addressPartsWords(row.url), ...serverNotes(row)].filter(
          (note): note is string => note !== null && note !== SIGN_IN_OR_KEY,
        );
  const reach = mcp.kind === 'service' ? mcp.service.url : serverReach(mcp.row);
  const needs = row === null ? null : needsWords(row.needs);

  const facts: Fact[] = [];
  if (mcp.kind === 'plugin') {
    facts.push({
      label: mcp.rows.length > 1 ? 'From plugins' : 'From plugin',
      value: <PluginLinks rows={mcp.rows} />,
    });
  }
  facts.push({
    label: 'Transport',
    value: row === null ? TRANSPORT_WORDS.http : TRANSPORT_WORDS[row.transport],
  });
  if (open) facts.push({ label: 'Sign-in', value: availableSignInFact(mcp) });
  if (reach !== null) {
    facts.push({
      label: row?.transport === 'stdio' ? 'Command' : 'Address',
      value: <Address text={reach} />,
      wide: true,
    });
  }

  return (
    <DetailDrawer
      tile={<AvailableTile mcp={mcp} size={44} />}
      title={availableName(mcp)}
      line={hostOfMcp(url) ?? availableLine(mcp)}
      state={
        open ? (
          <StateDot tone="quiet">Not added</StateDot>
        ) : (
          <StateDot tone="quiet">{CANNOT_TITLE}</StateDot>
        )
      }
      actions={
        open && canManage ? (
          <button type="button" className="item-button primary" onClick={onConnect}>
            {CONNECT}
          </button>
        ) : undefined
      }
      onClose={onClose}
    >
      <Columns facts={facts}>
        {about !== null && <About about={about}>{service !== null && ` ${service.line}`}</About>}
        {why !== null && (
          <NoticeCard tone="plain" title={CANNOT_TITLE}>
            <p>{why}</p>
            {needs !== null && <p>{needs}.</p>}
          </NoticeCard>
        )}
        {open && !canManage && (
          <NoticeCard tone="plain" title={NOT_CONNECTED_TITLE}>
            <p>{MCP_ASK_HINT}</p>
          </NoticeCard>
        )}
        {open && (
          <>
            <DrawerSection title={TOOLS_TITLE}>
              <NoTools>{TOOLS_AFTER_CONNECT}</NoTools>
            </DrawerSection>
            {canManage && (
              <NoticeCard tone="caution" title={TRUST_TITLE}>
                <p>{trustServerWords(hostOfMcp(url))}</p>
                {notes.map((note) => (
                  <p key={note}>
                    <Words text={note} />
                  </p>
                ))}
              </NoticeCard>
            )}
            <p className="mcps-note">{HOW_ONCE_CONNECTED}</p>
          </>
        )}
      </Columns>
    </DetailDrawer>
  );
}

/** What is said at the left, and the facts at the right, or under it where it is narrow. */
function Columns({ facts, children }: { facts: readonly Fact[]; children: ReactNode }) {
  return (
    <div className="mcps-columns">
      <div className="mcps-main">{children}</div>
      <div className="mcps-side">
        <FactsList facts={facts} />
      </div>
    </div>
  );
}

/**
 * A question asked in place, with its safe answer first. Escape answers it (`onNo`) and goes no
 * further, so the drawer stays open.
 */
function Ask({
  legend,
  tone,
  busy,
  onNo,
  children,
}: {
  legend: string;
  tone: 'caution' | 'bad';
  busy: boolean;
  onNo: () => void;
  children: ReactNode;
}) {
  return (
    <fieldset
      className="mcps-ask"
      data-tone={tone}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onNo();
      }}
    >
      <legend className="sr-only">{legend}</legend>
      {children}
    </fieldset>
  );
}

/**
 * A connection, in the drawer: how it stands and what to do about it, its tools, who may use it and
 * its facts. Owners and admins check it, edit it, sign it in and remove it, which asks first, in
 * place; a sign-in asks first too, saying whose account which server will use.
 */
export function ConnectionDrawer({
  workspaceId,
  mcp: { connection, rows, service },
  plugins,
  canManage,
  relayConfigured,
  askToSignIn: startsAsking,
  onAskedToSignIn,
  signedIn,
  onDismissSignedIn,
  nameOf,
  personOf,
  onEdit,
  onShow,
  onChanged,
  onRemoved,
  onClose,
}: {
  workspaceId: string;
  mcp: AddedMcp;
  plugins: readonly PluginSummary[];
  canManage: boolean;
  relayConfigured: boolean;
  /** It opens on its sign-in's question, which its row's button asked for. */
  askToSignIn: boolean;
  onAskedToSignIn: () => void;
  /** How the person's own sign-in ended, said at the top; null for none (`signInResultFor`). */
  signedIn: McpSignInResult | 'unknown' | null;
  onDismissSignedIn: () => void;
  nameOf: (factoryId: string) => string;
  /** A member's name by id: null for one no longer in the workspace, undefined while not read. */
  personOf: (personId: string) => string | null | undefined;
  onEdit: () => void;
  onShow: (connection: McpConnection) => void;
  onChanged: () => Promise<void>;
  onRemoved: () => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const stillOpen = useStillOpen();
  const now = useNow(60_000);
  const { name, url, health, tools } = connection;
  const displayName = oneLine(connection.displayName, 100);
  const noRelay = canManage && !relayConfigured;
  const place: McpHealthPlace = !canManage ? 'member' : noRelay ? 'servers-no-relay' : 'servers';
  const [pending, setPending] = useState<'check' | 'remove' | 'sign-in' | null>(null);
  const [asking, setAsking] = useState(false);
  // Signing in asks first, in place: whose account which server will use, as the server says now
  // (`to`, null while it is asked).
  const [signingIn, setSigningIn] = useState(false);
  const [to, setTo] = useState<SignInTo | null>(null);
  const asked = useRef(0);
  const signsIn = connection.auth === 'oauth';
  const need = needOf(connection);
  const [checked, setChecked] = useState<string | null>(null);
  // Why something pressed came to nothing: a check says it by the tools, anything else at the top.
  const [failure, setFailure] = useState<Failure | null>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const signInButton = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);

  // Asking puts the keyboard on Keep; answering Keep puts it back on Remove. A sign-in's question
  // takes it as it opens, and gives it back to the button that asked.
  useEffect(() => {
    if (asking) keep.current?.focus();
    else if (wasAsking.current) removeButton.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  const wasSigningIn = useRef(false);
  useEffect(() => {
    if (!signingIn && wasSigningIn.current) signInButton.current?.focus();
    wasSigningIn.current = signingIn;
  }, [signingIn]);

  async function check() {
    setPending('check');
    setFailure(null);
    setChecked(null);
    const answer = await mcpConnectionsService.check({ id: workspaceId }, connection.connectionId);
    setPending(null);
    if (answer.kind === 'checked') {
      const { connection: found } = answer;
      setChecked(
        found.health === 'ok' && found.tools !== null
          ? toolsReadWords(found.tools.names)
          : `Checked just now: ${connectionHealthTitle(found)}.`,
      );
      onShow(found);
      return;
    }
    setFailure({ title: CHECK_FAILED, words: messagesForMcpAnswer(answer) });
    if (answer.kind === 'not-found') await onChanged();
  }

  /** Opens the question of signing in, and asks the server where its people sign in now. */
  async function askToSignIn() {
    setChecked(null);
    setFailure(null);
    setTo(null);
    onDismissSignedIn();
    setSigningIn(true);
    const ask = ++asked.current;
    const answer = await mcpConnectionsService.signInOptions({ id: workspaceId }, url);
    if (ask !== asked.current) return;
    if (answer.kind === 'offered') {
      setTo({ url, signInHost: answer.signInHost, sameSite: answer.sameSite });
      return;
    }
    closeSignIn();
    setFailure({ title: SIGN_IN_FAILED, words: signInStartWords(answer) });
  }

  // Asked once from its row, as it opens.
  const startAsking = useEffectEvent(() => {
    onAskedToSignIn();
    if (canManage && signsIn) void askToSignIn();
  });
  useEffect(() => {
    if (startsAsking) startAsking();
  }, [startsAsking]);

  /** Closes the question; an answer still on its way is for no one. */
  function closeSignIn() {
    asked.current++;
    setSigningIn(false);
    setTo(null);
  }

  /**
   * Starts a sign-in as the person, and leaves for the service's page; says why when it cannot. A
   * person who closed the drawer meanwhile is sent nowhere.
   */
  async function signIn(shown: SignInTo) {
    setPending('sign-in');
    setFailure(null);
    const answer = await mcpConnectionsService.startSignIn(
      { id: workspaceId },
      connection.connectionId,
      shown,
    );
    if (!stillOpen()) return;
    if (answer.kind === 'started') {
      if (goToSignIn(answer.url)) return;
      setFailure({ title: SIGN_IN_FAILED, words: signInStartWords({ kind: 'unsafe-address' }) });
    } else {
      setFailure({ title: SIGN_IN_FAILED, words: signInStartWords(answer) });
    }
    setPending(null);
    // What was shown no longer holds: the question goes, and the connection is read again.
    if (answer.kind === 'sign-in-moved' || answer.kind === 'address-changed') closeSignIn();
    if (answer.kind === 'not-found' || answer.kind === 'address-changed') await onChanged();
  }

  async function remove() {
    setPending('remove');
    setFailure(null);
    const answer = await mcpConnectionsService.remove({ id: workspaceId }, connection.connectionId);
    if (answer.kind === 'removed' || answer.kind === 'not-found') {
      // Gone on the server, by this press or another: the drawer closes and the list loads without it.
      // Closed already, it leaves the person where they went.
      await (stillOpen() ? onRemoved() : onChanged());
      return;
    }
    setFailure({ title: REMOVE_FAILED, words: messagesForMcpAnswer(answer) });
    setPending(null);
  }

  // A question open holds the header's actions, as a press under way does: they wait, unpressed.
  const held = pending !== null || asking || signingIn;
  const state = connectionState(connection, canManage);
  const otherSite = to === null ? null : otherSiteWarning(to);
  // Just signed in, and the server refused it: signing in again would end the same.
  const refusedNow = signedIn === 'connected' && isRefusedSignIn(connection);
  const worked = signedIn === 'connected' && !refusedNow;
  const unwell = health !== 'ok' || (signsIn && connection.actsAs === null);
  const granted = grantedTo(connection, nameOf);
  const about = aboutMcp(service, rows, plugins);

  const facts: Fact[] = [];
  if (rows.length > 0) {
    facts.push({
      label: rows.length > 1 ? 'From plugins' : 'From plugin',
      value: <PluginLinks rows={rows} />,
    });
  }
  facts.push(
    { label: 'Name in files', value: <code className="mcps-mono">{name}</code> },
    {
      label: 'Owner',
      value:
        connection.owner.kind === 'workspace'
          ? 'The workspace'
          : nameOf(connection.owner.factoryId),
    },
    { label: 'Transport', value: TRANSPORT_WORDS.http },
    { label: 'Sign-in', value: signInFact(connection, personOf) },
    { label: 'Address', value: <Address text={url} />, wide: true },
  );

  return (
    <DetailDrawer
      tile={<BrandTile brand={brandOfMcp(url)} name={displayName} size={44} />}
      title={displayName}
      line={connectionLine(connection, nameOf)}
      state={<StateDot tone={state.tone}>{refusedNow ? REFUSED_JUST_NOW : state.words}</StateDot>}
      actions={
        canManage ? (
          <>
            {need === 'sign-in' && (
              <button
                ref={signInButton}
                type="button"
                className={refusedNow ? 'item-button' : 'item-button primary'}
                disabled={held}
                onClick={() => void askToSignIn()}
              >
                {signInActionLabel(connection.actsAs)}
              </button>
            )}
            {need === 'key' && (
              <button
                type="button"
                className="item-button primary"
                disabled={held}
                onClick={onEdit}
              >
                {ENTER_KEY}
              </button>
            )}
            <button type="button" className="item-button" disabled={held} onClick={onEdit}>
              Edit
            </button>
            {signsIn && need !== 'sign-in' && (
              <button
                ref={signInButton}
                type="button"
                className="item-button bare"
                disabled={held}
                onClick={() => void askToSignIn()}
              >
                {signInActionLabel(connection.actsAs)}
              </button>
            )}
            <button
              ref={removeButton}
              type="button"
              className="item-button bare danger"
              disabled={held}
              onClick={() => {
                setChecked(null);
                setAsking(true);
              }}
            >
              Remove
            </button>
          </>
        ) : undefined
      }
      onClose={onClose}
    >
      {signingIn && (
        <Ask
          legend={`${signInActionLabel(connection.actsAs)} to ${displayName}?`}
          tone="caution"
          busy={pending !== null}
          onNo={closeSignIn}
        >
          <p role="status">{to === null ? ASKING_SIGN_IN : accountUseWords(to)}</p>
          {otherSite !== null && (
            <p className="mcp-warning">
              <TriangleAlert size={14} aria-hidden="true" />
              {otherSite}
            </p>
          )}
          <div className="mcps-ask-actions">
            <button
              type="button"
              className="item-button"
              disabled={pending !== null}
              onClick={closeSignIn}
              // The question takes the keyboard as it opens, on its safe answer.
              autoFocus
            >
              Not now
            </button>
            <button
              type="button"
              className="item-button primary"
              disabled={pending !== null || to === null}
              onClick={() => {
                if (to !== null) void signIn(to);
              }}
            >
              {pending === 'sign-in' && (
                <LoaderCircle className="mcps-spin" size={14} aria-hidden="true" />
              )}
              {pending === 'sign-in' ? 'Opening the sign-in…' : 'Continue to sign in'}
            </button>
          </div>
        </Ask>
      )}
      {asking && (
        <Ask
          legend={`Remove ${displayName}?`}
          tone="bad"
          busy={pending !== null}
          onNo={() => setAsking(false)}
        >
          <p>
            <Words text={removeQuestion(connection)} />
          </p>
          <div className="mcps-ask-actions">
            <button
              ref={keep}
              type="button"
              className="item-button"
              disabled={pending !== null}
              onClick={() => setAsking(false)}
            >
              Keep
            </button>
            <button
              type="button"
              className="item-button danger"
              disabled={pending !== null}
              onClick={() => void remove()}
            >
              {pending === 'remove' && (
                <LoaderCircle className="mcps-spin" size={14} aria-hidden="true" />
              )}
              {pending === 'remove' ? 'Removing…' : `Remove ${displayName}`}
            </button>
          </div>
        </Ask>
      )}
      {failure !== null && failure.title !== CHECK_FAILED && <FailureCard failure={failure} />}
      {signedIn !== null && (
        <NoticeCard
          tone={worked ? 'plain' : 'caution'}
          title={signInResultTitle(signedIn, connection)}
          role={worked ? 'status' : 'alert'}
        >
          <p>{signInResultWords(signedIn, connection)}</p>
          {mayTryAgain(signedIn) && canManage && signsIn && (
            <div className="mcps-ask-actions">
              <button
                type="button"
                className="item-button"
                disabled={held}
                onClick={() => void askToSignIn()}
              >
                {TRY_AGAIN}
              </button>
            </div>
          )}
        </NoticeCard>
      )}
      {unwell && signedIn === null && !signingIn && (
        <NoticeCard
          role="status"
          tone={state.tone === 'bad' ? 'bad' : state.tone === 'waits' ? 'caution' : 'plain'}
          title={connectionHealthTitle(connection)}
        >
          <p>{connectionHealthWords(connection, place)}</p>
        </NoticeCard>
      )}

      <Columns facts={facts}>
        {about !== null && <About about={about} />}
        <DrawerSection
          title={TOOLS_TITLE}
          count={tools === null ? undefined : tools.names.length}
          note={
            <>
              {tools === null
                ? signsIn && connection.actsAs === null
                  ? TOOLS_AFTER_SIGN_IN
                  : TOOLS_NOT_READ
                : toolsReadAt(agoWords(tools.checkedAt, new Date(now)))}
              {canManage && mayCheck(connection) && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="mcp-link"
                    disabled={held || noRelay}
                    aria-describedby={noRelay ? `${id}-no-relay` : undefined}
                    aria-label={`Check ${displayName}`}
                    onClick={() => void check()}
                  >
                    {pending === 'check' ? 'Checking…' : 'Check'}
                  </button>
                </>
              )}
            </>
          }
        >
          {checked !== null && (
            <p className="mcps-about" role="status">
              {checked}
            </p>
          )}
          {failure?.title === CHECK_FAILED && <FailureCard failure={failure} />}
          {tools?.changed && (
            <p className="mcp-warning">
              <TriangleAlert size={14} aria-hidden="true" />
              {TOOLS_CHANGED}
            </p>
          )}
          {tools !== null &&
            (tools.names.length > 0 ? (
              <ToolChips names={tools.names} />
            ) : (
              <NoTools>{NO_TOOLS}</NoTools>
            ))}
          {noRelay && mayCheck(connection) && (
            <p id={`${id}-no-relay`} className="mcps-note">
              {NO_RELAY_FOR_CHECK}
            </p>
          )}
        </DrawerSection>
        <DrawerSection title={WHO_TITLE}>
          {granted.length === 0 ? (
            <p className="mcps-about">{noFactoryWords(canManage)}</p>
          ) : (
            <ul className="mcps-granted">
              {granted.map(({ factoryId, name: factory, access }) => (
                <li key={factoryId}>
                  <span>{factory}</span>
                  <span className="mcps-access">{access}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mcps-note">
            <Words text={howAgentsUse(name)} />
          </p>
        </DrawerSection>
        <NoticeCard tone="plain" title={SHARED_TITLE}>
          <p>{sharedWords(connection.auth)}</p>
        </NoticeCard>
      </Columns>
    </DetailDrawer>
  );
}
