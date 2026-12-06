/**
 * What a token can be for. Each purpose fixes the permissions the token gets (`TOKEN_PURPOSES`),
 * which the code that asks cannot widen:
 *
 * - `review-run`: a run of the review automation, on its repositories;
 * - `factory-pull`: pulling a repo-backed factory's files, from its one repository;
 * - `factory-save`: saving a repo-backed factory's files, to its one repository;
 * - `plugin-read`: reading a plugin or a plugin marketplace, from its one repository;
 * - `session`: a cloud session's work, on its one repository: push code, open and update pull
 *   requests, and change workflow files where the installation accepted that permission.
 */
export const GITHUB_TOKEN_PURPOSES = [
  'review-run',
  'factory-pull',
  'factory-save',
  'plugin-read',
  'session',
] as const;

export type GitHubTokenPurpose = (typeof GITHUB_TOKEN_PURPOSES)[number];

export function isGitHubTokenPurpose(value: unknown): value is GitHubTokenPurpose {
  return typeof value === 'string' && (GITHUB_TOKEN_PURPOSES as readonly string[]).includes(value);
}

/** The permissions a token of Consola's may carry, by GitHub's names. */
export type GitHubPermission = 'contents' | 'pull_requests' | 'workflows';

/** How much of a permission a token carries. */
export type GitHubAccess = 'read' | 'write';

export type GitHubPermissions = Partial<Record<GitHubPermission, GitHubAccess>>;

/**
 * What a token handed out carries: its purpose's permissions, and the metadata read GitHub gives
 * every installation token.
 */
export type GrantedPermissions = GitHubPermissions & { metadata?: 'read' };

/**
 * What each purpose a token may be asked for is given: its permissions, which the request
 * cannot widen, and how many repositories it may be narrowed to. Nothing else is ever minted
 * (decided 2026-11-21: one Consola GitHub App, each token narrowed to the repositories and
 * permissions it is needed for).
 *
 * - A run of the review automation reads its repositories and writes its review (epic 21).
 * - A repo-backed factory reads its one repository to pull its files (9.4) and writes it to save
 *   them (37.2). Pulling never needs write, so it gets its own, read-only purpose.
 * - A plugin, or a marketplace of them, is only ever read, from its one repository (CON-268).
 * - A cloud session pushes code, opens and updates pull requests, and changes workflow files, on
 *   its one repository. `workflows` is optional: it is asked for only where the installation
 *   granted it, since GitHub refuses a scope the app was never given. Minted for a cloud session
 *   of the shared pool, at its runner's claim and before it runs out (Cloud · Design: Shared
 *   runner pools, https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38).
 */
export const TOKEN_PURPOSES: Record<
  GitHubTokenPurpose,
  {
    permissions: GitHubPermissions;
    maxRepositories: number;
    /** Permissions asked for only where the installation grants them at the level wanted. */
    optional?: GitHubPermission[];
  }
> = {
  'review-run': { permissions: { contents: 'read', pull_requests: 'write' }, maxRepositories: 10 },
  'factory-pull': { permissions: { contents: 'read' }, maxRepositories: 1 },
  'factory-save': { permissions: { contents: 'write' }, maxRepositories: 1 },
  'plugin-read': { permissions: { contents: 'read' }, maxRepositories: 1 },
  session: {
    permissions: { contents: 'write', pull_requests: 'write', workflows: 'write' },
    maxRepositories: 1,
    optional: ['workflows'],
  },
};

const LEVELS = ['read', 'write', 'admin'];

/**
 * Whether an installation's permissions, as GitHub lists them, grant a permission at a level:
 * that level or a higher one (`admin` covers `write`, which covers `read`). A level GitHub names
 * that this does not know grants nothing.
 */
export function grants(
  granted: Readonly<Record<string, string>>,
  permission: GitHubPermission,
  level: GitHubAccess,
): boolean {
  const have = LEVELS.indexOf(granted[permission] ?? '');
  return have >= 0 && have >= LEVELS.indexOf(level);
}

