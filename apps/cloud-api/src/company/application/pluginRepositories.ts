import { sameRepository } from '../domain/plugins.js';
import type { GitHubRepository } from '../domain/connections.js';
import type {
  GitHubApp,
  GitHubTokenMinter,
  InstallationStore,
  TokenMintStore,
} from './gitHubPorts.js';
import { mintGitHubToken } from './gitHubTokens.js';
import type { TokenMintLog } from './gitHubTokens.js';
import type { FoldersAnswer, RepositoryReader, WantedFolder } from './pluginPorts.js';
import type { Clock } from './ports.js';

/*
 * When Consola reads a GitHub repository with a workspace's own leave: a private marketplace's own
 * repository, the one an owner or admin named, by its id on GitHub, which no rename or redirect
 * changes, and no other. It is opened as an `OwnRepository`, whose reads name no repository, so its
 * token, made for that repository alone, reads nothing else. Whoever writes a marketplace chooses
 * where its entries point; an entry in another repository is read as anyone could, by the public
 * plugin catalog, and never with this. Whoever opens one has checked that the person may have it
 * read (`mayManageConnections`), or it is a sync, which a person's add allowed.
 */

export type Resolved = Awaited<ReturnType<RepositoryReader['resolve']>>;

/**
 * A marketplace's own repository, opened. Its reads name no repository: each is of this one, with
 * the workspace's token for it alone. A ref is asked once: one opening is one sync's, so every
 * plugin of a ref is read at one commit, even when the ref moves meanwhile.
 */
export type OwnRepository = {
  /** As GitHub writes it now, once a ref of it is resolved; until then, as it was named. */
  readonly repository: string;
  /** Its id on GitHub. */
  readonly repositoryId: number;
  /** `not-found` when the name leads to another repository than the one with its id. */
  resolve(ref: string | null): Promise<Resolved>;
  readFolders(sha: string, folders: readonly WantedFolder[]): Promise<FoldersAnswer>;
};

function opened(
  reader: RepositoryReader,
  at: { repository: string; repositoryId: number },
  token: string,
): OwnRepository {
  const asked = new Map<string, Promise<Resolved>>();
  const own = {
    repository: at.repository,
    repositoryId: at.repositoryId,
    resolve(ref: string | null): Promise<Resolved> {
      const key = ref ?? '';
      const known = asked.get(key);
      if (known) return known;
      const asking = (async (): Promise<Resolved> => {
        const found = await reader.resolve(own.repository, { ref: ref ?? undefined, token });
        if (found.kind !== 'resolved') return found;
        // Another repository has the name now, or the name leads to another one.
        if (found.resolved.id !== own.repositoryId) return { kind: 'not-found' };
        own.repository = found.resolved.repository;
        return found;
      })();
      asked.set(key, asking);
      return asking;
    },
    readFolders: (sha: string, folders: readonly WantedFolder[]) =>
      reader.readFolders(own.repository, sha, folders, token),
  };
  return own;
}

/** What reading a private marketplace's own repository needs. */
export type RepositoryAccessPorts = {
  reader: RepositoryReader;
  installations: Pick<InstallationStore, 'ofWorkspace'>;
  /** Null when this server has no GitHub App: then nothing private is read. */
  github: (Pick<GitHubApp, 'repositoriesOf'> & GitHubTokenMinter) | null;
  mints: TokenMintStore;
  clock: Clock;
  log?: TokenMintLog;
};

/** A repository opened with a token, which `close` revokes. */
export type Opened = { kind: 'opened'; own: OwnRepository; close(): Promise<void> };

/**
 * The one repository of the workspace's installations that `is` picks, opened with a token for it
 * alone that can only read (`plugin-read`), which `close` revokes. `not-found` when none of them
 * covers such a repository.
 */
async function openWithToken(
  ports: RepositoryAccessPorts,
  workspaceId: string,
  is: (repository: GitHubRepository) => boolean,
): Promise<Opened | { kind: 'not-found' } | { kind: 'unavailable' }> {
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
      case 'minted': {
        const { token } = minted;
        let revoked = false;
        return {
          kind: 'opened',
          own: opened(ports.reader, { repository: found.fullName, repositoryId: found.id }, token),
          async close() {
            if (revoked) return;
            revoked = true;
            await github.revokeToken(token);
          },
        };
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
 * A repository an owner or admin named as a new marketplace, that anyone could not read: opened
 * with a token when the workspace's own installations cover one of exactly that name.
 */
export const openPrivateByName = (
  ports: RepositoryAccessPorts,
  workspaceId: string,
  named: string,
) => openWithToken(ports, workspaceId, (each) => sameRepository(each.fullName, named));

/** A private marketplace's own repository, by its id on GitHub, which a rename keeps. */
export const openPrivateRepository = (
  ports: RepositoryAccessPorts,
  workspaceId: string,
  repositoryId: number,
) => openWithToken(ports, workspaceId, (each) => each.id === repositoryId);
