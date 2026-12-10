import { ArrowUpRight } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { unreadWords } from '../domain/connectionMessages';
import { slackStatus } from '../domain/connectionsCatalogue';
import { hashOfFactorySettings } from '../domain/factoryNav';
import { slackTeamLabel } from '../domain/slack';
import type { FactorySlackApp, SlackConnectionsAnswer, SlackLink } from '../domain/slack';
import {
  installedWhere,
  isSlackSuccess,
  linkedSentence,
  messageForSlackResult,
  messageForUnlinkFailure,
  NO_LINKED_ACCOUNTS,
  SLACK_ASK_HINT,
  SLACK_NO_FACTORY_HINT,
  SLACK_NOT_CONFIGURED,
  SLACK_PURPOSE,
  SLACK_SET_UP_HINT,
  SLACK_STATE_WORDS,
  YOUR_ACCOUNTS,
} from '../domain/slackMessages';
import { slackService } from '../services/slack';
import { takeSlackResult } from '../services/slackAddress';
import {
  ConnectionsLoading,
  NoteCard,
  Notice,
  ReadFailed,
  rise,
  ServiceHead,
} from './ConnectionParts';
import { FactoryTile } from './FactoryTile';
import { ServiceMark } from './serviceMarks';

/**
 * Slack's page on Connections (`#/settings/connections/slack`, CON-144): its head, then the
 * factories with a Slack app (each its name, `@handle in <Slack workspace>`, its state, and a link
 * to its settings, where it is set up), then the person's own Slack accounts linked in the
 * workspace, each with Unlink. Each factory's app is its own, so nothing is connected from here:
 * an owner or admin sets an app up in its factory's Settings, and this page says so, or who to
 * ask. Slack off on the server says so, with no list.
 *
 * How an "Add to Slack" that named no factory ended (`?slack=`) is taken from the address once,
 * as the page mounts (Connections passes a person sent back to its overview on to here).
 * `answer` is Connections' read of Slack, and `onChanged` reads it again.
 */
export function SlackConnectionPage({
  workspaceId,
  answer,
  onChanged,
  titleRef,
}: {
  workspaceId: string;
  answer: SlackConnectionsAnswer | null;
  onChanged: () => Promise<void>;
  titleRef: RefObject<HTMLHeadingElement | null>;
}) {
  const [arrival] = useState(takeSlackResult);
  const [noticeOpen, setNoticeOpen] = useState(true);

  return (
    <div className="settings-section connections">
      <ServiceHead
        page="slack"
        service="slack"
        name="Slack"
        purpose={SLACK_PURPOSE}
        status={slackStatus(answer)}
        titleRef={titleRef}
      />

      {arrival !== null && noticeOpen && (
        <Notice
          good={isSlackSuccess(arrival)}
          message={messageForSlackResult(arrival)}
          onDismiss={() => {
            setNoticeOpen(false);
            titleRef.current?.focus();
          }}
        />
      )}

      {answer === null ? (
        <ConnectionsLoading label="Loading Slack…" rows={1} />
      ) : answer.kind === 'listed' ? (
        <SlackListed workspaceId={workspaceId} answer={answer} onChanged={onChanged} />
      ) : answer.kind === 'not-configured' ? (
        <NoteCard text={SLACK_NOT_CONFIGURED} />
      ) : (
        <ReadFailed message={unreadWords('slack', answer.kind)} onRetry={onChanged} />
      )}
    </div>
  );
}

/**
 * The factories with an app, or what to do while none has one; then the person's own linked
 * accounts. An unlinked account leaves with the button that had the keyboard, which goes to the
 * accounts' heading rather than falling out of Settings.
 */
