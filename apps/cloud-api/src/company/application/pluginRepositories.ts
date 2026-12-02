import { sameRepository } from '../domain/plugins.js';
import type { GitHubApp, GitHubTokenMinter, InstallationStore, TokenMintStore } from './gitHubPorts.js';
import { mintGitHubToken } from './gitHubTokens.js';
import type { TokenMintLog } from './gitHubTokens.js';
import type { Clock } from './ports.js';

/** What reading a repository for a workspace needs. */
export type RepositoryAccessPorts = {
  installations: Pick<InstallationStore, 'ofWorkspace'>;
  /** Null when this server has no GitHub App: then only public repositories are read. */
  github: (Pick<GitHubApp, 'repositoriesOf'> & GitHubTokenMinter) | null;
  mints: TokenMintStore;
  clock: Clock;
  log?: TokenMintLog;
};

type Covering =
  | { kind: 'covered'; installationId: number; repositoryId: number }
  | { kind: 'not-found' }
  | { kind: 'unavailable' };

/** The workspace's own installation that covers the repository, as GitHub lists them now. */
async function coveringInstallation(
  ports: RepositoryAccessPorts,
  workspaceId: string,
  repository: string,
): Promise<Covering> {
  const { github } = ports;
  if (!github) return { kind: 'not-found' };
  let unanswered = false;
  for (const installation of await ports.installations.ofWorkspace(workspaceId)) {
    const listed = await github.repositoriesOf(installation.id);
    if (listed.kind === 'unavailable') unanswered = true;
    if (listed.kind !== 'listed') continue;
    const found = listed.repositories.find((each) => sameRepository(each.fullName, repository));
    if (found) return { kind: 'covered', installationId: installation.id, repositoryId: found.id };
  }
  // An installation GitHub said nothing of may be the one, whatever the repository.
  return { kind: unanswered ? 'unavailable' : 'not-found' };
}

/**
 * Reads a GitHub repository for a workspace: as anyone could first, so a public repository needs
 * no credential, and, when GitHub says there is none of that name, again with a token of one of the
 * workspace's own installations that covers it, for that one repository and reading only
 * (`plugin-read`), revoked once read. A repository no installation of the workspace covers is
 * `not-found`, the same whether it exists or not: nothing else is ever asked with a credential.
 */
export async function readingRepository<T extends { kind: string }>(
  ports: RepositoryAccessPorts,
  workspaceId: string,
  repository: string,
  read: (token: string | undefined) => Promise<T | { kind: 'not-found' }>,
): Promise<T | { kind: 'not-found' } | { kind: 'unavailable' }> {
  const open = await read(undefined);
  if (open.kind !== 'not-found') return open;

  const covering = await coveringInstallation(ports, workspaceId, repository);
  if (covering.kind !== 'covered') return covering;
  const { github } = ports;
  if (!github) return { kind: 'not-found' };
  const minted = await mintGitHubToken(ports, {
    workspaceId,
    installationId: covering.installationId,
    purpose: 'plugin-read',
    repositoryIds: [covering.repositoryId],
  });
  switch (minted.kind) {
    case 'minted':
      try {
        return await read(minted.token);
      } finally {
        await github.revokeToken(minted.token);
      }
    case 'installation-not-found':
    case 'installation-gone':
    case 'not-covered':
    case 'not-configured':
      return { kind: 'not-found' };
    case 'invalid':
    case 'refused':
    case 'not-as-asked':
    case 'unavailable':
      return { kind: 'unavailable' };
  }
}
