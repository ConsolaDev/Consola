// A cloud session's repository and its git token (Cloud · Design: Shared runner pools,
// https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38, "Credentials
// come with each start: the git token"). A session works in one repository, which the lease pins
// by its GitHub ids at the first mint, so a rename on GitHub still renews. The shared pool's start
// facts read `coveredRepositories`, and a runner's claim and renewal (`runnerClaims.ts`) pin and
// mint.

import { isRepository } from '@consola/runner-protocol';
import type { Repository } from '@consola/runner-protocol';
import { grants } from '../domain/gitHubTokens.js';
import type { GitPin } from '../domain/runnerLease.js';
import type {
  GitHubApp,
  GitHubTokenMinter,
  InstallationStore,
  TokenMintStore,
} from './gitHubPorts.js';
import { mintGitHubToken } from './gitHubTokens.js';
import type {
  Clock,
  CoveredRepositories,
  GitPinAnswer,
  Log,
  RelayGitTokens,
  SessionRepositories,
  SessionTokenOutcome,
} from './ports.js';

export type SessionGitPorts = {
  installations: Pick<InstallationStore, 'ofWorkspace'>;
  mints: TokenMintStore;
  /** Consola's GitHub App, or null where this server has none. */
  github:
    | (Pick<GitHubApp, 'repositoriesOf' | 'installationPermissions'> & GitHubTokenMinter)
    | null;
  clock: Clock;
  log: Log;
};

type Found = { name: Repository; pin: GitPin };

/**
 * Every repository the workspace's installations list now, with the ids that pin it. An
 * installation GitHub no longer has is skipped. `complete` is false when a listing was
 * unavailable, so a caller knows what it did not see.
 */
async function listed(
  ports: SessionGitPorts,
  workspaceId: string,
): Promise<{ found: Found[]; complete: boolean }> {
  const { github } = ports;
  if (!github) return { found: [], complete: true };
  const found: Found[] = [];
  let complete = true;
  const installations = await ports.installations.ofWorkspace(workspaceId);
  // Concurrently, but read back in the installations' order, so the first of a name stays first.
  const answers = await Promise.all(
    installations.map(async (installation) => ({
      installation,
      answer: await github.repositoriesOf(installation.id),
    })),
  );
  for (const { installation, answer } of answers) {
    if (answer.kind === 'unavailable') complete = false;
    if (answer.kind !== 'listed') continue;
    for (const repository of answer.repositories) {
      if (!isRepository(repository.fullName)) continue;
      found.push({
        name: repository.fullName,
        pin: { installationId: installation.id, repositoryId: repository.id },
      });
    }
  }
  return { found, complete };
}

const lower = (name: string) => name.toLowerCase();

/** The repositories the workspace's installations cover now, as owner/name, each once, sorted. */
export async function coveredRepositories(
  ports: SessionGitPorts,
  workspaceId: string,
): Promise<CoveredRepositories> {
  const { found, complete } = await listed(ports, workspaceId);
  // A partial list would refuse a start it should not.
  if (!complete) return { kind: 'unavailable' };
  const byName = new Map<string, Repository>();
  for (const { name } of found) if (!byName.has(lower(name))) byName.set(lower(name), name);
  const repositories = [...byName.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, name]) => name);
  return { kind: 'ok', repositories };
}

/** The installation and repository ids of `repository` (matched in any case), for the lease to keep. */
export async function pinRepository(
  ports: SessionGitPorts,
  workspaceId: string,
  repository: Repository,
): Promise<GitPinAnswer> {
  if (!isRepository(repository)) return { kind: 'not-covered' };
  const { found, complete } = await listed(ports, workspaceId);
  const match = found.find(({ name }) => lower(name) === lower(repository));
  if (match) return { kind: 'ok', pin: match.pin };
  return complete ? { kind: 'not-covered' } : { kind: 'unavailable' };
}

/**
 * A `session` token for the pinned repository, asking for workflows only where the installation
 * granted them. The workspace must hold the installation before GitHub is asked anything, so
 * another workspace's installation id never reaches GitHub.
 */
export async function mintSessionToken(
  ports: SessionGitPorts,
  workspaceId: string,
  pin: GitPin,
): Promise<SessionTokenOutcome> {
  const { github } = ports;
  if (!github) return { kind: 'refused', why: 'not-configured' };
  const held = await ports.installations.ofWorkspace(workspaceId);
  if (!held.some((installation) => installation.id === pin.installationId)) {
    return { kind: 'refused', why: 'installation-not-found' };
  }
  const read = await github.installationPermissions(pin.installationId);
  if (read.kind === 'gone') return { kind: 'refused', why: 'installation-gone' };
  if (read.kind === 'unavailable') return read;

  const outcome = await mintGitHubToken(
    { mints: ports.mints, github, clock: ports.clock, log: ports.log },
    {
      workspaceId,
      installationId: pin.installationId,
      purpose: 'session',
      repositoryIds: [pin.repositoryId],
      granted: read.permissions,
    },
  );
  switch (outcome.kind) {
    case 'minted':
      return {
        kind: 'minted',
        token: outcome.token,
        expiresAt: outcome.expiresAt,
        workflows: grants(outcome.permissions, 'workflows', 'write'),
      };
    case 'not-covered':
      return { kind: 'refused', why: 'not-covered' };
    case 'installation-gone':
    case 'refused':
    case 'not-as-asked':
    case 'not-configured':
    case 'installation-not-found':
      return { kind: 'refused', why: outcome.kind };
    case 'unavailable':
      return outcome;
    case 'invalid':
      // One pinned repository id keeps the scope's rules, so this cannot happen.
      return { kind: 'refused', why: 'refused' };
  }
}

/** Whether `workspaceId` still holds GitHub installation `installationId`. */
export async function ownsInstallation(
  ports: Pick<SessionGitPorts, 'installations'>,
  workspaceId: string,
  installationId: number,
): Promise<boolean> {
  const held = await ports.installations.ofWorkspace(workspaceId);
  return held.some((installation) => installation.id === installationId);
}

/** The use cases above, bound to the ports. */
export function sessionGitTokens(ports: SessionGitPorts): SessionRepositories & RelayGitTokens {
  return {
    covered: (workspaceId: string) => coveredRepositories(ports, workspaceId),
    pin: (workspaceId: string, repository: Repository) =>
      pinRepository(ports, workspaceId, repository),
    mint: (workspaceId: string, pin: GitPin) => mintSessionToken(ports, workspaceId, pin),
    ownsInstallation: (workspaceId: string, installationId: number) =>
      ownsInstallation(ports, workspaceId, installationId),
  };
}
