import { ArrowUpRight, Building2, LoaderCircle, Plus, TriangleAlert, User } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  connectAccountLabel,
  connectedAtLong,
  connectedSentence,
  DISCONNECT_QUESTION,
  GITHUB_ASK_HINT,
  GITHUB_CHOICE_HINT,
  GITHUB_CHOICE_LABEL,
  GITHUB_CONNECT_HINT,
  GITHUB_HELD_ELSEWHERE_HINT,
  GITHUB_HELD_ELSEWHERE_LABEL,
  GITHUB_NOT_CONFIGURED,
  GITHUB_PURPOSE,
  HELD_ELSEWHERE,
  INSTALL_ELSEWHERE,
  INSTALLATION_GONE,
  messageForChoiceFailure,
  messageForConnectFailure,
  messageForDisconnectFailure,
  messageForGitHubResult,
  NO_REPOSITORIES,
  REPOSITORIES_UNAVAILABLE,
  repositoryCount,
  unreadWords,
  workflowsNote,
} from '../domain/connectionMessages';
import {
  accountKind,
  avatarUrl,
  isSuccess,
  justConnectedId,
  resultOfChoice,
  splitCandidates,
} from '../domain/connections';
import type {
  ChoiceState,
  Connections,
  ConnectionsState,
  GitHubAccount,
  GitHubCandidate,
  GitHubConnection,
  GitHubResult,
} from '../domain/connections';
import { gitHubStatus } from '../domain/connectionsCatalogue';
import {
  connectChosenGitHub,
  disconnectGitHub,
  loadGitHubChoice,
  startGitHubConnect,
} from '../services/api';
import { goToGitHub, takeGitHubReturn } from '../services/gitHubRedirect';
import {
  ConnectionsLoading,
  NoteCard,
  Notice,
  ReadFailed,
  rise,
  ServiceHead,
  ServiceTile,
} from './ConnectionParts';

/** How long a disconnected account takes to fade from its list before the list loads again. */
const LEAVE_MS = 180;

/**
 * GitHub's page on Connections (`#/settings/connections/github`): its head, then the accounts the
 * workspace holds (each with Choose repositories and Disconnect, which asks first, in place) and
 * Connect another account, or, before any is connected, how to connect it and Connect. Every
 * member sees what is connected; only owners and admins see Connect and Disconnect, as the server
 * says (`canManage`), and the server refuses anyone else whatever the page shows.
 *
 * How the last Connect ended (`?github=`) is taken from the address once, as the page mounts
 * (Connections passes a person sent back to its overview on to here), and the account it added is
 * marked; a Connect that waits on the person's choice of account (`?github=choose&choice=`, or
 * `taken_elsewhere` when another workspace holds every one) shows the accounts instead.
 *
 * `state` is Connections' read of GitHub, which it reads again as the page comes back into view,
 * and `onChanged` reads it again after a change.
 */