function SlackListed({
  workspaceId,
  answer,
  onChanged,
}: {
  workspaceId: string;
  answer: Extract<SlackConnectionsAnswer, { kind: 'listed' }>;
  onChanged: () => Promise<void>;
}) {
  const { apps, links, canManage } = answer;
  const accountsHeading = useRef<HTMLHeadingElement>(null);
  const hint = !canManage
    ? SLACK_ASK_HINT
    : answer.factoryCount === 0
      ? SLACK_NO_FACTORY_HINT
      : SLACK_SET_UP_HINT;

  const lastCount = useRef(links.length);
  const giveFocus = useEffectEvent(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (lost) accountsHeading.current?.focus();
  });
  useEffect(() => {
    const before = lastCount.current;
    lastCount.current = links.length;
    if (links.length < before) giveFocus();
  }, [links.length]);

  return (
    <>
      <div className="connections-group">
        <h3 className="connections-group-label">Factories</h3>
        {apps.length === 0 ? (
          <NoteCard text={hint} />
        ) : (
          <ul className="connections-list">
            {apps.map((entry, index) => (
              <FactoryApp key={entry.factory.id} entry={entry} index={index} />
            ))}
          </ul>
        )}
      </div>
      <div className="connections-group">
        <h3 ref={accountsHeading} tabIndex={-1} className="connections-group-label">
          {YOUR_ACCOUNTS}
        </h3>
        {links.length === 0 ? (
          <NoteCard text={NO_LINKED_ACCOUNTS} />
        ) : (
          <ul className="connections-list">
            {links.map((link, index) => (
              <Account
                key={link.id}
                workspaceId={workspaceId}
                link={link}
                index={index}
                onChanged={onChanged}
              />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

/** A factory with a Slack app: its name, where its bot is, its state, and its settings. */
function FactoryApp({ entry, index }: { entry: FactorySlackApp; index: number }) {
  const { factory, app } = entry;
  const where = app.team ? installedWhere(app) : `@${app.handle}`;
  return (
    <li
      className="connections-account connections-account-row connections-rise"
      style={rise(index)}
    >
      <span className="connections-avatar organization">
        <FactoryTile factory={factory} size={32} />
      </span>
      <div className="connections-text">
        <span className="connections-account-name">
          <span className="connections-name">{factory.name}</span>
          <span className="settings-chip" data-tone={app.state === 'installed' ? 'on' : 'waiting'}>
            {SLACK_STATE_WORDS[app.state]}
          </span>
        </span>
        <span className="connections-meta">{where}</span>
      </div>
      <div className="connections-actions">
        <a
          className="connections-ghost"
          href={hashOfFactorySettings(factory.id, 'slack')}
          aria-label={`${factory.name}’s Slack settings`}
        >
          Settings
          <ArrowUpRight className="connections-arrow" size={14} aria-hidden="true" />
        </a>
      </div>
    </li>
  );
}

/** One linked Slack account: its Slack workspace, its id there, when, and Unlink. */
function Account({
  workspaceId,
  link,
  index,
  onChanged,
}: {
  workspaceId: string;
  link: SlackLink;
  index: number;
  onChanged: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const team = slackTeamLabel({ id: link.slackTeamId, name: link.slackTeamName });
  const meta = [link.slackUserId, linkedSentence(link.linkedAt, new Date())]
    .filter((part) => part !== null)
    .join(' · ');

  async function unlink() {
    setPending(true);
    setFailure(null);
    const answer = await slackService.unlink({ id: workspaceId }, link.id);
    if (answer.kind === 'unlinked' || answer.kind === 'not-found') {
      // Gone on the server, by this press or another: the list loads without it.
      await onChanged();
      return;
    }
    setFailure(messageForUnlinkFailure(answer));
    setPending(false);
  }

  return (
    <li
      className="connections-account connections-account-row connections-rise"
      style={rise(index)}
    >
      <span className="connections-avatar organization">
        <ServiceMark service="slack" size={16} />
      </span>
      <div className="connections-text">
        <span className="connections-name">{team}</span>
        <span className="connections-meta">{meta}</span>
      </div>
      <div className="connections-actions">
        <button
          type="button"
          className="connections-ghost danger"
          // Busy, it keeps the keyboard: `disabled` would drop it to the page's body while Consola
          // Cloud answers, and leave it there when the unlink fails.
          aria-disabled={pending || undefined}
          aria-label={`Unlink your Slack account in ${team}`}
          onClick={() => {
            if (!pending) void unlink();
          }}
        >
          {pending ? 'Unlinking…' : 'Unlink'}
        </button>
      </div>
      {failure && (
        <div className="connections-account-body">
          <p className="connections-error" role="alert">
            {failure}
          </p>
        </div>
      )}
    </li>
  );
}
