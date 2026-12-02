/**
 * The event GitHub sends when an app's webhook is set up or changed, to see that it answers. It
 * is about no installation, so it is answered and never recorded.
 */
export const PING_EVENT = 'ping';

/**
 * The events GitHub sends when an installation itself changes, whatever their action: its
 * repositories added or removed (`installation_repositories`), or the installation made,
 * deleted, suspended, unsuspended or given new permissions (`installation`). What the app keeps
 * of an installation (its repositories, its token) is stale from then on.
 */
export const INSTALLATION_CHANGE_EVENTS = ['installation', 'installation_repositories'] as const;

/** Whether an event says its installation changed (`INSTALLATION_CHANGE_EVENTS`). */
export function changesInstallation(event: string): boolean {
  return (INSTALLATION_CHANGE_EVENTS as readonly string[]).includes(event);
}

/**
 * The most GitHub puts in one webhook delivery's body: it delivers no event whose payload would
 * be larger (25 MB).
 */
export const GITHUB_PAYLOAD_MAX_BYTES = 25 * 1024 * 1024;

/**
 * GitHub's id of a delivery: a GUID, read as letters, digits and dashes, at most 64 of them, so
 * that nothing else (a space, a line break, a path) can ride along where it is logged or kept.
 */
export function isGitHubDeliveryId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value);
}

/** The name of one of GitHub's events: lowercase letters, digits and underscores. */
export function isGitHubEventName(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value);
}

/**
 * One of GitHub's webhook events, for the workspace that holds the installation it came through,
 * as it is recorded: only once its delivery's signature checked and its headers read.
 */
export type GitHubEvent = {
  /** The workspace that holds the installation. */
  workspaceId: string;
  /**
   * GitHub's id of the delivery (`X-GitHub-Delivery`), which it keeps when the delivery is sent
   * again: a workspace's event is recorded once by it.
   */
  deliveryId: string;
  /** The event's name (`X-GitHub-Event`): `pull_request`, `push`, `installation`, … */
  event: string;
  /** The installation of Consola's GitHub App the event came through. */
  installationId: number;
  /**
   * The event's payload, as GitHub sent it. Its shape is GitHub's, so it is read as an object
   * about `installationId`, and no further.
   */
  payload: Record<string, unknown>;
};

/**
 * What GitHub's headers say a signed delivery is: the event's name (`X-GitHub-Event`) and
 * GitHub's id of the delivery (`X-GitHub-Delivery`), which it keeps when it sends the delivery
 * again. A header missing, or not one GitHub writes, is refused, naming the header and never what
 * it held, so the reason can be logged.
 */
export function readDeliveryHeaders(headers: {
  event?: string;
  deliveryId?: string;
}): { ok: true; event: string; deliveryId: string } | { ok: false; reason: string } {
  const { event, deliveryId } = headers;
  if (event === undefined) return { ok: false, reason: 'it has no X-GitHub-Event' };
  if (!isGitHubEventName(event)) {
    return { ok: false, reason: "its X-GitHub-Event is not the name of one of GitHub's events" };
  }
  if (deliveryId === undefined) return { ok: false, reason: 'it has no X-GitHub-Delivery' };
  if (!isGitHubDeliveryId(deliveryId)) {
    return { ok: false, reason: "its X-GitHub-Delivery is not GitHub's id of a delivery" };
  }
  return { ok: true, event, deliveryId };
}

/**
 * The installation of Consola's GitHub App an event came through, as its payload names it
 * (`installation.id`), or null when it names none GitHub would: an app's own events, such as a
 * person revoking its authorisation, come through no installation.
 */
export function installationOfEvent(payload: Record<string, unknown>): number | null {
  const { installation } = payload;
  if (typeof installation !== 'object' || installation === null) return null;
  const { id } = installation as { id?: unknown };
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 1 ? id : null;
}

/** What a `push` says of where it went: the repository by its id, the ref pushed, its default branch. */
export type PushFacts = { repositoryId: number; ref: string | null; defaultBranch: string | null };

/** A `push` event's facts, or null when its payload says no repository by id. */
export function pushOf(payload: Record<string, unknown>): PushFacts | null {
  const repository = payload.repository;
  if (typeof repository !== 'object' || repository === null) return null;
  const { id, default_branch: defaultBranch } = repository as Record<string, unknown>;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null;
  const ref = typeof payload.ref === 'string' && payload.ref.length <= 255 ? payload.ref : null;
  return {
    repositoryId: id,
    ref,
    defaultBranch:
      typeof defaultBranch === 'string' && defaultBranch.length <= 255 ? defaultBranch : null,
  };
}
