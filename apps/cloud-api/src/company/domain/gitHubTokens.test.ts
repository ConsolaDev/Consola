import { describe, expect, it } from 'vitest';
import {
  GITHUB_TOKEN_PURPOSES,
  grantedAsAsked,
  grants,
  isGitHubTokenPurpose,
  scopeFor,
  TOKEN_PURPOSES,
  uncoveredRepositories,
} from './gitHubTokens.js';
import type { TokenScope } from './gitHubTokens.js';

const ask = (purpose: (typeof GITHUB_TOKEN_PURPOSES)[number], repositoryIds: number[]) => ({
  installationId: 41,
  purpose,
  repositoryIds,
});

describe('isGitHubTokenPurpose', () => {
  it.each(GITHUB_TOKEN_PURPOSES)('takes %s', (purpose) => {
    expect(isGitHubTokenPurpose(purpose)).toBe(true);
  });

  it.each(['admin', 'review-run ', '', null, 3])('refuses %j', (value) => {
    expect(isGitHubTokenPurpose(value)).toBe(false);
  });
});

describe('TOKEN_PURPOSES', () => {
  it('gives each purpose a fixed scope', () => {
    expect(Object.keys(TOKEN_PURPOSES).sort()).toEqual([...GITHUB_TOKEN_PURPOSES].sort());
  });

  it('gives a review run contents read and pull requests write, and nothing more', () => {
    expect(TOKEN_PURPOSES['review-run'].permissions).toEqual({
      contents: 'read',
      pull_requests: 'write',
    });
  });

  it('gives a factory one repository: contents read to pull it, write to save it', () => {
    expect(TOKEN_PURPOSES['factory-pull']).toEqual({
      permissions: { contents: 'read' },
      maxRepositories: 1,
    });
    expect(TOKEN_PURPOSES['factory-save']).toEqual({
      permissions: { contents: 'write' },
      maxRepositories: 1,
    });
  });

  it('only reads a plugin, from one repository', () => {
    expect(TOKEN_PURPOSES['plugin-read']).toEqual({
      permissions: { contents: 'read' },
      maxRepositories: 1,
    });
  });

  it('gives a session one repository, and workflows only where the installation granted it', () => {
    expect(TOKEN_PURPOSES.session).toEqual({
      permissions: { contents: 'write', pull_requests: 'write', workflows: 'write' },
      maxRepositories: 1,
      optional: ['workflows'],
    });
  });

  it('never gives administration, secrets or anything beyond its purpose, workflows to a session alone', () => {
    for (const [purpose, { permissions }] of Object.entries(TOKEN_PURPOSES)) {
      const allowed =
        purpose === 'session'
          ? ['contents', 'pull_requests', 'workflows']
          : ['contents', 'pull_requests'];
      expect(Object.keys(permissions).every((name) => allowed.includes(name))).toBe(true);
    }
  });
});

describe('grants', () => {
  it('counts a permission at the level asked, or above it', () => {
    expect(grants({ workflows: 'write' }, 'workflows', 'write')).toBe(true);
    expect(grants({ workflows: 'admin' }, 'workflows', 'write')).toBe(true);
    expect(grants({ workflows: 'read' }, 'workflows', 'read')).toBe(true);
    expect(grants({ workflows: 'write' }, 'workflows', 'read')).toBe(true);
  });

  it('does not count a lower level, an unknown one, or no permission', () => {
    expect(grants({ workflows: 'read' }, 'workflows', 'write')).toBe(false);
    expect(grants({ workflows: 'banana' }, 'workflows', 'write')).toBe(false);
    expect(grants({ contents: 'write' }, 'workflows', 'write')).toBe(false);
    expect(grants({}, 'workflows', 'read')).toBe(false);
  });
});

describe('scopeFor a session', () => {
  const installation = { contents: 'write', pull_requests: 'write', metadata: 'read' };

  it('asks for workflows where the installation granted it', () => {
    expect(scopeFor(ask('session', [7]), { ...installation, workflows: 'write' })).toEqual({
      ok: true,
      withheld: [],
      scope: {
        installationId: 41,
        repositoryIds: [7],
        permissions: { contents: 'write', pull_requests: 'write', workflows: 'write' },
      },
    });
  });

  it('leaves workflows out, and says so, where it was not granted', () => {
    expect(scopeFor(ask('session', [7]), installation)).toEqual({
      ok: true,
      withheld: ['workflows'],
      scope: {
        installationId: 41,
        repositoryIds: [7],
        permissions: { contents: 'write', pull_requests: 'write' },
      },
    });
    expect(scopeFor(ask('session', [7]))).toMatchObject({ withheld: ['workflows'] });
  });

  it('leaves workflows out when it was granted only to read', () => {
    expect(scopeFor(ask('session', [7]), { ...installation, workflows: 'read' })).toMatchObject({
      withheld: ['workflows'],
      scope: { permissions: { contents: 'write', pull_requests: 'write' } },
    });
  });

  it('refuses two repositories', () => {
    expect(scopeFor(ask('session', [7, 8]), installation)).toEqual({
      ok: false,
      problems: ['too-many-repositories'],
    });
  });

  it('asks the other purposes for all they need, whatever was granted', () => {
    expect(scopeFor(ask('factory-save', [7]), { workflows: 'write' })).toMatchObject({
      withheld: [],
      scope: { permissions: { contents: 'write' } },
    });
  });
});

