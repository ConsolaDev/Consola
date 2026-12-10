import { Building2, LoaderCircle, Plus, User } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  connectAccountLabel,
  GITHUB_CHOICE_HINT,
  GITHUB_CHOICE_LABEL,
  GITHUB_HELD_ELSEWHERE_HINT,
  GITHUB_HELD_ELSEWHERE_LABEL,
  HELD_ELSEWHERE,
  INSTALL_ELSEWHERE,
  messageForChoiceFailure,
  messageForConnectFailure,
} from '../domain/connectionMessages';
import { accountKind, avatarUrl, resultOfChoice, splitCandidates } from '../domain/connections';
import type {
  ChoiceState,
  GitHubAccount,
  GitHubCandidate,
  GitHubResult,
} from '../domain/connections';
import { connectChosenGitHub, loadGitHubChoice, startGitHubConnect } from '../services/api';
import { goToGitHub } from '../services/gitHubRedirect';
import { clearGitHubReturnIntent } from '../services/onboardingStore';
import { ConnectionsLoading, Notice, rise, ServiceTile } from './ConnectionParts';
import './ConnectionsPage.css';
import './SettingsDialog.css';

/**
 * Inline GitHub account chooser shared by Settings › Connections › GitHub, full-canvas
 * `CloudOnboarding`, the `+ New factory` dialog, Overview's Setup Hub, and a factory's New
 * session page.
 *
 * Lists the GitHub accounts the person owns that already have Consola's GitHub App installed:
 * available ones first (with `Connect <account>`), then accounts held by another workspace
 * (marked without naming the other workspace), followed by `+ Install on another account`.
 */
export function GitHubAccountChooser({
  workspaceId,
  choice,
  onConnected,
  onDismiss,
  onBeforeInstallElsewhere,
}: {
  workspaceId: string;
  choice: string;
  onConnected: (result: GitHubResult) => void;
  onDismiss: () => void;
  /** Runs right before navigating to GitHub's install page so non-Settings callers keep their return intent. */
  onBeforeInstallElsewhere?: () => void;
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
      if (onBeforeInstallElsewhere) onBeforeInstallElsewhere();
      else clearGitHubReturnIntent();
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
            <GitHubAccountAvatar account={candidate.account} gone={false} />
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
 * The account's picture from GitHub, square-cornered for an organization and round for a person,
 * as GitHub draws them. Its icon sits under it while it loads, and stays if it never does.
 */
export function GitHubAccountAvatar({ account, gone }: { account: GitHubAccount; gone: boolean }) {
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
