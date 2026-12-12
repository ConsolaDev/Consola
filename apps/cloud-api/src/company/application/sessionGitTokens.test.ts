import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import { createGitHubStores } from '../adapters/persistence/gitHubStores.js';
import * as gitHubTables from '../adapters/persistence/gitHubTables.js';
import type { GitHubRepository } from '../domain/connections.js';
import type { GitHubApp, GitHubTokenMinter, MintAnswer } from './gitHubPorts.js';
import type { GitPin } from '../domain/runnerLease.js';
import { sessionGitTokens } from './sessionGitTokens.js';
import type { SessionGitPorts } from './sessionGitTokens.js';

let client: PGlite;
let stores: ReturnType<typeof createGitHubStores>;

const now = 1_800_000_000;
const clock = { nowSeconds: () => now };

// Sprocket holds installations 11 and 12; Acme holds 21.
beforeEach(async () => {
  client = new PGlite();
  const statements = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(gitHubTables),
  );
  for (const statement of statements) await client.exec(statement);
  stores = createGitHubStores(drizzle(client));
  for (const [id, workspaceId] of [
    [11, 'sprocket'],
    [12, 'sprocket'],
    [21, 'acme'],
  ] as const) {
    await stores.installations.connect({
      installation: { id, account: { id: id + 9000, login: workspaceId, type: 'Organization' } },
      workspaceId,
      connectedBy: 'dana',
      at: new Date(),
    });
  }
});

afterEach(async () => {
  await client.close();
});

const repository = (id: number, fullName: string): GitHubRepository => ({
  id,
  fullName,
  private: true,
  url: `https://github.com/${fullName}`,
});

type Listing = Awaited<ReturnType<GitHubApp['repositoriesOf']>>;
type Permissions = Awaited<ReturnType<GitHubApp['installationPermissions']>>;

const ACCEPTED: Permissions = {
  kind: 'ok',
  permissions: { contents: 'write', pull_requests: 'write', workflows: 'write', metadata: 'read' },
};
const PENDING: Permissions = {
  kind: 'ok',
  permissions: { contents: 'write', pull_requests: 'write', metadata: 'read' },
};

function fakeGitHub(
  options: {
    listings?: Record<number, Listing>;
    permissions?: Permissions;
    mint?: MintAnswer;
  } = {},
) {
  const listings: Record<number, Listing> = options.listings ?? {
    11: { kind: 'listed', repositories: [repository(101, 'sprocket/catalog-portal')] },
    12: { kind: 'listed', repositories: [repository(102, 'sprocket/infra')] },
    21: { kind: 'listed', repositories: [repository(201, 'acme/api')] },
  };
  const asked: number[] = [];
  const revoked: string[] = [];
  const github: Pick<GitHubApp, 'repositoriesOf' | 'installationPermissions'> & GitHubTokenMinter =
    {
      async repositoriesOf(installationId) {
        asked.push(installationId);
        return listings[installationId] ?? { kind: 'gone' };
      },
      async installationPermissions(installationId) {
        asked.push(installationId);
        return options.permissions ?? ACCEPTED;
      },
      async mintToken(_installationId, scope) {
        if (options.mint) return options.mint;
        return {
          kind: 'minted',
          token: 'ghs_session_standin',
          expiresAt: new Date((now + 3600) * 1000),
          repositories: scope.repositoryIds.map((id) => ({ id, fullName: 'renamed/anything' })),
          permissions: { ...scope.permissions, metadata: 'read' },
        };
      },
      async revokeToken(token) {
        revoked.push(token);
      },
    };
  return { github, asked, revoked };
}

function setUp(fake: ReturnType<typeof fakeGitHub> | null = fakeGitHub()) {
  const logged = memoryLog();
  const ports: SessionGitPorts = {
    installations: stores.installations,
    mints: stores.mints,
    github: fake?.github ?? null,
    clock,
    log: logged.log,
  };
  return { tokens: sessionGitTokens(ports), logged, fake };
}

const PIN: GitPin = { installationId: 11, repositoryId: 101 };