describe('scopeFor', () => {
  it('is the installation, the repositories in order, and the purpose’s permissions', () => {
    expect(scopeFor(ask('review-run', [412, 410]))).toEqual({
      ok: true,
      withheld: [],
      scope: {
        installationId: 41,
        repositoryIds: [410, 412],
        permissions: { contents: 'read', pull_requests: 'write' },
      },
    });
  });

  it('copies the permissions, so changing a scope never changes a purpose', () => {
    const made = scopeFor(ask('factory-save', [410]));
    if (!made.ok) throw new Error('expected a scope');
    made.scope.permissions.contents = 'read';
    expect(TOKEN_PURPOSES['factory-save'].permissions.contents).toBe('write');
  });

  it('refuses a token for no repository at all: never one for the whole installation', () => {
    expect(scopeFor(ask('review-run', []))).toEqual({ ok: false, problems: ['no-repositories'] });
  });

  it('refuses a factory token for more than its one repository', () => {
    expect(scopeFor(ask('factory-save', [410, 411]))).toEqual({
      ok: false,
      problems: ['too-many-repositories'],
    });
    expect(scopeFor(ask('factory-pull', [410, 411]))).toEqual({
      ok: false,
      problems: ['too-many-repositories'],
    });
  });

  it('refuses a run token past its limit', () => {
    const limit = TOKEN_PURPOSES['review-run'].maxRepositories;
    const ids = Array.from({ length: limit + 1 }, (_, index) => 410 + index);
    expect(scopeFor(ask('review-run', ids.slice(0, limit))).ok).toBe(true);
    expect(scopeFor(ask('review-run', ids))).toEqual({
      ok: false,
      problems: ['too-many-repositories'],
    });
  });

  it('refuses a repository named twice, and names every problem', () => {
    expect(scopeFor(ask('factory-pull', [410, 410]))).toEqual({
      ok: false,
      problems: ['too-many-repositories', 'repeated-repository'],
    });
  });
});

const scope: TokenScope = {
  installationId: 41,
  repositoryIds: [410, 412],
  permissions: { contents: 'read', pull_requests: 'write' },
};

describe('uncoveredRepositories', () => {
  const covered = [{ id: 410 }, { id: 411 }, { id: 412 }];

  it('is empty when the installation covers every repository asked for', () => {
    expect(uncoveredRepositories(scope, covered)).toEqual([]);
  });

  it('names each repository the installation does not cover', () => {
    expect(uncoveredRepositories(scope, [{ id: 410 }])).toEqual([412]);
    expect(uncoveredRepositories(scope, [])).toEqual([410, 412]);
  });
});

describe('grantedAsAsked for a narrowed scope', () => {
  it('takes a token minted without workflows when the scope left it out', () => {
    const narrowed: TokenScope = {
      installationId: 41,
      repositoryIds: [7],
      permissions: { contents: 'write', pull_requests: 'write' },
    };
    const got = {
      repositoryIds: [7],
      permissions: { contents: 'write', pull_requests: 'write', metadata: 'read' },
    };
    expect(grantedAsAsked(narrowed, got)).toBe(true);
    expect(
      grantedAsAsked(narrowed, { ...got, permissions: { ...got.permissions, workflows: 'write' } }),
    ).toBe(false);
  });
});

describe('grantedAsAsked', () => {
  const granted = {
    repositoryIds: [412, 410],
    permissions: { contents: 'read', pull_requests: 'write', metadata: 'read' },
  };

  it('takes exactly the repositories and permissions asked, with the metadata every token has', () => {
    expect(grantedAsAsked(scope, granted)).toBe(true);
    expect(grantedAsAsked(scope, { ...granted, permissions: scope.permissions })).toBe(true);
  });

  it('refuses a token for another repository, or one more', () => {
    expect(grantedAsAsked(scope, { ...granted, repositoryIds: [410, 411] })).toBe(false);
    expect(grantedAsAsked(scope, { ...granted, repositoryIds: [410, 411, 412] })).toBe(false);
    expect(grantedAsAsked(scope, { ...granted, repositoryIds: [410] })).toBe(false);
    expect(grantedAsAsked(scope, { ...granted, repositoryIds: [] })).toBe(false);
  });

  it('refuses a permission it did not ask for, or one at another level', () => {
    const permissions = (changed: Record<string, string>) => ({
      ...granted,
      permissions: { ...granted.permissions, ...changed },
    });
    expect(grantedAsAsked(scope, permissions({ administration: 'write' }))).toBe(false);
    expect(grantedAsAsked(scope, permissions({ contents: 'write' }))).toBe(false);
    expect(grantedAsAsked(scope, permissions({ metadata: 'write' }))).toBe(false);
    expect(
      grantedAsAsked(scope, { ...granted, permissions: { contents: 'read', metadata: 'read' } }),
    ).toBe(false);
  });
});
