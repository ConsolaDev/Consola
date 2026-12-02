import { sameRepository } from '../domain/plugins.js';
import type { StoredMarketplace } from '../domain/plugins.js';
import type { GitHubRepository } from '../domain/connections.js';
import type {
  GitHubApp,
  GitHubTokenMinter,
  InstallationStore,
  TokenMintStore,
} from './gitHubPorts.js';
import { mintGitHubToken } from './gitHubTokens.js';
import type { TokenMintLog } from './gitHubTokens.js';
import type { Clock } from './ports.js';

/*
 * When Consola reads a GitHub repository with a workspace's own leave. Whoever writes a marketplace
 * chooses what its entries point at, so an entry never chooses what a credential reads: a token is
 * made only for a marketplace's own repository, the one an owner or admin named, by its id on
 * GitHub, which no rename or redirect changes. These functions take a marketplace, never an entry's
 * repository, and every other repository is read as anyone could, straight from the reader.
 */

/** What reading a marketplace's own repository needs. */
export type RepositoryAccessPorts = {
  installations: Pick<InstallationStore, 'ofWorkspace'>;
  /** Null when this server has no GitHub App: then only public repositories are read. */
  github: (Pick<GitHubApp, 'repositoriesOf'> & GitHubTokenMinter) | null;
  mints: TokenMintStore;
  clock: Clock;
  log?: TokenMintLog;
};

/** A marketplace's own repository, to be read: its name now, and a token when one is needed. */
export type OpenedRepository = {
  repository: string;
  token: string | undefined;
  /** What the repository's id on GitHub must be, or null when it is not known yet. */
  repositoryId: number | null;
};

type Unread = { kind: 'not-found' } | { kind: 'unavailable' };
type Read<T> = (opened: OpenedRepository) => Promise<T | { kind: 'not-found' }>;

/**
 * Reads the one repository of the workspace's installations that `is` picks, with a token for it
 * alone that can only read (`plugin-read`), revoked once read. `not-found` when none of them covers
 * such a repository.
 */
async function withToken<T extends { kind: string }>(
  ports: RepositoryAccessPorts,
  workspaceId: string,
  is: (repository: GitHubRepository) => boolean,
  read: Read<T>,
): Promise<T | Unread> {
  const { github } = ports;
  if (!github) return { kind: 'not-found' };
  let unanswered = false;
  for (const installation of await ports.installations.ofWorkspace(workspaceId)) {
    const listed = await github.repositoriesOf(installation.id);
    if (listed.kind === 'unavailable') unanswered = true;
    const found = listed.kind === 'listed' ? listed.repositories.find(is) : undefined;
    if (!found) continue;
    const minted = await mintGitHubToken(ports, {
      workspaceId,
      installationId: installation.id,
      purpose: 'plugin-read',
      repositoryIds: [found.id],
    });
    switch (minted.kind) {
      case 'minted':
        try {
          return await read({
            repository: found.fullName,
            token: minted.token,
            repositoryId: found.id,
          });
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
  // An installation GitHub said nothing of may be the one, whatever the repository.
  return { kind: unanswered ? 'unavailable' : 'not-found' };
}

/**
 * Reads the repository an owner or admin named as a new marketplace: as anyone could, so a public
 * one needs no credential, and, when GitHub has none of that name for anyone, with a token when the
 * workspace's own installations cover one of exactly that name. Otherwise `not-found`, the same
 * whether the repository exists or not. The caller has checked the person's role.
 */
export async function readingNewMarketplace<T extends { kind: string }>(
  ports: RepositoryAccessPorts,
  workspaceId: string,
  named: string,
  read: Read<T>,
): Promise<T | Unread> {
  const open = await read({ repository: named, token: undefined, repositoryId: null });
  if (open.kind !== 'not-found') return open;
  return withToken(ports, workspaceId, (each) => sameRepository(each.fullName, named), read);
}

/**
 * Reads a marketplace's repository again, which may have become public or private since: as anyone
 * could, then with a token. Either way it must be the same repository on GitHub. The caller has
 * checked the person's role.
 */
export async function readingAgain<T extends { kind: string }>(
  ports: RepositoryAccessPorts,
  marketplace: StoredMarketplace,
  read: Read<T>,
): Promise<T | Unread> {
  const { workspaceId, repository, repositoryId } = marketplace;
  const open = await read({ repository, token: undefined, repositoryId });
  if (open.kind !== 'not-found') return open;
  return withToken(ports, workspaceId, (each) => each.id === repositoryId, read);
}

/**
 * Reads a marketplace's repository as it was when it was last read: a public one as anyone could
 * and never with a credential, a private one with a token. The caller has checked that the person
 * may have a private one read (`mayReadMarketplace`).
 */
export async function readingMarketplace<T extends { kind: string }>(
  ports: RepositoryAccessPorts,
  marketplace: StoredMarketplace,
  read: Read<T>,
): Promise<T | Unread> {
  const { workspaceId, repository, repositoryId } = marketplace;
  if (!marketplace.private) return read({ repository, token: undefined, repositoryId });
  return withToken(ports, workspaceId, (each) => each.id === repositoryId, read);
}