export function GitHubConnectionPage({
  workspaceId,
  state,
  onChanged,
  titleRef,
}: {
  workspaceId: string;
  state: ConnectionsState | null;
  onChanged: () => Promise<void>;
  titleRef: RefObject<HTMLHeadingElement | null>;
}) {
  const [arrival] = useState(() => ({ returned: takeGitHubReturn(), at: Date.now() }));
  const [notice, setNotice] = useState<{ result: GitHubResult | 'unknown'; at: number } | null>(
    () =>
      arrival.returned?.kind === 'ended'
        ? { result: arrival.returned.result, at: arrival.at }
        : null,
  );
  const [choice, setChoice] = useState<string | null>(() =>
    arrival.returned?.kind === 'choose' ? arrival.returned.choice : null,
  );
  const accountsHeading = useRef<HTMLHeadingElement>(null);

  // A notice or a choice that goes takes the button that had the keyboard with it, so the
  // keyboard lands on the page's heading.
  const toTitle = () => titleRef.current?.focus();

  const connections = state?.kind === 'loaded' ? state.connections : null;

  // A disconnected account leaves with the button that had the keyboard: the keyboard goes to the
  // accounts' heading, or to the page's when none is left, rather than falling out of Settings.
  const count = connections?.github.installations.length ?? null;
  const lastCount = useRef(count);
  const giveFocus = useEffectEvent((left: number) => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (lost) (left > 0 ? accountsHeading : titleRef).current?.focus();
  });
  useEffect(() => {
    const before = lastCount.current;
    lastCount.current = count;
    if (count !== null && before !== null && count < before) giveFocus(count);
  }, [count]);

  return (
    <div className="settings-section connections">
      <ServiceHead
        page="github"
        service="github"
        name="GitHub"
        purpose={GITHUB_PURPOSE}
        status={gitHubStatus(state)}
        titleRef={titleRef}
      />

      {notice !== null && (
        <Notice
          good={isSuccess(notice.result)}
          message={messageForGitHubResult(notice.result)}
          onDismiss={() => {
            setNotice(null);
            toTitle();
          }}
        />
      )}

      {choice !== null && (
        <GitHubChoice
          workspaceId={workspaceId}
          choice={choice}
          onConnected={(result) => {
            setChoice(null);
            setNotice({ result, at: Date.now() });
            toTitle();
            void onChanged();
          }}
          onDismiss={() => {
            setChoice(null);
            toTitle();
          }}
        />
      )}

      {state === null ? (
        <ConnectionsLoading label="Loading GitHub…" rows={1} />
      ) : state.kind !== 'loaded' ? (
        <ReadFailed message={unreadWords('github', state.kind)} onRetry={onChanged} />
      ) : (
        <GitHubAccounts
          workspaceId={workspaceId}
          connections={state.connections}
          justConnected={
            notice?.result === 'connected'
              ? justConnectedId(state.connections.github.installations, notice.at)
              : null
          }
          headingRef={accountsHeading}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}

/**
 * The accounts the person who signed in to GitHub may connect: those they own with the app
 * installed already, which no workspace holds, with those another workspace holds marked and
 * not offered. Drawn as the accounts are (GitHub, then each account under it, with Connect
 * <account>), with Install on another account last. The API reads them from the signed choice,
 * and checks everything again when one is chosen; how that ends is the page's notice, and the
 * choice goes.
 */
function GitHubChoice({
  workspaceId,
  choice,
  onConnected,
  onDismiss,
}: {
  workspaceId: string;
  choice: string;
  onConnected: (result: GitHubResult) => void;
  onDismiss: () => void;
}) {
  const [state, setState] = useState<ChoiceState | null>(null);
  // The account being connected, or the install page being opened.
  const [pending, setPending] = useState<number | 'install' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void loadGitHubChoice({ id: workspaceId }, choice).then((answer) => {
      if (current) setState(answer);
    });
    return () => {
      current = false;
    };
  }, [workspaceId, choice]);

  async function connect(candidate: GitHubCandidate) {
    setPending(candidate.id);
    setFailure(null);
    const answer = await connectChosenGitHub(
      { id: workspaceId },
      { choice, installationId: candidate.id },
    );
    if (answer.kind === 'connected' || answer.kind === 'already-connected') {
      onConnected(resultOfChoice(answer));
      return;
    }
    setFailure(messageForChoiceFailure(answer));
    setPending(null);
  }

  async function installElsewhere() {
    setPending('install');
    setFailure(null);
    const answer = await startGitHubConnect({ id: workspaceId });
    if (answer.kind === 'started') {
      // The page is left for GitHub's install page, which sends the person back here.
      goToGitHub(answer.installUrl);
      return;
    }
    setFailure(
      answer.kind === 'signed-out'
        ? messageForChoiceFailure(answer)
        : messageForConnectFailure(answer),
    );
    setPending(null);
  }

  if (state === null) return <ConnectionsLoading label="Loading your GitHub accounts…" />;
  if (state.kind !== 'loaded') {
    return <Notice good={false} message={messageForChoiceFailure(state)} onDismiss={onDismiss} />;
  }

  const { candidates } = state;
  const { available, heldElsewhere } = splitCandidates(candidates);
  // With none to connect, every account is another workspace's: the group says so instead.
  const allHeld = available.length === 0;
  return (
    <div className="connections-group">
      <div className="connections-group-head">
        <h3 className="connections-group-label">
          {allHeld ? GITHUB_HELD_ELSEWHERE_LABEL : GITHUB_CHOICE_LABEL}
        </h3>
        <button
          type="button"
          className="connections-ghost"
          disabled={pending !== null}
          onClick={onDismiss}
        >
          Not now
        </button>
      </div>
      <ul className="connections-list">
        <li className="connections-service connections-rise">
          <ServiceTile service="github" />
          <div className="connections-text">
            <span className="connections-name">GitHub</span>
            <span className="connections-description">
              {allHeld ? GITHUB_HELD_ELSEWHERE_HINT : GITHUB_CHOICE_HINT}
            </span>
          </div>
        </li>
        {[...available, ...heldElsewhere].map((candidate, index) => (
          <li
            key={candidate.id}
            className="connections-account connections-rise"
            style={rise(index + 1)}
          >
            <AccountAvatar account={candidate.account} gone={false} />
            <div className="connections-text">
              <span className="connections-account-name">
                <span className="connections-name">{candidate.account.login}</span>
              </span>
              <span className="connections-meta">{accountKind(candidate.account)}</span>
            </div>
            <div className="connections-actions">
              {candidate.heldElsewhere ? (
                // Which workspace holds it is never said: only that one does.
                <span className="settings-chip">{HELD_ELSEWHERE}</span>
              ) : (
                <button
                  type="button"
                  className="settings-button accent"
                  disabled={pending !== null}
                  onClick={() => void connect(candidate)}
                >
                  {pending === candidate.id && (
                    <LoaderCircle className="connections-spin" size={16} aria-hidden="true" />
                  )}
                  {pending === candidate.id
                    ? 'Connecting…'
                    : connectAccountLabel(candidate.account.login)}
                </button>
              )}
            </div>
          </li>
        ))}
        <li className="connections-rise" style={rise(candidates.length + 1)}>
          <button
            type="button"
            className="connections-add"
            disabled={pending !== null}
            onClick={() => void installElsewhere()}
          >
            <span className="connections-add-icon" aria-hidden="true">
              {pending === 'install' ? (
                <LoaderCircle className="connections-spin" size={16} />
              ) : (
                <Plus size={16} />
              )}
            </span>
            {pending === 'install' ? 'Opening GitHub…' : INSTALL_ELSEWHERE}
          </button>
        </li>
      </ul>
      {failure && (
        <p className="connections-error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}

/**
 * What the workspace holds of GitHub: its accounts, under their heading, with Connect another
 * account for those who may; or, before any is connected, how to connect it, with Connect for
 * those who may and who to ask for anyone else.
 */
function GitHubAccounts({
  workspaceId,
  connections,
  justConnected,
  headingRef,
  onChanged,
}: {
  workspaceId: string;
  connections: Connections;
  justConnected: number | null;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onChanged: () => Promise<void>;
}) {
  const { canManage, github } = connections;
  const { installations } = github;
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const mayConnect = github.configured && canManage;

  async function connect() {
    setPending(true);
    setFailure(null);
    const answer = await startGitHubConnect({ id: workspaceId });
    if (answer.kind === 'started') {
      // The page is left for GitHub, which sends the person back here.
      goToGitHub(answer.url);
      return;
    }
    if (answer.kind === 'signed-out') await onChanged();
    else setFailure(messageForConnectFailure(answer));
    setPending(false);
  }

  const failed = failure && (
    <p className="connections-error" role="alert">
      {failure}
    </p>
  );

  if (installations.length === 0) {
    const hint = !github.configured
      ? GITHUB_NOT_CONFIGURED
      : canManage
        ? GITHUB_CONNECT_HINT
        : GITHUB_ASK_HINT;
    return (
      <div className="connections-group">
        <NoteCard
          text={hint}
          aside={
            mayConnect && (
              <button
                type="button"
                className="settings-button accent connections-connect"
                disabled={pending}
                onClick={() => void connect()}
              >
                {pending ? (
                  <>
                    <LoaderCircle className="connections-spin" size={16} aria-hidden="true" />
                    Opening GitHub…
                  </>
                ) : (
                  'Connect'
                )}
              </button>
            )
          }
        />
        {failed}
      </div>
    );
  }

  return (
    <div className="connections-group">
      <h3 ref={headingRef} tabIndex={-1} className="connections-group-label">
        Accounts
      </h3>
      <ul className="connections-list">
        {installations.map((installation, index) => (
          <Installation
            key={installation.id}
            workspaceId={workspaceId}
            installation={installation}
            index={index}
            isNew={installation.id === justConnected}
            canManage={canManage}
            onChanged={onChanged}
          />
        ))}
        {mayConnect && (
          <li className="connections-rise" style={rise(installations.length)}>
            <button
              type="button"
              className="connections-add flush"
              disabled={pending}
              onClick={() => void connect()}
            >
              <span className="connections-add-icon" aria-hidden="true">
                {pending ? (
                  <LoaderCircle className="connections-spin" size={16} />
                ) : (
                  <Plus size={16} />
                )}
              </span>
              {pending ? 'Opening GitHub…' : 'Connect another account'}
            </button>
          </li>
        )}
      </ul>
      {failed}
    </div>
  );
}

/** One installation the workspace holds: its account, how many repositories, and Disconnect. */
function Installation({
  workspaceId,
  installation,
  index,
  isNew,
  canManage,
  onChanged,
}: {
  workspaceId: string;
  installation: GitHubConnection;
  index: number;
  isNew: boolean;
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const { account, repositories } = installation;
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const ask = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);

  // Asking puts the keyboard on Keep; answering Keep puts it back on Disconnect.
  useEffect(() => {
    if (asking) keep.current?.focus();
    else if (wasAsking.current) ask.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  async function disconnect() {
    setPending(true);
    setFailure(null);
    const answer = await disconnectGitHub({ id: workspaceId }, installation.id);
    if (answer.kind === 'not-allowed' || answer.kind === 'unavailable') {
      setFailure(messageForDisconnectFailure(answer));
      setPending(false);
      return;
    }
    if (answer.kind !== 'signed-out') {
      // Gone on the server already: the row fades out before the list loads without it.
      setLeaving(true);
      await new Promise((resolve) => setTimeout(resolve, LEAVE_MS));
    }
    // Disconnected, already gone, or signed out: what the page shows has changed either way.
    await onChanged();
  }

  const listed = repositories.kind === 'listed' ? repositories.repositories : null;
  const meta = [
    accountKind(account),
    listed ? repositoryCount(listed.length) : null,
    connectedSentence(installation.connectedAt, new Date()),
  ]
    .filter((part) => part !== null)
    .join(' · ');

  // The repositories themselves are GitHub's to list ("Choose repositories"): the card counts
  // them, and says something only when there is no list to count.
  const note =
    repositories.kind === 'gone' ? (
      <p className="connections-warning">
        <TriangleAlert size={14} aria-hidden="true" />
        {INSTALLATION_GONE}
      </p>
    ) : repositories.kind === 'unavailable' ? (
      <p className="connections-meta">{REPOSITORIES_UNAVAILABLE}</p>
    ) : listed?.length === 0 ? (
      <p className="connections-meta">{NO_REPOSITORIES}</p>
    ) : null;
  const workflows = workflowsNote(installation);

  return (
    <li
      className="connections-account connections-account-row connections-rise"
      style={rise(index)}
      data-new={isNew || undefined}
      data-asking={asking || undefined}
      data-leaving={leaving || undefined}
    >
      <AccountAvatar account={account} gone={repositories.kind === 'gone'} />
      <div className="connections-text">
        <span className="connections-account-name">
          <span className="connections-name">{account.login}</span>
          {isNew && <span className="settings-chip new">Just connected</span>}
        </span>
        <span className="connections-meta" title={connectedAtLong(installation.connectedAt) ?? ''}>
          {meta}
        </span>
      </div>
      <div className="connections-actions">
        <a
          className="connections-ghost"
          href={installation.settingsUrl}
          target="_blank"
          rel="noreferrer"
        >
          Choose repositories
          <ArrowUpRight className="connections-arrow" size={14} aria-hidden="true" />
        </a>
        {canManage && !asking && (
          <button
            ref={ask}
            type="button"
            className="connections-ghost danger"
            aria-label={`Disconnect ${account.login}`}
            onClick={() => setAsking(true)}
          >
            Disconnect
          </button>
        )}
      </div>

      {(note || workflows || asking || failure) && (
        <div className="connections-account-body">
          {note}
          {workflows && <p className="connections-meta">{workflows}</p>}

          {asking && (
            // Escape here answers Keep, rather than closing Settings.
            <fieldset
              className="connections-confirm"
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                if (!pending) setAsking(false);
              }}
            >
              <legend className="connections-sr">Disconnect {account.login}?</legend>
              <p>{DISCONNECT_QUESTION}</p>
              <div className="connections-confirm-actions">
                <button
                  ref={keep}
                  type="button"
                  className="settings-button"
                  disabled={pending}
                  onClick={() => setAsking(false)}
                >
                  Keep
                </button>
                <button
                  type="button"
                  className="settings-button danger"
                  // Busy, it keeps the keyboard: `disabled` would drop it to the page's body for
                  // as long as GitHub takes, and leave it there when the disconnect fails.
                  aria-disabled={pending || undefined}
                  onClick={() => {
                    if (!pending) void disconnect();
                  }}
                >
                  {pending && (
                    <LoaderCircle className="connections-spin" size={16} aria-hidden="true" />
                  )}
                  {pending ? 'Disconnecting…' : `Disconnect ${account.login}`}
                </button>
              </div>
            </fieldset>
          )}
          {failure && (
            <p className="connections-error" role="alert">
              {failure}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The account's picture from GitHub, square-cornered for an organization and round for a person,
 * as GitHub draws them. Its icon sits under it while it loads, and stays if it never does.
 */
function AccountAvatar({ account, gone }: { account: GitHubAccount; gone: boolean }) {
  const [shown, setShown] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const organization = account.type === 'Organization';
  const Icon = organization ? Building2 : User;
  return (
    <span
      className={organization ? 'connections-avatar organization' : 'connections-avatar'}
      data-gone={gone || undefined}
    >
      <Icon size={16} aria-hidden="true" />
      {shown !== 'failed' && (
        <img
          src={avatarUrl(account, 64)}
          alt=""
          width={28}
          height={28}
          loading="lazy"
          data-loaded={shown === 'loaded' || undefined}
          onLoad={() => setShown('loaded')}
          onError={() => setShown('failed')}
        />
      )}
    </span>
  );
}