describe('covered', () => {
  it('merges the installations of the workspace, each name once, sorted', async () => {
    const { tokens } = setUp();
    expect(await tokens.covered('sprocket')).toEqual({
      kind: 'ok',
      repositories: ['sprocket/catalog-portal', 'sprocket/infra'],
    });
  });

  it('sorts without regard to case', async () => {
    const { tokens } = setUp(
      fakeGitHub({
        listings: {
          11: { kind: 'listed', repositories: [repository(1, 'B/x')] },
          12: { kind: 'listed', repositories: [repository(2, 'a/y')] },
        },
      }),
    );
    expect(await tokens.covered('sprocket')).toEqual({
      kind: 'ok',
      repositories: ['a/y', 'B/x'],
    });
  });

  it('keeps the first of a name listed twice in another case, and leaves out an invalid one', async () => {
    const { tokens } = setUp(
      fakeGitHub({
        listings: {
          11: {
            kind: 'listed',
            repositories: [repository(1, 'Sprocket/Infra'), repository(2, 'not a repository')],
          },
          12: { kind: 'listed', repositories: [repository(3, 'sprocket/infra')] },
        },
      }),
    );
    expect(await tokens.covered('sprocket')).toEqual({
      kind: 'ok',
      repositories: ['Sprocket/Infra'],
    });
  });

  it('skips an installation GitHub no longer has', async () => {
    const { tokens } = setUp(
      fakeGitHub({
        listings: {
          11: { kind: 'gone' },
          12: { kind: 'listed', repositories: [repository(102, 'sprocket/infra')] },
        },
      }),
    );
    expect(await tokens.covered('sprocket')).toEqual({
      kind: 'ok',
      repositories: ['sprocket/infra'],
    });
  });

  it('is unavailable when one listing is', async () => {
    const { tokens } = setUp(
      fakeGitHub({
        listings: {
          11: { kind: 'unavailable' },
          12: { kind: 'listed', repositories: [repository(102, 'sprocket/infra')] },
        },
      }),
    );
    expect(await tokens.covered('sprocket')).toEqual({ kind: 'unavailable' });
  });

  it('covers nothing with no GitHub app, or no installation', async () => {
    expect(await setUp(null).tokens.covered('sprocket')).toEqual({
      kind: 'ok',
      repositories: [],
    });
    expect(await setUp().tokens.covered('nobody')).toEqual({ kind: 'ok', repositories: [] });
  });
});

describe('pin', () => {
  it('finds the ids of a repository, matched in any case', async () => {
    const { tokens } = setUp();
    expect(await tokens.pin('sprocket', 'Sprocket/Catalog-Portal')).toEqual({
      kind: 'ok',
      pin: { installationId: 11, repositoryId: 101 },
    });
    expect(await tokens.pin('sprocket', 'sprocket/infra')).toEqual({
      kind: 'ok',
      pin: { installationId: 12, repositoryId: 102 },
    });
  });

  it('is not covered when none covers it, or it is not a repository, or there is no app', async () => {
    const { tokens } = setUp();
    expect(await tokens.pin('sprocket', 'sprocket/other')).toEqual({ kind: 'not-covered' });
    expect(await tokens.pin('sprocket', 'acme/api')).toEqual({ kind: 'not-covered' });
    expect(await tokens.pin('sprocket', 'no spaces/allowed here')).toEqual({
      kind: 'not-covered',
    });
    expect(await setUp(null).tokens.pin('sprocket', 'sprocket/infra')).toEqual({
      kind: 'not-covered',
    });
  });

  it('finds it in a listed installation even when another listing is unavailable', async () => {
    const { tokens } = setUp(
      fakeGitHub({
        listings: {
          11: { kind: 'unavailable' },
          12: { kind: 'listed', repositories: [repository(102, 'sprocket/infra')] },
        },
      }),
    );
    expect(await tokens.pin('sprocket', 'sprocket/infra')).toEqual({
      kind: 'ok',
      pin: { installationId: 12, repositoryId: 102 },
    });
  });

  it('is unavailable when it is not found and a listing is unavailable', async () => {
    const { tokens } = setUp(
      fakeGitHub({
        listings: {
          11: { kind: 'unavailable' },
          12: { kind: 'listed', repositories: [repository(102, 'sprocket/infra')] },
        },
      }),
    );
    expect(await tokens.pin('sprocket', 'sprocket/catalog-portal')).toEqual({
      kind: 'unavailable',
    });
  });
});

