import type { ConnectionsState } from './connections';
import type { Refusal } from './refusal';
import { hashOfSettingsPage } from './settings';
import type { SlackConnectionsAnswer } from './slack';

/*
 * Settings › Connections as a catalogue (CON-266): every service Consola has or has planned,
 * grouped by kind, each with its status, and a page of its own for each service a workspace can
 * connect, where it is connected, configured and disconnected. Only services Consola has or has
 * planned are listed: a row for one it cannot connect would offer something that does not exist.
 */

/**
 * The services Connections has a page for, as the address names them: `#/settings/connections/<id>`.
 * An id never changes once a link may hold it.
 */
export const CONNECTION_PAGES = ['github', 'slack'] as const;

export type ConnectionPageId = (typeof CONNECTION_PAGES)[number];

/** The page id after `#/settings/connections/`, whatever follows it after a `/` or a `?`. */
const CONNECTION_PAGE_HASH = /^#\/settings\/connections\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:[/?].*)?$/s;

/**
 * The service page a hash names (`#/settings/connections/github`), or null for the overview: the
 * Connections page alone, or a service this build has no page for.
 */
export function connectionPageOfHash(hash: string): ConnectionPageId | null {
  const id = CONNECTION_PAGE_HASH.exec(hash)?.[1];
  return CONNECTION_PAGES.find((page) => page === id) ?? null;
}

/** The hash that opens a service's page on Connections, or the overview for null. */
export function hashOfConnectionPage(page: ConnectionPageId | null): string {
  const overview = hashOfSettingsPage('connections');
  return page === null ? overview : `${overview}/${page}`;
}

/**
 * The service page a Connect that came back belongs on. The API sends people back to the
 * overview (`/?github=…#/settings/connections`, `?slack=…` for an "Add to Slack" that named no
 * factory), and the overview passes them on to the service's page, which says how it ended. A
 * `choice` alone is GitHub's too, as `readGitHubReturn` reads it; any `slack` is Slack's, since its
 * page says even a result it does not know.
 */
export function connectionPageOfReturn(sent: {
  github: string | null;
  choice: string | null;
  slack: string | null;
}): ConnectionPageId | null {
  if (sent.github !== null || sent.choice !== null) return 'github';
  if (sent.slack !== null) return 'slack';
  return null;
}

/** A service in the catalogue: its mark's id, its name, and its page, or null for one coming later. */
export type CatalogueService = { id: string; name: string; page: ConnectionPageId | null };

/** A group of services of one kind, with what the kind is for, in one line. */
export type CatalogueGroup = {
  id: string;
  label: string;
  purpose: string;
  services: readonly CatalogueService[];
};

/**
 * The catalogue, in the overview's order, and the one list of it: a new service is one entry
 * here (with a page and a status of its own once it can be connected).
 */
export const CONNECTION_CATALOGUE: readonly CatalogueGroup[] = [
  {
    id: 'git',
    label: 'Git providers',
    purpose: 'Where the code lives: pull requests, pushes and repository files.',
    services: [{ id: 'github', name: 'GitHub', page: 'github' }],
  },
  {
    id: 'communication',
    label: 'Communication',
    purpose: 'Where people send the workspace’s factories work, and hear back.',
    services: [{ id: 'slack', name: 'Slack', page: 'slack' }],
  },
  {
    id: 'tasks',
    label: 'Task management',
    purpose: 'Where the work is planned and tracked.',
    services: [
      { id: 'linear', name: 'Linear', page: null },
      { id: 'jira', name: 'Jira', page: null },
    ],
  },
];

/**
 * Where a service stands for the workspace, as its row and its page say it: still being read,
 * connected (with how many accounts or factories), not connected, not set up (on this server, or
 * with nothing to connect yet), or not read, and why.
 */
export type ServiceStatus =
  | { kind: 'loading' }
  | { kind: 'connected'; count: number }
  | { kind: 'not-connected' }
  | { kind: 'not-set-up' }
  | { kind: 'unread'; refusal: Refusal['kind'] };

/**
 * GitHub's status: connected once the workspace holds an installation, whatever else (one held on
 * a server that lost the app's settings still shows, so it can be disconnected); otherwise not set
 * up on a server without the GitHub App's settings, else not connected.
 */
export function gitHubStatus(state: ConnectionsState | null): ServiceStatus {
  if (state === null) return { kind: 'loading' };
  if (state.kind !== 'loaded') return { kind: 'unread', refusal: state.kind };
  const { configured, installations } = state.connections.github;
  if (installations.length > 0) return { kind: 'connected', count: installations.length };
  return configured ? { kind: 'not-connected' } : { kind: 'not-set-up' };
}

/**
 * Slack's status: connected once a factory has an app, counted by factory, since each factory's
 * app is its own; otherwise not set up, Slack being off on the server or no factory having an app
 * yet. A person's own linked account connects nothing by itself.
 */
export function slackStatus(answer: SlackConnectionsAnswer | null): ServiceStatus {
  if (answer === null) return { kind: 'loading' };
  if (answer.kind === 'not-configured') return { kind: 'not-set-up' };
  if (answer.kind !== 'listed') return { kind: 'unread', refusal: answer.kind };
  return answer.apps.length > 0
    ? { kind: 'connected', count: answer.apps.length }
    : { kind: 'not-set-up' };
}
