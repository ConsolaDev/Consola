import { memoryLog } from '@consola/logging/testing';
import { describe, expect, it, vi } from 'vitest';
import type { GitHubRepository } from '../domain/connections.js';
import type { GitHubApp, GitHubTokenMinter, TokenMintStore } from './gitHubPorts.js';
import type { RepositoryReader } from './pluginPorts.js';
import {
  createInstallationLimits,
  openPrivateById,
  openPrivateByName,
  openPrivateRepository,
} from './pluginRepositories.js';
import type { RepositoryAccessPorts } from './pluginRepositories.js';

const NOW = Date.UTC(2026, 11, 2, 9) / 1000;

function harness(options: {
  installations?: number[];
  covered?: Record<number, GitHubRepository[]>;
  unavailableInstallations?: number[];
  goneInstallations?: number[];
  renamedOnResolve?: Record<string, { id: number; repository: string; sha: string }>;
}) {
  const installationIds = options.installations ?? [41];
  const covered = options.covered ?? {};
  const unavailable = new Set(options.unavailableInstallations ?? []);
  const gone = new Set(options.goneInstallations ?? []);
  const renamedOnResolve = options.renamedOnResolve ?? {};

  const repositoriesOf = vi.fn<GitHubApp['repositoriesOf']>(async (installationId) => {
    if (gone.has(installationId)) return { kind: 'gone' };
    if (unavailable.has(installationId)) return { kind: 'unavailable' };
    return { kind: 'listed', repositories: covered[installationId] ?? [] };
  });

  const revoked: string[] = [];
  let tokenCount = 0;
  const mintToken = vi.fn<GitHubTokenMinter['mintToken']>(async (installationId, scope) => {
    if (gone.has(installationId)) return { kind: 'gone' };
    if (unavailable.has(installationId)) return { kind: 'unavailable' };
    const repos = covered[installationId] ?? [];
    const matched = scope.repositoryIds
      .map((id) => repos.find((each) => each.id === id))
      .filter((each): each is GitHubRepository => each !== undefined);
    if (matched.length !== scope.repositoryIds.length) return { kind: 'refused' };
    tokenCount += 1;
    return {
      kind: 'minted',
      token: `ghs_token_${tokenCount}`,
      expiresAt: new Date((NOW + 3600) * 1000),
      repositories: matched.map(({ id, fullName }) => ({ id, fullName })),
      permissions: { ...scope.permissions, metadata: 'read' },
    };
  });

  const revokeToken = vi.fn<GitHubTokenMinter['revokeToken']>(async (token) => {
    revoked.push(token);
  });

  const reader: RepositoryReader = {
    async resolve(repository) {
      const renamed = renamedOnResolve[repository];
      if (renamed) {
        return {
          kind: 'resolved',
          resolved: { ...renamed, private: true, defaultBranch: 'main' },
        };
      }
      const all = Object.values(covered).flat();
      const found = all.find((each) => each.fullName.toLowerCase() === repository.toLowerCase());
      if (!found) return { kind: 'not-found' };
      return {
        kind: 'resolved',
        resolved: {
          id: found.id,
          repository: found.fullName,
          private: found.private,
          defaultBranch: 'main',
          sha: 'a'.repeat(40),
        },
      };
    },
    isPublic: async () => ({ kind: 'not-found' }),
    readFolders: async () => ({ kind: 'read', folders: [] }),
  };

  const mints: TokenMintStore = {
    holds: async ({ installationId }) => installationIds.includes(installationId),
    record: async () => {},
    mintsOf: async () => [],
  };

  const clock = { nowSeconds: () => NOW };
  const limits = createInstallationLimits(clock);
  const ports: RepositoryAccessPorts = {
    reader,
    installations: {
      ofWorkspace: async () =>
        installationIds.map((id) => ({
          id,
          account: { id: id + 1000, login: `org-${id}`, type: 'Organization' as const },
          connectedAt: new Date(NOW * 1000),
        })),
    },
    github: { repositoriesOf, mintToken, revokeToken },
    mints,
    clock,
    limits,
    log: memoryLog().log,
  };

  return { ports, repositoriesOf, mintToken, revokeToken, revoked, limits };
}

const repo = (id: number, fullName: string): GitHubRepository => ({
  id,
  fullName,
  private: true,
  url: `https://github.com/${fullName}`,
});

