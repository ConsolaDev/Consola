import { ArrowUpRight, Lock, Search, Send, UserRound } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  GITHUB_NOT_CONFIGURED,
  messageForConnectFailure,
  STATUS_WORDS,
} from '../domain/connectionMessages';
import type { ConnectionsState } from '../domain/connections';
import type { Factory } from '../domain/factories';
import type { Need } from '../domain/factoryOnboarding';
import {
  accountsWords,
  CHECK_AGAIN,
  CHOOSE_ON_GITHUB,
  CONNECT_GITHUB,
  COPY_INSTALL_LINK,
  COPY_SETTINGS_LINK,
  firstRepositoryWords,
  GITHUB_CARD_NAME,
  GITHUB_MEMBER_WORDS,
  GITHUB_TITLE,
  GITHUB_WAITING,
  GITHUB_WHO,
  GITHUB_WHO_LABEL,
  githubLede,
  INSTALL_LINK_COPIED,
  NO_REPOSITORIES_YET,
  noRepositoryMatches,
  OPENS_GITHUB_TAB,
  PRIVATE_REPOSITORY,
  REPOSITORIES_LABEL,
  REPOSITORY_SEARCH_PLACEHOLDER,
  SETTINGS_LINK_COPIED,
  SLACK_LOADING_WORDS,
  SLACK_MEMBER_WORDS,
  SLACK_REPOSITORY_BADGE,
  SLACK_TITLE,
  SLACK_WHO,
  SLACK_WHO_LABEL,
  slackLede,
  SOMEONE_ELSE_THEN,
  TRY_AGAIN,
  unlistedWords,
} from '../domain/factoryOnboardingMessages';
import {
  factorySettingsAddress,
  repositoriesMatching,
  repositoriesOf,
  toggledRepository,
} from '../domain/factoryOnboardingView';
import { messageForRefusal } from '../domain/refusal';
import type { SlackAppAnswer } from '../domain/slack';
import type { MyWorkspace } from '../domain/workspace';
import { pageOrigin } from '../services/address';
import { startGitHubConnect } from '../services/api';
import { TryAgain } from './ConnectionParts';
import { FactorySlackSection } from './FactorySlackSection';
import {
  ChoiceCard,
  ChoiceGroup,
  CopyButton,
  DrawnCheck,
  StepHeading,
} from './FactoryOnboardingParts';
import { ServiceMark } from './serviceMarks';
import { useAddressAhead } from './useAddressAhead';

/*
 * New factory's connection steps. GitHub comes before the factory is made, since the repositories
 * picked go into its files; Slack after, since its app is the factory's own. Each can be skipped,
 * and nothing here ever leaves the page: GitHub and Slack open in a new tab, and the dialog reads
 * them again as the page comes back into view.
 */

/** More repositories than this, and the list gets a search. */
const SEARCH_FROM = 6;

type Who = 'me' | 'someone';

/** A service's card: its mark, its name and where it stands. */
function ServiceCard({
  service,
  name,
  status,
  connected,
}: {
  service: string;
  name: string;
  /** Where it stands; null while it is read, empty when it could not be (said below the card). */
  status: string | null;
  connected: boolean;
}) {
  return (
    <div className="fo-service" data-connected={connected ? '' : undefined}>
      <span className="fo-service-mark">
        <ServiceMark service={service} size={20} />
      </span>
      <span className="fo-service-text">
        <span className="fo-service-name">{name}</span>
        {status === null ? (
          <span className="fo-bone fo-bone-line" aria-hidden="true" />
        ) : (
          status !== '' && <span className="fo-service-status">{status}</span>
        )}
      </span>
      {connected && <DrawnCheck size={18} />}
    </div>
  );
}

/**
 * GitHub: connected, the repositories its installations cover as a list of boxes, the first one
 * picked being where a request from Slack works; not yet, who installs the app, for an owner or
 * admin (the server's `canManage`), or who to ask, for anyone else.
 */
