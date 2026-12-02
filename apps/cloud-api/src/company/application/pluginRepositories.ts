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
import type { RepositoryReader, WantedFolder } from './pluginPorts.js';
import type { Clock } from './ports.js';

/*
 * When Consola reads a GitHub repository with a workspace's own leave. Whoever writes a marketplace
 * chooses what its entries point at, so an entry never chooses what a credential reads: a token is
 * made only for a marketplace's own repository, the one an owner or admin named, by its id on
 * GitHub, which no rename or redirect changes. Two ways to read keep it so:
 *
 * - `OwnRepository`, a marketplace's own repository opened: none of its reads names a repository,
 *   so its token, when it has one, reads that repository alone;
 * - `AnyoneReader`, for every other repository: none of its reads takes a credential.
 *
 * Only this file hands the reader a token. Whoever opens a private repository has checked that the
 * person may have it read (`mayManageConnections`).
 */

export type Resolved = Awaited<ReturnType<RepositoryReader['resolve']>>;
export type FoldersRead = Awaited<ReturnType<RepositoryReader['readFolders']>>;

/** GitHub as anyone sees it: no read takes a credential, so none uses one. */
export type AnyoneReader = {
  resolve(repository: string, ref: string | null): Promise<Resolved>;
  readFolders(
    repository: string,
    sha: string,
    folders: readonly WantedFolder[],
  ): Promise<FoldersRead>;
};

export function readerForAnyone(reader: RepositoryReader): AnyoneReader {
  return {
    resolve: (repository, ref) => reader.resolve(repository, { ref: ref ?? undefined }),
    readFolders: (repository, sha, folders) => reader.readFolders(repository, sha, folders),
  };
}

/**
 * A marketplace's own repository, opened. Its reads name no repository: each is of this one, with
 * the workspace's token for it alone when it is private. A ref is asked once: one opening is one
 * request's, so every plugin of a ref is read at one commit, even when the ref moves meanwhile.
 */
export type OwnRepository = {
  /** As GitHub writes it now, once a ref of it is resolved; until then, as it was named. */
  readonly repository: string;
  /** Its id on GitHub, or null for a repository named for the first time, until it is resolved. */
  readonly repositoryId: number | null;
  /** Whether its reads carry the workspace's credential. */
  readonly withCredential: boolean;
  /** `not-found` when the name leads to another repository than the one with its id. */
  resolve(ref: string | null): Promise<Resolved>;
  readFolders(sha: string, folders: readonly WantedFolder[]): Promise<FoldersRead>;
};

function opened(
  reader: RepositoryReader,
  at: { repository: string; repositoryId: number | null },
  token: string | undefined,
): OwnRepository {
  const asked = new Map<string, Promise<Resolved>>();
  const own = {
    repository: at.repository,
    repositoryId: at.repositoryId,
    withCredential: token !== undefined,
    resolve(ref: string | null): Promise<Resolved> {
      const key = ref ?? '';
      const known = asked.get(key);
      if (known) return known;
      const asking = (async (): Promise<Resolved> => {
        const found = await reader.resolve(own.repository, { ref: ref ?? undefined, token });
        if (found.kind !== 'resolved') return found;
        // Another repository has the name now, or the name leads to another one.
        if (own.repositoryId !== null && found.resolved.id !== own.repositoryId) {
          return { kind: 'not-found' };
        }
        own.repositoryId = found.resolved.id;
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

/** What reading a marketplace's own repository needs. */
export type RepositoryAccessPorts = {
  reader: RepositoryReader;
  installations: Pick<InstallationStore, 'ofWorkspace'>;
  /** Null when this server has no GitHub App: then only public repositories are read. */
  github: (Pick<GitHubApp, 'repositoriesOf'> & GitHubTokenMinter) | null;
  mints: TokenMintStore;
  clock: Clock;
  log?: TokenMintLog;
};

type Unread = { kind: 'not-found' } | { kind: 'unavailable' };
type Opened = { kind: 'opened'; own: OwnRepository; close(): Promise<void> };

const openedForAnyone = (
  ports: RepositoryAccessPorts,
  at: { repository: string; repositoryId: number | null },
): Opened => ({ kind: 'opened', own: opened(ports.reader, at, undefined), close: async () => {} });

/**
 * The one repository of the workspace's installations that `is` picks, opened with a token for it
 * alone that can only read (`plugin-read`), which `close` revokes. `not-found` when none of them
 * covers such a repository.
 */
async function openWithToken(
  ports: RepositoryAccessPorts,
  workspaceId: string,
  is: (repository: GitHubRepository) => boolean,
): Promise<Opened | Unread> {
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

type Read<T> = (own: OwnRepository) => Promise<T | { kind: 'not-found' }>;

/** Reads with `opened` and closes it, revoking its token, whatever the read does. */
async function readingWith<T extends { kind: string }>(
  opening: Opened | Unread,
  read: Read<T>,
): Promise<T | Unread> {
  if (opening.kind !== 'opened') return opening;
  try {
    return await read(opening.own);
  } finally {
    await opening.close();
  }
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
  const at = { repository: named, repositoryId: null };
  const open = await readingWith(openedForAnyone(ports, at), read);
  if (open.kind !== 'not-found') return open;
  const is = (each: GitHubRepository) => sameRepository(each.fullName, named);
  return readingWith(await openWithToken(ports, workspaceId, is), read);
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
  const open = await readingWith(openedForAnyone(ports, { repository, repositoryId }), read);
  if (open.kind !== 'not-found') return open;
  const is = (each: GitHubRepository) => each.id === repositoryId;
  return readingWith(await openWithToken(ports, workspaceId, is), read);
}

/**
 * A marketplace's repository as it was when it was last read, opened when it is first read and at
 * most once, however many reads one request makes: a public one as anyone could and never with a
 * credential, a private one with a token, which `close` revokes. The caller has checked that the
 * person may have a private one read (`mayReadMarketplace`), and closes it once the request is done.
 */
export function marketplaceOpener(ports: RepositoryAccessPorts, marketplace: StoredMarketplace) {
  const { workspaceId, repository, repositoryId } = marketplace;
  let opening: Promise<Opened | Unread> | null = null;
  return {
    async own(): Promise<OwnRepository | Unread> {
      opening ??= marketplace.private
        ? openWithToken(ports, workspaceId, (each) => each.id === repositoryId)
        : Promise.resolve(openedForAnyone(ports, { repository, repositoryId }));
      const answer = await opening;
      return answer.kind === 'opened' ? answer.own : answer;
    },
    async close(): Promise<void> {
      const answer = await opening;
      if (answer?.kind === 'opened') await answer.close();
    },
  };
}

export type MarketplaceOpener = ReturnType<typeof marketplaceOpener>;
