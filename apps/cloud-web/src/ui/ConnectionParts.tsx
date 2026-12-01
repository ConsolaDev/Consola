import { ChevronLeft, CircleAlert, CloudOff, RotateCw, X } from 'lucide-react';
import { useState } from 'react';
import type { CSSProperties, ReactNode, Ref } from 'react';
import { connectedCount, STATUS_WORDS } from '../domain/connectionMessages';
import { hashOfConnectionPage } from '../domain/connectionsCatalogue';
import type { ConnectionPageId, ServiceStatus } from '../domain/connectionsCatalogue';
import { ServiceMark } from './serviceMarks';

/*
 * The pieces the connection pages share: Connections' overview and its services' pages, and the
 * MCP servers page under Customize, all drawn with `ConnectionsPage.css`.
 */

/** A row's place in its list, which staggers how the rows come in (`.connections-rise`). */
export function rise(index: number): CSSProperties {
  const style: CSSProperties & { '--rise': number } = { '--rise': Math.min(index, 12) };
  return style;
}

/** A service's mark on its tile; a live one carries a green dot, as a person who is online. */
export function ServiceTile({ service, live = false }: { service: string; live?: boolean }) {
  return (
    <span className="connections-tile">
      <ServiceMark service={service} />
      {live && <span className="connections-presence" aria-hidden="true" />}
    </span>
  );
}

/** How the last Connect ended, said once, with a check that draws itself when it went well. */
export function Notice({
  good,
  message,
  onDismiss,
}: {
  good: boolean;
  message: string;
  onDismiss: () => void;
}) {
  return (
    <div className={good ? 'connections-notice done' : 'connections-notice problem'} role="status">
      {good ? (
        <svg
          className="connections-notice-icon connections-check"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.75" pathLength={1} />
          <path d="M5.2 8.3 7.1 10.2 10.9 6" pathLength={1} />
        </svg>
      ) : (
        <CircleAlert className="connections-notice-icon" size={16} aria-hidden="true" />
      )}
      <p>{message}</p>
      <button
        type="button"
        className="connections-notice-close"
        aria-label="Dismiss"
        onClick={onDismiss}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Where a service stands, in a line: "Connected" in green with how many accounts or factories, or
 * the quiet words for not connected and not set up; a bone while it is read. A service that could
 * not be read says why where it is drawn, with Try again, so this says nothing for it.
 */
export function StatusLine({ page, status }: { page: ConnectionPageId; status: ServiceStatus }) {
  switch (status.kind) {
    case 'loading':
      return <span className="connections-bone connections-status-bone" aria-hidden="true" />;
    case 'connected':
      return (
        <span className="connections-status">
          <span className="connections-status-dot" aria-hidden="true" />
          {STATUS_WORDS.connected}
          <span className="connections-status-count">
            {' · '}
            {connectedCount(page, status.count)}
          </span>
        </span>
      );
    case 'not-connected':
    case 'not-set-up':
      return <span className="connections-status quiet">{STATUS_WORDS[status.kind]}</span>;
    case 'unread':
      return null;
  }
}

/**
 * The head of a service's page: "‹ Connections" back to the overview, then the service's mark, its
 * name (the page's heading, which takes the keyboard when the page opens), what it is for, and
 * where it stands.
 */
export function ServiceHead({
  page,
  service,
  name,
  purpose,
  status,
  titleRef,
}: {
  page: ConnectionPageId;
  /** The mark's id (`serviceMarks.tsx`). */
  service: string;
  name: string;
  purpose: string;
  status: ServiceStatus;
  titleRef: Ref<HTMLHeadingElement>;
}) {
  return (
    <div className="connections-intro">
      <a className="connections-back" href={hashOfConnectionPage(null)}>
        <ChevronLeft size={14} aria-hidden="true" />
        Connections
      </a>
      <div className="connections-head">
        <ServiceTile service={service} live={status.kind === 'connected'} />
        <div className="connections-text">
          <h2 ref={titleRef} tabIndex={-1} className="settings-section-title">
            {name}
          </h2>
          <p className="connections-description">{purpose}</p>
        </div>
        <div className="connections-aside">
          <StatusLine page={page} status={status} />
        </div>
      </div>
    </div>
  );
}

/** A card of one row that says something, with what to do beside it (`aside`), if anything. */
export function NoteCard({ text, aside }: { text: ReactNode; aside?: ReactNode }) {
  return (
    <ul className="connections-list">
      <li className="connections-service connections-note connections-rise">
        <p className="connections-description strong">{text}</p>
        {aside && <div className="connections-aside">{aside}</div>}
      </li>
    </ul>
  );
}

/** What could not be read: says why, with Try again. */
export function ReadFailed({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <ul className="connections-list">
      <li className="connections-service">
        <span className="connections-tile quiet">
          <CloudOff size={18} aria-hidden="true" />
        </span>
        <div className="connections-text">
          <span className="connections-description strong">{message}</span>
        </div>
        <div className="connections-aside">
          <TryAgain
            pending={pending}
            onPress={() => {
              setPending(true);
              void onRetry().then(() => setPending(false));
            }}
          />
        </div>
      </li>
    </ul>
  );
}

/** Try again, its arrow turning while the read it asked for is on its way. */
export function TryAgain({ pending, onPress }: { pending: boolean; onPress: () => void }) {
  return (
    <button type="button" className="settings-button" disabled={pending} onClick={onPress}>
      <RotateCw className={pending ? 'connections-spin' : undefined} size={16} aria-hidden="true" />
      Try again
    </button>
  );
}

/**
 * The shape of a list while it loads, so nothing jumps when it arrives: a group's heading and
 * `rows` rows of a tile beside two lines. `label` is what a screen reader hears meanwhile.
 */
export function ConnectionsLoading({
  label = 'Loading connections…',
  rows = 2,
}: {
  label?: string;
  rows?: number;
}) {
  return (
    <div className="connections-group" aria-busy="true">
      <span className="connections-bone" style={{ width: 72, height: 10 }} />
      <ul className="connections-list" aria-hidden="true">
        {Array.from({ length: rows }, (_, row) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the bones are all alike and never move.
          <li key={row} className="connections-service">
            <span className="connections-bone connections-tile" />
            <div className="connections-text bones">
              <span className="connections-bone" style={{ width: '28%', height: 11 }} />
              <span className="connections-bone" style={{ width: '64%', height: 10 }} />
            </div>
          </li>
        ))}
      </ul>
      <span className="connections-sr" role="status">
        {label}
      </span>
    </div>
  );
}