export function GitHubStep({
  headingId,
  need,
  factoryName,
  workspace,
  connections,
  repositories,
  onRepositories,
  onRefresh,
}: {
  headingId: string;
  need: Need;
  factoryName: string;
  workspace: { id: string };
  connections: ConnectionsState | null;
  repositories: readonly string[];
  onRepositories: (repositories: string[]) => void;
  /** Reads the connections again, for the person's Check again or Try again. */
  onRefresh: () => Promise<void>;
}) {
  const loaded = connections?.kind === 'loaded' ? connections.connections : null;
  const connected = loaded !== null && loaded.github.installations.length > 0;
  const status =
    connections === null
      ? null
      : loaded === null
        ? ''
        : connected
          ? accountsWords(loaded.github.installations.map((each) => each.account.login))
          : loaded.github.configured
            ? STATUS_WORDS['not-connected']
            : STATUS_WORDS['not-set-up'];

  return (
    <>
      <StepHeading id={headingId} title={GITHUB_TITLE}>
        {githubLede(need, factoryName)}
      </StepHeading>
      <ServiceCard service="github" name={GITHUB_CARD_NAME} status={status} connected={connected} />
      {connections !== null && connections.kind !== 'loaded' && (
        <Unread refusal={connections} onRetry={onRefresh} />
      )}
      {loaded !== null && connected && (
        <Repositories connections={loaded} picked={repositories} onPicked={onRepositories} />
      )}
      {loaded !== null && !connected && !loaded.github.configured && (
        <p className="fo-note">{GITHUB_NOT_CONFIGURED}</p>
      )}
      {loaded !== null && !connected && loaded.github.configured && !loaded.canManage && (
        <p className="fo-note">{GITHUB_MEMBER_WORDS}</p>
      )}
      {loaded !== null && !connected && loaded.github.configured && loaded.canManage && (
        <WhoConnects workspace={workspace} onRefresh={onRefresh} />
      )}
    </>
  );
}

function Unread({
  refusal,
  onRetry,
}: {
  refusal: Exclude<ConnectionsState, { kind: 'loaded' }>;
  onRetry: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <div className="fo-note" role="status">
      <span>{messageForRefusal(refusal)}</span>
      {refusal.kind === 'unavailable' && (
        <TryAgain
          pending={pending}
          onPress={() => {
            setPending(true);
            void onRetry().then(() => setPending(false));
          }}
        />
      )}
    </div>
  );
}

/**
 * Who installs Consola's GitHub App: the person, who signs in to GitHub in a new tab, or someone
 * else, an owner of their GitHub organization, who gets the install link; then the person
 * connects the account it went on here. Both addresses are read as the step shows and kept fresh
 * (`useAddressAhead`), so Connect GitHub is a link that opens its tab within the press.
 */