/** What can be wrong with the repositories a request names, in the order they are checked. */
export const TOKEN_REQUEST_PROBLEMS = [
  'no-repositories',
  'too-many-repositories',
  'repeated-repository',
] as const;

export type TokenRequestProblem = (typeof TOKEN_REQUEST_PROBLEMS)[number];

/** Exactly what one token is narrowed to: one installation, its repositories, its permissions. */
export type TokenScope = {
  installationId: number;
  /** In ascending order, each once. */
  repositoryIds: number[];
  permissions: GitHubPermissions;
};

/**
 * The scope a request is for, or every problem with it. A request must name at least one
 * repository, so no token ever covers a whole installation, at most as many as its purpose allows,
 * and none twice. A permission the purpose lists as optional is asked for only where `granted`,
 * the installation's permissions, holds it at the level wanted; else it is left out and named in
 * `withheld`.
 */
export function scopeFor(
  request: {
    installationId: number;
    purpose: GitHubTokenPurpose;
    repositoryIds: readonly number[];
  },
  granted: Readonly<Record<string, string>> = {},
):
  | { ok: true; scope: TokenScope; withheld: GitHubPermission[] }
  | { ok: false; problems: TokenRequestProblem[] } {
  const purpose = TOKEN_PURPOSES[request.purpose];
  const { maxRepositories } = purpose;
  const permissions: GitHubPermissions = { ...purpose.permissions };
  const withheld: GitHubPermission[] = [];
  for (const name of purpose.optional ?? []) {
    const level = permissions[name];
    if (level && !grants(granted, name, level)) {
      delete permissions[name];
      withheld.push(name);
    }
  }
  const { repositoryIds } = request;
  const problems: TokenRequestProblem[] = [];
  if (repositoryIds.length === 0) problems.push('no-repositories');
  if (repositoryIds.length > maxRepositories) problems.push('too-many-repositories');
  if (new Set(repositoryIds).size !== repositoryIds.length) problems.push('repeated-repository');
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    withheld,
    scope: {
      installationId: request.installationId,
      repositoryIds: [...repositoryIds].sort((a, b) => a - b),
      permissions: { ...permissions },
    },
  };
}

/** The repositories the scope names that the installation does not cover, as GitHub lists it. */
export function uncoveredRepositories(
  scope: TokenScope,
  covered: ReadonlyArray<{ id: number }>,
): number[] {
  const ids = new Set(covered.map((repository) => repository.id));
  return scope.repositoryIds.filter((id) => !ids.has(id));
}

/**
 * Whether the token GitHub minted is exactly the one asked for: the same repositories, no more
 * and no fewer, and each permission at the level asked. GitHub gives every installation token
 * metadata read, so that one may be there too; anything else means the token is not narrowed as
 * asked, and it is never handed out.
 */
export function grantedAsAsked(
  scope: TokenScope,
  granted: { repositoryIds: readonly number[]; permissions: Readonly<Record<string, string>> },
): boolean {
  const asked = new Set(scope.repositoryIds);
  const got = new Set(granted.repositoryIds);
  if (got.size !== asked.size || [...got].some((id) => !asked.has(id))) return false;

  const wanted: Record<string, string> = { ...scope.permissions };
  for (const [name, level] of Object.entries(granted.permissions)) {
    if (name === 'metadata' && level === 'read' && !(name in wanted)) continue;
    if (wanted[name] !== level) return false;
  }
  return Object.keys(wanted).every((name) => granted.permissions[name] === wanted[name]);
}

/** One mint, as it is recorded: which workspace, why, what for, and when. */
export type TokenMint = {
  workspaceId: string;
  installationId: number;
  purpose: GitHubTokenPurpose;
  /** By their ids on GitHub, in ascending order: their names are the company's, and stay there. */
  repositoryIds: number[];
  /** As GitHub granted them. */
  permissions: Record<string, string>;
  mintedAt: Date;
  expiresAt: Date;
};