describe('mint', () => {
  it('mints with workflows where the installation granted them', async () => {
    const { tokens, logged } = setUp();
    const outcome = await tokens.mint('sprocket', PIN);
    expect(outcome).toEqual({
      kind: 'minted',
      token: 'ghs_session_standin',
      expiresAt: now + 3600,
      workflows: true,
    });
    const [row] = await stores.mints.mintsOf('sprocket');
    expect(row?.purpose).toBe('session');
    expect(row?.repositoryIds).toEqual([101]);
    expect(row?.permissions).toMatchObject({ workflows: 'write' });
    expect(JSON.stringify(row)).not.toContain('ghs_session_standin');
    expect(logged.text()).not.toContain('ghs_session_standin');
  });

  it('mints without workflows where the installation has not accepted them', async () => {
    const { tokens } = setUp(fakeGitHub({ permissions: PENDING }));
    const outcome = await tokens.mint('sprocket', PIN);
    expect(outcome).toMatchObject({ kind: 'minted', workflows: false });
    const [row] = await stores.mints.mintsOf('sprocket');
    expect(row?.permissions).toEqual({
      contents: 'write',
      pull_requests: 'write',
      metadata: 'read',
    });
  });

  it('still mints for a repository renamed on GitHub, pinned by id', async () => {
    const { tokens } = setUp(
      fakeGitHub({
        listings: {
          11: { kind: 'listed', repositories: [repository(101, 'sprocket/renamed-portal')] },
        },
      }),
    );
    expect(await tokens.mint('sprocket', PIN)).toMatchObject({ kind: 'minted' });
  });

  it('is not covered when the installation no longer covers the repository', async () => {
    const { tokens } = setUp(
      fakeGitHub({ listings: { 11: { kind: 'listed', repositories: [] } } }),
    );
    expect(await tokens.mint('sprocket', PIN)).toEqual({ kind: 'refused', why: 'not-covered' });
  });

  it('refuses an installation the workspace no longer holds, before asking GitHub', async () => {
    await stores.installations.disconnect({ workspaceId: 'sprocket', installationId: 11 });
    const fake = fakeGitHub();
    const { tokens } = setUp(fake);
    expect(await tokens.mint('sprocket', PIN)).toEqual({
      kind: 'refused',
      why: 'installation-not-found',
    });
    expect(fake.asked).toEqual([]);
  });

  it("refuses another workspace's installation without asking GitHub", async () => {
    const fake = fakeGitHub();
    const { tokens } = setUp(fake);
    expect(await tokens.mint('sprocket', { installationId: 21, repositoryId: 201 })).toEqual({
      kind: 'refused',
      why: 'installation-not-found',
    });
    expect(fake.asked).toEqual([]);
  });

  it('refuses with no GitHub app', async () => {
    expect(await setUp(null).tokens.mint('sprocket', PIN)).toEqual({
      kind: 'refused',
      why: 'not-configured',
    });
  });

  it('refuses an installation GitHub no longer has', async () => {
    const gone = setUp(fakeGitHub({ permissions: { kind: 'gone' } }));
    expect(await gone.tokens.mint('sprocket', PIN)).toEqual({
      kind: 'refused',
      why: 'installation-gone',
    });
  });

  it('is unavailable when GitHub is down for the permissions or the mint', async () => {
    const permissions = setUp(fakeGitHub({ permissions: { kind: 'unavailable' } }));
    expect(await permissions.tokens.mint('sprocket', PIN)).toEqual({ kind: 'unavailable' });
    const minting = setUp(fakeGitHub({ mint: { kind: 'unavailable' } }));
    expect(await minting.tokens.mint('sprocket', PIN)).toEqual({ kind: 'unavailable' });
  });

  it('refuses a scope GitHub refuses', async () => {
    const { tokens } = setUp(fakeGitHub({ mint: { kind: 'refused' } }));
    expect(await tokens.mint('sprocket', PIN)).toEqual({ kind: 'refused', why: 'refused' });
  });

  it('revokes and refuses a token not as asked, and logs no token', async () => {
    const fake = fakeGitHub({
      mint: {
        kind: 'minted',
        token: 'ghs_session_standin',
        expiresAt: new Date((now + 3600) * 1000),
        repositories: [{ id: 999, fullName: 'sprocket/other' }],
        permissions: { contents: 'write' },
      },
    });
    const { tokens, logged } = setUp(fake);
    expect(await tokens.mint('sprocket', PIN)).toEqual({ kind: 'refused', why: 'not-as-asked' });
    expect(fake.revoked).toEqual(['ghs_session_standin']);
    expect(logged.messages().length).toBeGreaterThan(0);
    expect(logged.text()).not.toContain('ghs_session_standin');
  });
});

describe('ownsInstallation', () => {
  it('checks whether the workspace still holds the installation, scoped to that workspace', async () => {
    const { tokens } = setUp();
    expect(await tokens.ownsInstallation('sprocket', 11)).toBe(true);
    expect(await tokens.ownsInstallation('sprocket', 21)).toBe(false);
    expect(await tokens.ownsInstallation('acme', 21)).toBe(true);
    await stores.installations.disconnect({ workspaceId: 'sprocket', installationId: 11 });
    expect(await tokens.ownsInstallation('sprocket', 11)).toBe(false);
  });
});