function WhoConnects({
  workspace,
  onRefresh,
}: {
  workspace: { id: string };
  onRefresh: () => Promise<void>;
}) {
  const group = useId();
  const [who, setWho] = useState<Who>('me');
  // Whether the person opened GitHub's tab from here: Check again and the wait are said then.
  const [opened, setOpened] = useState(false);
  const [checking, setChecking] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const workspaceId = workspace.id;
  const read = useCallback(() => startGitHubConnect({ id: workspaceId }), [workspaceId]);
  const { answer, again } = useAddressAhead(read);
  const started = answer?.kind === 'started' ? answer : null;
  const failure =
    answer === null || answer.kind === 'started'
      ? null
      : answer.kind === 'signed-out'
        ? messageForRefusal(answer)
        : messageForConnectFailure(answer);

  useEffect(() => first.current?.focus(), []);

  // Connect GitHub sits in the chosen card: the person's own install's main action, or, once
  // someone else installed the app, the quiet way to connect it here.
  const connectRow = (primary: boolean) => (
    <>
      <div className="fo-row">
        {started !== null ? (
          <a
            className={primary && !opened ? 'button primary' : 'button'}
            href={started.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              // GitHub opens beside the dialog, which reads the connections again on the way
              // back; the next press gets an address of its own.
              setOpened(true);
              void again();
            }}
          >
            <ServiceMark service="github" size={14} />
            {CONNECT_GITHUB}
            <ArrowUpRight size={14} aria-hidden="true" />
            <span className="sr-only">{OPENS_GITHUB_TAB}</span>
          </a>
        ) : (
          // Its address on its way (or refused, said below): drawn in place, waiting.
          <button
            type="button"
            className={primary ? 'button primary' : 'button'}
            aria-disabled="true"
            aria-busy={answer === null || undefined}
            data-waiting={answer === null ? '' : undefined}
          >
            <ServiceMark service="github" size={14} />
            {CONNECT_GITHUB}
            <ArrowUpRight size={14} aria-hidden="true" />
          </button>
        )}
        {opened && (
          <TryAgainLike
            pending={checking}
            label={CHECK_AGAIN}
            onPress={() => {
              setChecking(true);
              void onRefresh().then(() => setChecking(false));
            }}
          />
        )}
      </div>
      {opened && (
        <p className="fo-quiet" role="status">
          {GITHUB_WAITING}
        </p>
      )}
      {failure !== null && (
        <div className="fo-row">
          <p className="fo-error" role="alert">
            {failure}
          </p>
          <TryAgainLike
            pending={retrying}
            label={TRY_AGAIN}
            onPress={() => {
              setRetrying(true);
              void again().then(() => setRetrying(false));
            }}
          />
        </div>
      )}
    </>
  );

  return (
    <div className="fo-who">
      <ChoiceGroup label={GITHUB_WHO_LABEL}>
        <ChoiceCard
          inputRef={first}
          name="me"
          group={group}
          checked={who === 'me'}
          icon={<UserRound size={18} aria-hidden="true" />}
          title={GITHUB_WHO.me.name}
          detail={GITHUB_WHO.me.detail}
          onChoose={() => setWho('me')}
        >
          {connectRow(true)}
        </ChoiceCard>
        <ChoiceCard
          name="someone"
          group={group}
          checked={who === 'someone'}
          icon={<Send size={18} aria-hidden="true" />}
          title={GITHUB_WHO.someone.name}
          detail={GITHUB_WHO.someone.detail}
          onChoose={() => setWho('someone')}
        >
          {started !== null ? (
            <CopyButton
              text={started.installUrl}
              label={COPY_INSTALL_LINK}
              copiedWords={INSTALL_LINK_COPIED}
            />
          ) : (
            <span className="fo-bone fo-bone-button" aria-hidden="true" />
          )}
          <p className="fo-quiet">{SOMEONE_ELSE_THEN}</p>
          {connectRow(false)}
        </ChoiceCard>
      </ChoiceGroup>
    </div>
  );
}

/** A quiet button that waits while what it asked for is on its way. */
function TryAgainLike({
  pending,
  label,
  onPress,
}: {
  pending: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <button type="button" className="fo-link" disabled={pending} onClick={onPress}>
      {label}
    </button>
  );
}

/** The repositories the installations cover, as boxes to tick, in the order GitHub gives them. */
function Repositories({
  connections,
  picked,
  onPicked,
}: {
  connections: NonNullable<Extract<ConnectionsState, { kind: 'loaded' }>['connections']>;
  picked: readonly string[];
  onPicked: (repositories: string[]) => void;
}) {
  const labelId = useId();
  const [query, setQuery] = useState('');
  const { repositories, unlisted } = repositoriesOf(connections);
  const shown = repositoriesMatching(repositories, query);
  const isPicked = (fullName: string) =>
    picked.some((each) => each.toLowerCase() === fullName.toLowerCase());
  const settingsUrl = connections.github.installations[0]?.settingsUrl;
  const list = useRef<HTMLDivElement>(null);

  // GitHub turned connected under the person (read as the page came back into view): the button
  // they pressed is gone, so the keyboard comes to the list rather than falling to the page.
  useEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) {
      list.current?.querySelector<HTMLInputElement>('input')?.focus();
    }
  }, []);

  return (
    <div ref={list} className="fo-repos">
      <span id={labelId} className="fo-group-label">
        {REPOSITORIES_LABEL}
      </span>
      {repositories.length > SEARCH_FROM && (
        <div className="fo-search fo-search-small">
          <Search size={14} aria-hidden="true" />
          <input
            className="fo-search-input"
            type="search"
            aria-label={REPOSITORY_SEARCH_PLACEHOLDER}
            placeholder={REPOSITORY_SEARCH_PLACEHOLDER}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}
      {repositories.length === 0 ? (
        <p className="fo-note">{NO_REPOSITORIES_YET}</p>
      ) : (
        <ul className="fo-repo-list" aria-labelledby={labelId}>
          {shown.map((repository) => {
            const checked = isPicked(repository.fullName);
            const order = picked.findIndex(
              (each) => each.toLowerCase() === repository.fullName.toLowerCase(),
            );
            return (
              <li key={repository.fullName}>
                <label className="fo-repo" data-checked={checked ? '' : undefined}>
                  <input
                    type="checkbox"
                    className="fo-repo-box"
                    checked={checked}
                    onChange={() => onPicked(toggledRepository(picked, repository.fullName))}
                  />
                  <span className="fo-repo-name">{repository.fullName}</span>
                  {repository.private && <Lock size={12} aria-label={PRIVATE_REPOSITORY} />}
                  {order === 0 && <span className="fo-badge">{SLACK_REPOSITORY_BADGE}</span>}
                </label>
              </li>
            );
          })}
          {shown.length === 0 && (
            <li className="fo-quiet fo-repo-empty">{noRepositoryMatches(query)}</li>
          )}
        </ul>
      )}
      <p className="fo-quiet" aria-live="polite">
        {firstRepositoryWords(picked)}
      </p>
      {unlisted.map((each) => (
        <p key={each.account} className="fo-quiet">
          {unlistedWords(each.account, each.why)}
        </p>
      ))}
      {settingsUrl && (
        <a className="fo-link" href={settingsUrl} target="_blank" rel="noreferrer noopener">
          {CHOOSE_ON_GITHUB}
          <ArrowUpRight size={12} aria-hidden="true" />
          <span className="sr-only">{OPENS_GITHUB_TAB}</span>
        </a>
      )}
    </div>
  );
}