describe('openPrivateById / openPrivateRepository', () => {
  it('mints a token directly by repositoryId without calling github.repositoriesOf', async () => {
    const { ports, repositoriesOf, mintToken, revoked } = harness({
      installations: [41],
      covered: { 41: [repo(501, 'sprocket/private-plugins')] },
    });

    const opening = await openPrivateById(ports, 'ws-1', 501);
    expect(opening.kind).toBe('opened');
    if (opening.kind !== 'opened') return;

    expect(repositoriesOf).not.toHaveBeenCalled();
    expect(mintToken).toHaveBeenCalledTimes(1);
    expect(mintToken).toHaveBeenCalledWith(41, {
      repositoryIds: [501],
      permissions: { contents: 'read' },
    });
    expect(opening.installationId).toBe(41);
    expect(opening.own.repositoryId).toBe(501);
    expect(opening.own.repository).toBe('sprocket/private-plugins');

    await opening.close();
    await opening.close();
    expect(revoked).toEqual(['ghs_token_1']);
  });

  it('falls back to the next workspace installation when earlier installations do not cover the repo', async () => {
    const { ports, repositoriesOf, mintToken } = harness({
      installations: [41, 42, 43],
      goneInstallations: [41],
      covered: {
        42: [repo(999, 'sprocket/other')],
        43: [repo(501, 'sprocket/moved-org-plugins')],
      },
    });

    const opening = await openPrivateRepository(ports, 'ws-1', 501);
    expect(opening.kind).toBe('opened');
    if (opening.kind !== 'opened') return;

    expect(repositoriesOf).not.toHaveBeenCalled();
    expect(mintToken).toHaveBeenCalledTimes(3);
    expect(opening.installationId).toBe(43);
    expect(opening.own.repository).toBe('sprocket/moved-org-plugins');
    await opening.close();
  });

  it('follows repository renames via the minted response and resolve()', async () => {
    const { ports, repositoriesOf } = harness({
      installations: [41],
      covered: { 41: [repo(501, 'sprocket/old-name')] },
      renamedOnResolve: {
        'sprocket/old-name': { id: 501, repository: 'sprocket/new-name', sha: 'b'.repeat(40) },
      },
    });

    const opening = await openPrivateById(ports, 'ws-1', 501, 'sprocket/ancient-name');
    expect(opening.kind).toBe('opened');
    if (opening.kind !== 'opened') return;

    expect(repositoriesOf).not.toHaveBeenCalled();
    expect(opening.own.repository).toBe('sprocket/old-name');
    const resolved = await opening.own.resolve(null);
    expect(resolved.kind).toBe('resolved');
    expect(opening.own.repository).toBe('sprocket/new-name');
    await opening.close();
  });

  it('returns not-found, unavailable, or rate-limited appropriately without calling repositoriesOf', async () => {
    const missing = harness({
      installations: [41, 42],
      covered: { 41: [repo(100, 'sprocket/a')], 42: [repo(200, 'sprocket/b')] },
    });
    expect(await openPrivateById(missing.ports, 'ws-1', 501)).toEqual({ kind: 'not-found' });
    expect(missing.repositoriesOf).not.toHaveBeenCalled();

    const down = harness({
      installations: [41, 42],
      unavailableInstallations: [41],
      covered: { 42: [repo(200, 'sprocket/b')] },
    });
    expect(await openPrivateById(down.ports, 'ws-1', 501)).toEqual({ kind: 'unavailable' });
    expect(down.repositoriesOf).not.toHaveBeenCalled();

    const limited = harness({
      installations: [41],
      covered: { 41: [repo(501, 'sprocket/private-plugins')] },
    });
    limited.limits.reached(41, new Date((NOW + 120) * 1000).toISOString());
    expect(await openPrivateById(limited.ports, 'ws-1', 501)).toEqual({
      kind: 'rate-limited',
      resetsAt: new Date((NOW + 120) * 1000).toISOString(),
    });
    expect(limited.repositoriesOf).not.toHaveBeenCalled();
    expect(limited.mintToken).not.toHaveBeenCalled();
  });

  it('keeps openPrivateByName using github.repositoriesOf to locate a repository by name', async () => {
    const { ports, repositoriesOf, mintToken } = harness({
      installations: [41],
      covered: { 41: [repo(501, 'sprocket/private-plugins')] },
    });

    const opening = await openPrivateByName(ports, 'ws-1', 'SPROCKET/PRIVATE-PLUGINS');
    expect(opening.kind).toBe('opened');
    expect(repositoriesOf).toHaveBeenCalled();
    expect(mintToken).toHaveBeenCalledTimes(1);
    if (opening.kind === 'opened') await opening.close();
  });
});
