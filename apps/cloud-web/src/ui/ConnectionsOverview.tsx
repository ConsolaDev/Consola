import { ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';
import type { Ref } from 'react';
import {
  CONFIGURE,
  connectionsIntro,
  STATUS_WORDS,
  unreadWords,
} from '../domain/connectionMessages';
import { CONNECTION_CATALOGUE, hashOfConnectionPage } from '../domain/connectionsCatalogue';
import type {
  CatalogueService,
  ConnectionPageId,
  ServiceStatus,
} from '../domain/connectionsCatalogue';
import { rise, ServiceTile, StatusLine, TryAgain } from './ConnectionParts';

/** Every service in the catalogue's order, which staggers how the rows come in across groups. */
const IN_ORDER = CONNECTION_CATALOGUE.flatMap((group) => group.services);

/**
 * Settings › Connections as a catalogue (`#/settings/connections`, CON-266), laid out as Devin's:
 * every service Consola has or has planned, in groups by kind (`CONNECTION_CATALOGUE`), each a
 * title and a line of what the kind is for over a card of its services. A service is its mark, its
 * name and where it stands; one that can be connected is a link to its own page, with Configure
 * once it is connected; one that comes later is quiet and no link.
 *
 * The rows are drawn at once, whatever has been read, so the list keeps its shape: a status not
 * read yet is a bone where its line goes, and a service that could not be read says why in its
 * row, with Try again, while the others show as usual.
 */
export function ConnectionsOverview({
  workspaceName,
  statuses,
  onRetry,
  titleRef,
}: {
  workspaceName: string;
  statuses: Record<ConnectionPageId, ServiceStatus>;
  onRetry: Record<ConnectionPageId, () => Promise<void>>;
  titleRef: Ref<HTMLHeadingElement>;
}) {
  const id = useId();
  return (
    <div className="settings-section connections">
      <div className="settings-option-info">
        <h2 ref={titleRef} tabIndex={-1} className="settings-section-title">
          Connections
        </h2>
        <p className="settings-option-description">{connectionsIntro(workspaceName)}</p>
      </div>

      {CONNECTION_CATALOGUE.map((group) => (
        <section key={group.id} className="connections-group" aria-labelledby={`${id}-${group.id}`}>
          <div className="connections-group-head stacked">
            <h3 id={`${id}-${group.id}`} className="connections-group-title">
              {group.label}
            </h3>
            <p className="connections-group-purpose">{group.purpose}</p>
          </div>
          <ul className="connections-list">
            {group.services.map((service) => (
              <li
                key={service.id}
                className="connections-rise"
                style={rise(IN_ORDER.indexOf(service))}
              >
                <CatalogueRow
                  service={service}
                  status={service.page === null ? null : statuses[service.page]}
                  onRetry={service.page === null ? null : onRetry[service.page]}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/**
 * One service: a link to its page with where it stands, or, read and refused, why with Try again;
 * one coming later (no page, so no status) is quiet and no link.
 */
function CatalogueRow({
  service,
  status,
  onRetry,
}: {
  service: CatalogueService;
  status: ServiceStatus | null;
  onRetry: (() => Promise<void>) | null;
}) {
  const [pending, setPending] = useState(false);
  const { page } = service;

  if (page === null || status === null) {
    return (
      <div className="connections-entry later">
        <ServiceTile service={service.id} />
        <div className="connections-text">
          <span className="connections-name">{service.name}</span>
          <span className="connections-status quiet">{STATUS_WORDS['coming-later']}</span>
        </div>
      </div>
    );
  }

  if (status.kind === 'unread') {
    return (
      <div className="connections-entry">
        <ServiceTile service={service.id} />
        <div className="connections-text">
          <span className="connections-name">{service.name}</span>
          <span className="connections-meta">{unreadWords(page, status.refusal)}</span>
        </div>
        {onRetry && (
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

  const connected = status.kind === 'connected';
  return (
    <a className="connections-entry" href={hashOfConnectionPage(page)}>
      <ServiceTile service={service.id} live={connected} />
      <div className="connections-text">
        <span className="connections-name">{service.name}</span>
        <StatusLine page={page} status={status} />
      </div>
      <span className="connections-entry-go">
        {connected && CONFIGURE}
        <ChevronRight size={16} aria-hidden="true" />
      </span>
    </a>
  );
}