/**
 * Slack, once the factory is made: its own Slack app, set up here by the person (the factory's
 * Slack section, opening Slack in a new tab), or by someone else, an owner or admin who can add
 * apps to Slack, sent a link to the factory's Settings. Someone who may not set it up (the app's
 * `canManage`) gets no choice: who to ask, and the link to send them.
 */
export function SlackStep({
  headingId,
  need,
  factory,
  workspace,
  app,
}: {
  headingId: string;
  need: Need;
  factory: Factory;
  workspace: MyWorkspace;
  app: SlackAppAnswer | null;
}) {
  const group = useId();
  const [who, setWho] = useState<Who>('me');
  const first = useRef<HTMLInputElement>(null);
  const settingsLink = (
    <CopyButton
      text={factorySettingsAddress(pageOrigin(), factory.id)}
      label={COPY_SETTINGS_LINK}
      copiedWords={SETTINGS_LINK_COPIED}
    />
  );

  // The choice shows once the app is read, so the keyboard goes to it then.
  const choosing = app !== null && app.kind !== 'not-configured' && !isMember(app);
  useEffect(() => {
    if (choosing) first.current?.focus();
  }, [choosing]);

  return (
    <>
      <StepHeading id={headingId} title={SLACK_TITLE}>
        {slackLede(need, factory.name)}
      </StepHeading>
      {app === null ? (
        <>
          <span className="fo-bone fo-bone-card" aria-hidden="true" />
          <span className="sr-only" role="status">
            {SLACK_LOADING_WORDS}
          </span>
        </>
      ) : app.kind === 'not-configured' ? (
        <FactorySlackSection factory={factory} workspace={workspace} slackOpens="new-tab" />
      ) : isMember(app) ? (
        <div className="fo-ask">
          <p className="fo-note">{SLACK_MEMBER_WORDS}</p>
          {settingsLink}
        </div>
      ) : (
        <ChoiceGroup label={SLACK_WHO_LABEL}>
          <ChoiceCard
            inputRef={first}
            name="me"
            group={group}
            checked={who === 'me'}
            icon={<ServiceMark service="slack" size={18} />}
            title={SLACK_WHO.me.name}
            detail={SLACK_WHO.me.detail}
            onChoose={() => setWho('me')}
            flush
          >
            <div className="fo-slack">
              <FactorySlackSection factory={factory} workspace={workspace} slackOpens="new-tab" />
            </div>
          </ChoiceCard>
          <ChoiceCard
            name="someone"
            group={group}
            checked={who === 'someone'}
            icon={<Send size={18} aria-hidden="true" />}
            title={SLACK_WHO.someone.name}
            detail={SLACK_WHO.someone.detail}
            onChoose={() => setWho('someone')}
          >
            {settingsLink}
          </ChoiceCard>
        </ChoiceGroup>
      )}
    </>
  );
}

/** Whether the app was read for someone who may not set it up. */
function isMember(app: SlackAppAnswer): boolean {
  return app.kind === 'found' && !app.app.canManage;
}
